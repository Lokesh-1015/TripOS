import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/session.guard.js";
import { Actor, enforce, RequiresTripRole, TripAccessGuard } from "../authz/trip-access.guard.js";
import { canContribute, canEditTrip } from "../authz/trip-policies.js";
import type { TripActor } from "../authz/trip-roles.js";
import { parse } from "../common/validation.js";
import { Prisma, type User } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { TripWriter } from "./trip-writer.service.js";

/**
 * The scenes a photo without people can go to. The browser picks one with SigLIP; anything else is refused,
 * so album names stay tidy. Keep in step with SCENES in frontend/src/lib/smartAlbums/scenes.ts.
 */
export const SCENE_KEYS = ["nature", "mountains", "beach", "food", "city", "monuments", "animals", "transport", "stay", "night", "documents", "other"] as const;
export const SCENE_NAMES: Record<(typeof SCENE_KEYS)[number], string> = {
  nature: "Nature", mountains: "Mountains", beach: "Beaches & water", food: "Food & drinks", city: "City & streets", monuments: "Monuments & temples",
  animals: "Animals", transport: "On the road", stay: "Stays & rooms", night: "Nights out", documents: "Tickets & documents", other: "Everything else",
};

/** SFace's 128 numbers for each face, worked out in the browser. Pictures of faces never reach the server. */
const EMBEDDING_SIZE = 128;
/**
 * How alike two faces must be, as cosine similarity, to be the same person. OpenCV suggests 0.363 for SFace;
 * a little stricter keeps lookalike relatives apart, and an album is matched on its closest few faces.
 */
export const SAME_PERSON = 0.4;
const TOP_K = 3;
/**
 * A face turned to the side is a weak likeness: with SFace, someone's profile can look more like a friend than
 * like their own front-on photos. It only joins a person when it's clearly theirs, closer to them than to anyone
 * else by a margin; otherwise it waits under "Not sure who" for someone to say, rather than starting a new person.
 */
export const SIDE_SAME_PERSON = 0.45;
export const SIDE_MARGIN = 0.08;
/** matchFaces' answers besides a person's index. */
export const NEW_PERSON = -1;
export const NOT_SURE = -2;

const scanBody = z.object({
  photoId: z.string().min(1).max(100),
  faces: z.array(z.object({
    box: z.array(z.number().min(-0.5).max(1.5)).length(4),
    embedding: z.array(z.number().finite()).length(EMBEDDING_SIZE),
    /** Turned well to the side, going by where the eyes and nose are. */
    side: z.boolean().optional(),
  })).max(40),
  scene: z.enum(SCENE_KEYS).nullable().optional(),
});
const settingsBody = z.object({ enabled: z.boolean() });
const renameBody = z.object({ name: z.string().trim().max(40).nullable() });
const mergeBody = z.object({ into: z.string().min(1).max(100) });
/** Where a face goes: a person's album, "new" for someone not yet in the albums, or null for "Not sure who". */
const moveBody = z.object({ to: z.union([z.string().min(1).max(100), z.null()]) });

