import { Body, ConflictException, Controller, Get, HttpCode, NotFoundException, Param, Patch, Post, Put, UseGuards } from "@nestjs/common";
import { z } from "zod";
import { CurrentUser } from "../auth/session.guard.js";
import { Actor, enforce, RequiresTripRole, TripAccessGuard } from "../authz/trip-access.guard.js";
import { canContribute, canEditTrip } from "../authz/trip-policies.js";
import type { TripActor } from "../authz/trip-roles.js";
import { parse } from "../common/validation.js";
import type { Prisma, User } from "../generated/prisma/client.js";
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

const scanBody = z.object({
  photoId: z.string().min(1).max(100),
  faces: z.array(z.object({
    box: z.array(z.number().min(-0.5).max(1.5)).length(4),
    embedding: z.array(z.number().finite()).length(EMBEDDING_SIZE),
  })).max(40),
  scene: z.enum(SCENE_KEYS).nullable().optional(),
});
const settingsBody = z.object({ enabled: z.boolean() });
const renameBody = z.object({ name: z.string().trim().max(40).nullable() });

const unit = (v: number[]) => {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};
const cosine = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/**
 * Matches the faces of one photo to the people already found. Each face goes to the person whose closest faces
 * it is most like, if that's alike enough; two faces in one photo are never the same person. Returns, for each
 * face, the index of the person it joins, or -1 for someone new.
 */
export function matchFaces(faces: number[][], people: number[][][], threshold = SAME_PERSON): number[] {
  const pairs: { face: number; person: number; score: number }[] = [];
  faces.forEach((f, fi) => {
    const face = unit(f);
    people.forEach((members, pi) => {
      const sims = members.map((m) => cosine(face, unit(m))).sort((a, b) => b - a).slice(0, TOP_K);
      const score = sims.reduce((s, x) => s + x, 0) / Math.max(1, sims.length);
      if (score >= threshold) pairs.push({ face: fi, person: pi, score });
    });
  });
  pairs.sort((a, b) => b.score - a.score);
  const result = faces.map(() => -1);
  const taken = new Set<number>();
  for (const p of pairs) {
    if (result[p.face] !== -1 || taken.has(p.person)) continue;
    result[p.face] = p.person;
    taken.add(p.person);
  }
  return result;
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
    if (!trip.smartAlbums) return { enabled: false, people: [], scenes: [], scanned: [] };
    const [albums, faces, scans] = await Promise.all([
      this.prisma.smartAlbum.findMany({ where: { tripId }, orderBy: [{ number: "asc" }, { createdAt: "asc" }] }),
      this.prisma.photoFace.findMany({ where: { tripId }, select: { photoId: true, albumId: true, box: true }, orderBy: { id: "asc" } }),
      this.prisma.photoScan.findMany({ where: { tripId }, select: { photoId: true, sceneAlbumId: true } }),
    ]);
    const photos = new Map<string, Set<string>>();
    const cover = new Map<string, { photoId: string; box: number[] }>();
    for (const f of faces) {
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
        return { id: a.id, kind: a.kind, name: a.name || label, named: !!a.name, photoIds: ids, cover: cover.get(a.id) ?? (ids[0] ? { photoId: ids[0], box: null } : null) };
      })
      // An album empties when its photos are deleted; it simply stops showing.
      .filter((a) => a.photoIds.length > 0);
    const byCount = (a: { photoIds: string[] }, b: { photoIds: string[] }) => b.photoIds.length - a.photoIds.length;
    return {
      enabled: true,
      people: shaped.filter((a) => a.kind === "person").sort(byCount),
      scenes: shaped.filter((a) => a.kind === "scene").sort(byCount),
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
      await tx.trip.update({ where: { id: tripId }, data: { smartAlbums: enabled } });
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
      const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: { smartAlbums: true } });
      if (!trip.smartAlbums) throw new ConflictException({ message: "Smart albums are turned off for this trip" });
      const photo = await tx.photo.findFirst({ where: { id: input.photoId, tripId }, select: { kind: true } });
      if (!photo) throw new NotFoundException({ message: "That photo is no longer in this trip" });
      if (photo.kind !== "photo") throw new ConflictException({ message: "Only photos go into smart albums" });

      // Scanning again replaces what was found before.
      await tx.photoFace.deleteMany({ where: { photoId: input.photoId } });
      await tx.photoScan.deleteMany({ where: { photoId: input.photoId } });

      let sceneAlbumId: string | null = null;
      const albumIds: string[] = [];
      if (input.faces.length) {
        // A photo with anyone in it belongs with its people, never with a scene.
        const people = await tx.smartAlbum.findMany({ where: { tripId, kind: "person" }, select: { id: true, number: true, faces: { select: { embedding: true } } } });
        const known = people.filter((p) => p.faces.length);
        const matched = matchFaces(input.faces.map((f) => f.embedding), known.map((p) => p.faces.map((f) => f.embedding)));
        let next = people.reduce((m, p) => Math.max(m, p.number), 0);
        for (const [i, face] of input.faces.entries()) {
          let albumId = matched[i] >= 0 ? known[matched[i]].id : null;
          if (!albumId) albumId = (await tx.smartAlbum.create({ data: { tripId, kind: "person", number: ++next } })).id;
          await tx.photoFace.create({ data: { tripId, photoId: input.photoId, albumId, box: face.box, embedding: unit(face.embedding) } });
          albumIds.push(albumId);
        }
      } else {
        const sceneKey = input.scene ?? "other";
        const album = await tx.smartAlbum.upsert({ where: { tripId_sceneKey: { tripId, sceneKey } }, update: {}, create: { tripId, kind: "scene", sceneKey } });
        sceneAlbumId = album.id;
        albumIds.push(album.id);
      }
      await tx.photoScan.create({ data: { photoId: input.photoId, tripId, sceneAlbumId } });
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
}