const unit = (v: number[]) => {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/**
 * Matches the faces of one photo to the people already found. Each face goes to the person whose closest faces
 * it is most like, if that's alike enough; two faces in one photo are never the same person. Returns, for each
 * face, the index of the person it joins, NEW_PERSON for someone new, or NOT_SURE for a side view that isn't
 * clearly anyone's.
 */
export function matchFaces(faces: number[][], people: number[][][], threshold = SAME_PERSON, side: boolean[] = []): number[] {
  const pairs: { face: number; person: number; score: number }[] = [];
  faces.forEach((f, fi) => {
    const face = unit(f);
    const scores = people.map((members) => {
      const sims = members.map((m) => cosine(face, unit(m))).sort((a, b) => b - a).slice(0, TOP_K);
      return sims.reduce((s, x) => s + x, 0) / Math.max(1, sims.length);
    });
    if (side[fi]) {
      // Only its closest person, and only when nobody else comes near.
      const order = scores.map((score, person) => ({ score, person })).sort((a, b) => b.score - a.score);
      const [best, second] = order;
      if (best && best.score >= Math.max(threshold, SIDE_SAME_PERSON) && best.score - (second?.score ?? -1) >= SIDE_MARGIN) pairs.push({ face: fi, ...best });
      return;
    }
    scores.forEach((score, person) => { if (score >= threshold) pairs.push({ face: fi, person, score }); });
  });
  pairs.sort((a, b) => b.score - a.score);
  const result = faces.map((_, i): number => (side[i] ? NOT_SURE : NEW_PERSON));
  const placed = new Set<number>();
  const taken = new Set<number>();
  for (const p of pairs) {
    if (placed.has(p.face) || taken.has(p.person)) continue;
    result[p.face] = p.person;
    placed.add(p.face);
    taken.add(p.person);
  }
  return result;
}

type NameHint = { name: string; photoIds: string[] };

/**
 * After sorting again, gives a new person album the name of the old one it mostly matches: most of its photos
 * were in that person's album before. A one-photo album only takes a name when that photo was in just one named
 * album, so a group photo doesn't hand out the wrong name. A name already in use is never given twice.
 */
async function restoreNames(tx: Prisma.TransactionClient, tripId: string, albumIds: string[], hints: NameHint[]) {
  if (!hints.length) return;
  const albums = await tx.smartAlbum.findMany({ where: { tripId, kind: "person" }, select: { id: true, name: true, faces: { select: { photoId: true } } } });
  const used = new Set(albums.map((a) => a.name).filter(Boolean));
  for (const album of albums.filter((a) => !a.name && albumIds.includes(a.id))) {
    const photos = new Set(album.faces.map((f) => f.photoId));
    let best: { hint: NameHint; overlap: number } | undefined;
    for (const hint of hints) {
      if (used.has(hint.name)) continue;
      const overlap = hint.photoIds.filter((id) => photos.has(id)).length;
      if (overlap > (best?.overlap ?? 0)) best = { hint, overlap };
    }
    if (!best || best.overlap * 2 <= photos.size) continue;
    if (photos.size === 1) {
      const [only] = photos;
      if (hints.filter((h) => h.photoIds.includes(only)).length !== 1) continue;
    }
    await tx.smartAlbum.update({ where: { id: album.id }, data: { name: best.hint.name } });
    used.add(best.hint.name);
  }
}

/** One scan at a time per trip, so two people organising at once can't each start the same new person. */
async function lockTrip(tx: Prisma.TransactionClient, tripId: string) {
  await tx.$queryRaw`SELECT id FROM trips WHERE id = ${tripId} FOR UPDATE`;
}

@UseGuards(TripAccessGuard)
@RequiresTripRole("viewer")
@Controller("trips/:tripId/smart-albums")
export class SmartAlbumsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly writer: TripWriter,
  ) {}

  /** The albums, each with its photos, and which photos have been looked at already. */
  @Get()
  async list(@Param("tripId") tripId: string) {
    const trip = await this.prisma.trip.findUniqueOrThrow({ where: { id: tripId }, select: { smartAlbums: true } });
    if (!trip.smartAlbums) return { enabled: false, people: [], scenes: [], unsure: [], scanned: [] };
    const [albums, faces, scans] = await Promise.all([
      this.prisma.smartAlbum.findMany({ where: { tripId }, orderBy: [{ number: "asc" }, { createdAt: "asc" }] }),
      this.prisma.photoFace.findMany({ where: { tripId }, select: { id: true, photoId: true, albumId: true, box: true }, orderBy: { id: "asc" } }),
      this.prisma.photoScan.findMany({ where: { tripId }, select: { photoId: true, sceneAlbumId: true } }),
    ]);
    const photos = new Map<string, Set<string>>();
    const cover = new Map<string, { photoId: string; box: number[] }>();
    const facesOf = new Map<string, { id: string; photoId: string; box: number[] }[]>();
    const unsure: { id: string; photoId: string; box: number[] }[] = [];
    for (const f of faces) {
      if (!f.albumId) {
        unsure.push({ id: f.id, photoId: f.photoId, box: f.box });
        continue;
      }
      if (!facesOf.has(f.albumId)) facesOf.set(f.albumId, []);
      facesOf.get(f.albumId)!.push({ id: f.id, photoId: f.photoId, box: f.box });
      if (!photos.has(f.albumId)) photos.set(f.albumId, new Set());
      photos.get(f.albumId)!.add(f.photoId);
      // The biggest face makes the clearest cover.
      const c = cover.get(f.albumId);
      if (!c || f.box[2] * f.box[3] > c.box[2] * c.box[3]) cover.set(f.albumId, { photoId: f.photoId, box: f.box });
    }
    for (const s of scans) {
      if (!s.sceneAlbumId) continue;
      if (!photos.has(s.sceneAlbumId)) photos.set(s.sceneAlbumId, new Set());
      photos.get(s.sceneAlbumId)!.add(s.photoId);
    }
    const shaped = albums
      .map((a) => {
        const ids = [...(photos.get(a.id) ?? [])];
        const label = a.kind === "person" ? `Person ${a.number}` : SCENE_NAMES[a.sceneKey as keyof typeof SCENE_NAMES] ?? "Other";
        return { id: a.id, kind: a.kind, name: a.name || label, named: !!a.name, photoIds: ids, faces: facesOf.get(a.id) ?? [], cover: cover.get(a.id) ?? (ids[0] ? { photoId: ids[0], box: null } : null) };
      })
      // An album empties when its photos are deleted; it simply stops showing.
      .filter((a) => a.photoIds.length > 0);
    const byCount = (a: { photoIds: string[] }, b: { photoIds: string[] }) => b.photoIds.length - a.photoIds.length;
    return {
      enabled: true,
      people: shaped.filter((a) => a.kind === "person").sort(byCount),
      scenes: shaped.filter((a) => a.kind === "scene").sort(byCount),
      unsure,
      scanned: scans.map((s) => s.photoId),
    };
  }

  /** Turning it off deletes every face and album for the trip, as face data shouldn't outlive the choice. */
  @Put("settings")
  async settings(@Param("tripId") tripId: string, @Actor() actor: TripActor, @CurrentUser() user: User, @Body() body: unknown) {
    enforce(canEditTrip(actor));
    const { enabled } = parse(settingsBody, body);
    await this.writer.run(tripId, user.id, async ({ tx, log }) => {
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: { smartAlbums: true } });
      if (trip.smartAlbums === enabled) return;
      await tx.trip.update({ where: { id: tripId }, data: { smartAlbums: enabled, smartAlbumNames: Prisma.DbNull } });
      if (!enabled) {
        await tx.photoFace.deleteMany({ where: { tripId } });
        await tx.photoScan.deleteMany({ where: { tripId } });
        await tx.smartAlbum.deleteMany({ where: { tripId } });
      }
      await log(enabled ? "turned on smart albums for Memories" : "turned off smart albums and deleted their face data", "memory");
    });
    return { ok: true };
  }

  /** Saves what the browser found in one photo and files it: under each person in it, or under one scene. */
  @HttpCode(200)
  @Post("scan")
  async scan(@Param("tripId") tripId: string, @Actor() actor: TripActor, @CurrentUser() user: User, @Body() body: unknown) {
    enforce(canContribute(actor));
    const input = parse(scanBody, body);
    return this.writer.run(tripId, user.id, async ({ tx }) => {
      await lockTrip(tx, tripId);
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: { smartAlbums: true, smartAlbumNames: true } });
      if (!trip.smartAlbums) throw new ConflictException({ message: "Smart albums are turned off for this trip" });
      const photo = await tx.photo.findFirst({ where: { id: input.photoId, tripId }, select: { kind: true } });
      if (!photo) throw new NotFoundException({ message: "That photo is no longer in this trip" });
      if (photo.kind !== "photo") throw new ConflictException({ message: "Only photos go into smart albums" });

      // Two people with Memories open can both sort a new photo. The first answer stands, so faces someone has
      // already moved by hand aren't replaced.
      const done = await tx.photoScan.findUnique({ where: { photoId: input.photoId }, select: { sceneAlbumId: true } });
      if (done) {
        const faces = await tx.photoFace.findMany({ where: { photoId: input.photoId, albumId: { not: null } }, select: { albumId: true } });
        return { albumIds: done.sceneAlbumId ? [done.sceneAlbumId] : faces.map((f) => f.albumId!) };
      }

      let sceneAlbumId: string | null = null;
      const albumIds: string[] = [];
      if (input.faces.length) {
        // A photo with anyone in it belongs with its people, never with a scene.
        const people = await tx.smartAlbum.findMany({ where: { tripId, kind: "person" }, select: { id: true, number: true, faces: { select: { embedding: true } } } });
        const known = people.filter((p) => p.faces.length);
        const matched = matchFaces(input.faces.map((f) => f.embedding), known.map((p) => p.faces.map((f) => f.embedding)), SAME_PERSON, input.faces.map((f) => !!f.side));
        let next = people.reduce((m, p) => Math.max(m, p.number), 0);
        for (const [i, face] of input.faces.entries()) {
          let albumId: string | null = matched[i] >= 0 ? known[matched[i]].id : null;
          if (matched[i] === NEW_PERSON) albumId = (await tx.smartAlbum.create({ data: { tripId, kind: "person", number: ++next } })).id;
          await tx.photoFace.create({ data: { tripId, photoId: input.photoId, albumId, box: face.box, embedding: unit(face.embedding) } });
          if (albumId) albumIds.push(albumId);
        }
      } else {
        const sceneKey = input.scene ?? "other";
        const album = await tx.smartAlbum.upsert({ where: { tripId_sceneKey: { tripId, sceneKey } }, update: {}, create: { tripId, kind: "scene", sceneKey } });
        sceneAlbumId = album.id;
        albumIds.push(album.id);
      }
      await tx.photoScan.create({ data: { photoId: input.photoId, tripId, sceneAlbumId } });
      if (input.faces.length) await restoreNames(tx, tripId, albumIds, (trip.smartAlbumNames as NameHint[] | null) ?? []);
      return { albumIds };
    });
  }

  /** Anyone who can add to the trip can name an album, e.g. "Person 3" becomes "Rohan". An empty name resets it. */
  @Patch(":albumId")
  async rename(@Param("tripId") tripId: string, @Param("albumId") albumId: string, @Actor() actor: TripActor, @CurrentUser() user: User, @Body() body: unknown) {
    enforce(canContribute(actor));
    const { name } = parse(renameBody, body);
    await this.writer.run(tripId, user.id, async ({ tx }) => {
      const album = await tx.smartAlbum.findFirst({ where: { id: albumId, tripId } });
      if (!album) throw new NotFoundException({ message: "That album no longer exists" });
      await tx.smartAlbum.update({ where: { id: albumId }, data: { name: name ? name : null } });
    });
    return { ok: true };
  }

  /** Two albums turned out to be one person: everything in this one moves to the other, which keeps its name if it has one. */
  @HttpCode(200)
  @Post(":albumId/merge")
  async merge(@Param("tripId") tripId: string, @Param("albumId") albumId: string, @Actor() actor: TripActor, @CurrentUser() user: User, @Body() body: unknown) {
    enforce(canContribute(actor));
    const { into } = parse(mergeBody, body);
    if (into === albumId) throw new ConflictException({ message: "Pick a different person to merge with" });
    await this.writer.run(tripId, user.id, async ({ tx }) => {
      await lockTrip(tx, tripId);
      const [from, to] = await Promise.all([albumId, into].map((id) => tx.smartAlbum.findFirst({ where: { id, tripId, kind: "person" } })));
      if (!from || !to) throw new NotFoundException({ message: "That person's album no longer exists" });
      await tx.photoFace.updateMany({ where: { albumId: from.id }, data: { albumId: to.id } });
      if (!to.name && from.name) await tx.smartAlbum.update({ where: { id: to.id }, data: { name: from.name } });
      await tx.smartAlbum.delete({ where: { id: from.id } });
    });
    return { ok: true };
  }

  /** Puts one face with the right person, someone new, or back under "Not sure who". It also teaches later matches. */
  @HttpCode(200)
  @Post("faces/:faceId/move")
  async moveFace(@Param("tripId") tripId: string, @Param("faceId") faceId: string, @Actor() actor: TripActor, @CurrentUser() user: User, @Body() body: unknown) {
    enforce(canContribute(actor));
    const { to } = parse(moveBody, body);
    return this.writer.run(tripId, user.id, async ({ tx }) => {
      await lockTrip(tx, tripId);
      const face = await tx.photoFace.findFirst({ where: { id: faceId, tripId } });
      if (!face) throw new NotFoundException({ message: "That face is no longer in this trip's albums" });
      let albumId: string | null = null;
      if (to === "new") {
        const last = await tx.smartAlbum.aggregate({ where: { tripId, kind: "person" }, _max: { number: true } });
        albumId = (await tx.smartAlbum.create({ data: { tripId, kind: "person", number: (last._max.number ?? 0) + 1 } })).id;
      } else if (to) {
        const album = await tx.smartAlbum.findFirst({ where: { id: to, tripId, kind: "person" }, select: { id: true } });
        if (!album) throw new NotFoundException({ message: "That person's album no longer exists" });
        albumId = album.id;
      }
      await tx.photoFace.update({ where: { id: face.id }, data: { albumId } });
      // A person left with no photos goes away, so a wrong split can be emptied out.
      if (face.albumId && face.albumId !== albumId && !(await tx.photoFace.count({ where: { albumId: face.albumId } }))) {
        await tx.smartAlbum.delete({ where: { id: face.albumId } });
      }
      return { albumId };
    });
  }

  /**
   * For admins: forget how the photos were sorted and sort them all again with the latest rules, e.g. after side
   * views stopped starting new people. Names carry over to new albums made of mostly the same photos; faces moved
   * by hand are sorted afresh. The photos are looked at again by whoever has Memories open next.
   */
  @HttpCode(200)
  @Post("resort")
  async resort(@Param("tripId") tripId: string, @Actor() actor: TripActor, @CurrentUser() user: User) {
    enforce(canEditTrip(actor));
    await this.writer.run(tripId, user.id, async ({ tx, log }) => {
      await lockTrip(tx, tripId);
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: { smartAlbums: true, smartAlbumNames: true } });
      if (!trip.smartAlbums) throw new ConflictException({ message: "Smart albums are turned off for this trip" });
      const named = await tx.smartAlbum.findMany({ where: { tripId, kind: "person", name: { not: null } }, select: { name: true, faces: { select: { photoId: true } } } });
      const hints: NameHint[] = named.map((a) => ({ name: a.name!, photoIds: [...new Set(a.faces.map((f) => f.photoId))] })).filter((h) => h.photoIds.length);
      // A name from an earlier re-sort that hasn't found its album yet is kept too.
      for (const old of (trip.smartAlbumNames as NameHint[] | null) ?? []) if (!hints.some((h) => h.name === old.name)) hints.push(old);
      await tx.photoFace.deleteMany({ where: { tripId } });
      await tx.photoScan.deleteMany({ where: { tripId } });
      await tx.smartAlbum.deleteMany({ where: { tripId } });
      await tx.trip.update({ where: { id: tripId }, data: { smartAlbumNames: hints as unknown as Prisma.InputJsonValue } });
      await log("started sorting the smart albums again", "memory");
    });
    return { ok: true };
  }
}
