// Smart albums: people and scenes in Memories. Runs against a live server (`pnpm run db:up`, `pnpm run dev`).
import "dotenv/config";
import { randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { matchFaces, NEW_PERSON, NOT_SURE } from "../src/trips/smart-albums.controller.js";

vi.setConfig({ testTimeout: 30_000 });

const BASE = process.env.API_URL ?? "http://localhost:4000";
const COVER = "https://images.unsplash.com/photo-1614082242765-7c98ca0f3df3";
const tag = randomUUID().slice(0, 8);
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL as string }) });
let counter = 0;

class Client {
  cookie = "";
  id = "";
  async req(method: string, path: string, body?: unknown) {
    const res = await fetch(`${BASE}/api${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) this.cookie = setCookie.split(";")[0];
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  }
  static async person(name: string) {
    const c = new Client();
    const email = `${name}-${tag}-${++counter}@example.test`;
    expect((await c.req("POST", "/auth/signup", { name: `${name} Tester`, email, password: "correct-horse" })).status).toBeLessThan(300);
    c.id = (await c.req("GET", "/state")).body.user.id;
    await db.user.update({ where: { id: c.id }, data: { emailVerifiedAt: new Date(), onboarded: true } });
    return c;
  }
}

/** A made-up face: a direction in 128 dimensions, with a little noise so each photo of someone differs. */
function face(person: number, noise = 0.15) {
  let seed = person * 9973 + ++counter * 31;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  return Array.from({ length: 128 }, (_, i) => (i % 16 === person % 16 ? 1 : 0) + rand() * noise);
}
const box = [0.4, 0.3, 0.2, 0.25];

let owner: Client;
let member: Client;
let viewer: Client;
let tripId: string;

async function photo(kind: "photo" | "video" = "photo") {
  const id = `ph-${tag}-${++counter}`;
  await db.photo.create({ data: { id, tripId, url: `/api/files/test-${id}`, authorId: owner.id, kind } });
  return id;
}

beforeAll(async () => {
  [owner, member, viewer] = await Promise.all([Client.person("Ishita"), Client.person("Rohan"), Client.person("Priya")]);
  tripId = `trip-${randomUUID().slice(0, 12)}`;
  const trip = await owner.req("POST", "/trips", { id: tripId, name: "Album Trip", destination: "Goa", cover: COVER, startDate: "2030-03-01", endDate: "2030-03-04" });
  expect(trip.status).toBe(201);
  for (const c of [member, viewer]) await c.req("POST", `/invites/${trip.body.joinCode}/accept`);
  await owner.req("PATCH", `/trips/${tripId}/members/${viewer.id}`, { role: "viewer" });
});
afterAll(() => db.$disconnect());

describe("matching faces", () => {
  it("joins the closest person, starts someone new otherwise, and never puts two faces of one photo together", () => {
    const people = [[face(1), face(1)], [face(2)]];
    expect(matchFaces([face(1)], people)).toEqual([0]);
    expect(matchFaces([face(3)], people)).toEqual([-1]);
    expect(matchFaces([face(2), face(1), face(5)], people)).toEqual([1, 0, -1]);
    // Two faces that both look like person 0: only the closer one joins.
    expect(matchFaces([face(1), face(1)], people).filter((x) => x === 0)).toHaveLength(1);
  });

  it("only files a side view when it's clearly one person, and never starts someone new from one", () => {
    const people = [[face(1), face(1)], [face(2)]];
    expect(matchFaces([face(1)], people, undefined, [true])).toEqual([0]);
    expect(matchFaces([face(3)], people, undefined, [true])).toEqual([NOT_SURE]);
    expect(matchFaces([face(3)], people, undefined, [false])).toEqual([NEW_PERSON]);
    // Halfway between two people is not clearly either, though each alone would be close enough.
    const between = face(1).map((x, i) => x + face(2)[i]);
    expect(matchFaces([between], people, 0.3)).not.toEqual([NOT_SURE]);
    expect(matchFaces([between], people, 0.3, [true])).toEqual([NOT_SURE]);
  });
});

describe("smart albums", () => {
  it("are off until an admin turns them on", async () => {
    expect((await owner.req("GET", `/trips/${tripId}/smart-albums`)).body).toMatchObject({ enabled: false, people: [] });
    const id = await photo();
    expect((await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: id, faces: [] })).status).toBe(409);
    expect((await member.req("PUT", `/trips/${tripId}/smart-albums/settings`, { enabled: true })).status).toBe(403);
    expect((await owner.req("PUT", `/trips/${tripId}/smart-albums/settings`, { enabled: true })).status).toBe(200);
  });

  it("files people, group photos under everyone in them, and photos without people under a scene", async () => {
    const [a1, a2, b1, group, food, hills] = await Promise.all([photo(), photo(), photo(), photo(), photo(), photo()]);
    const scan = (photoId: string, faces: number[][], scene?: string) => member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId, faces: faces.map((embedding) => ({ box, embedding })), scene });
    expect((await scan(a1, [face(1)])).status).toBe(200);
    expect((await scan(a2, [face(1)])).status).toBe(200);
    expect((await scan(b1, [face(2)])).status).toBe(200);
    expect((await scan(group, [face(1), face(2)])).status).toBe(200);
    expect((await scan(food, [], "food")).status).toBe(200);
    expect((await scan(hills, [], "mountains")).status).toBe(200);

    const { body } = await viewer.req("GET", `/trips/${tripId}/smart-albums`);
    expect(body.people).toHaveLength(2);
    const [first, second] = body.people;
    expect(first.photoIds.sort()).toEqual([a1, a2, group].sort());
    expect(second.photoIds.sort()).toEqual([b1, group].sort());
    expect(body.people.map((p: { name: string }) => p.name).sort()).toEqual(["Person 1", "Person 2"]);
    expect(body.scenes.map((s: { name: string }) => s.name).sort()).toEqual(["Food & drinks", "Mountains"]);
    // A photo with a person in it never also lands in a scene.
    expect(body.scenes.flatMap((s: { photoIds: string[] }) => s.photoIds)).not.toContain(group);
    expect(body.scanned).toEqual(expect.arrayContaining([a1, a2, b1, group, food, hills]));
  });

  it("adds a later upload to the person it matches, or starts a new one", async () => {
    const later = await photo();
    const stranger = await photo();
    await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: later, faces: [{ box, embedding: face(2) }] });
    await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: stranger, faces: [{ box, embedding: face(7) }] });
    const { body } = await owner.req("GET", `/trips/${tripId}/smart-albums`);
    expect(body.people).toHaveLength(3);
    expect(body.people.find((p: { photoIds: string[] }) => p.photoIds.includes(later)).photoIds).toHaveLength(3);
    expect(body.people.find((p: { photoIds: string[] }) => p.photoIds.includes(stranger)).name).toBe("Person 3");
  });

  it("lets members rename albums, but not viewers, and refuses videos and other trips' photos", async () => {
    const { body } = await owner.req("GET", `/trips/${tripId}/smart-albums`);
    const person = body.people[0];
    expect((await viewer.req("PATCH", `/trips/${tripId}/smart-albums/${person.id}`, { name: "Rohan" })).status).toBe(403);
    expect((await member.req("PATCH", `/trips/${tripId}/smart-albums/${person.id}`, { name: "Rohan" })).status).toBe(200);
    const renamed = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body.people.find((p: { id: string }) => p.id === person.id);
    expect(renamed).toMatchObject({ name: "Rohan", named: true });
    expect((await viewer.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: person.photoIds[0], faces: [] })).status).toBe(403);
    const video = await photo("video");
    expect((await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: video, faces: [] })).status).toBe(409);
    expect((await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: "not-in-this-trip", faces: [] })).status).toBe(404);
    expect((await member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId: person.photoIds[0], faces: [{ box, embedding: [1, 2, 3] }] })).status).toBe(422);
  });

  it("puts unclear side views under Not sure who, and lets members move faces and merge people", async () => {
    const side = await photo();
    const sideOfTwo = await photo();
    const scanSide = (photoId: string, embedding: number[]) => member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId, faces: [{ box, embedding, side: true }] });
    expect((await scanSide(side, face(5))).status).toBe(200);
    expect((await scanSide(sideOfTwo, face(2))).status).toBe(200);
    let body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.people).toHaveLength(3);
    expect(body.unsure.map((f: { photoId: string }) => f.photoId)).toEqual([side]);
    const two = body.people.find((p: { photoIds: string[] }) => p.photoIds.includes(sideOfTwo));
    expect(two).toBeTruthy();
    expect(body.scenes.flatMap((s: { photoIds: string[] }) => s.photoIds)).not.toContain(side);

    const faceId = body.unsure[0].id;
    const move = (c: Client, to: string | null) => c.req("POST", `/trips/${tripId}/smart-albums/faces/${faceId}/move`, { to });
    expect((await move(viewer, "new")).status).toBe(403);
    expect((await move(member, "not-an-album")).status).toBe(404);
    const made = await move(member, "new");
    expect(made.status).toBe(200);
    body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.unsure).toHaveLength(0);
    const fresh = body.people.find((p: { id: string }) => p.id === made.body.albumId);
    expect(fresh).toMatchObject({ name: "Person 4", photoIds: [side] });
    expect(fresh.faces).toEqual([expect.objectContaining({ id: faceId, photoId: side })]);

    // Moving its only face out removes the person.
    expect((await move(member, null)).status).toBe(200);
    body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.unsure).toHaveLength(1);
    expect(await db.smartAlbum.count({ where: { id: made.body.albumId } })).toBe(0);

    // Merging: everything moves over, and a name carries across to an unnamed person.
    const again = (await move(member, "new")).body.albumId;
    await member.req("PATCH", `/trips/${tripId}/smart-albums/${again}`, { name: "Kabir" });
    const merge = (c: Client, from: string, into: string) => c.req("POST", `/trips/${tripId}/smart-albums/${from}/merge`, { into });
    expect((await merge(viewer, again, two.id)).status).toBe(403);
    expect((await merge(member, again, again)).status).toBe(409);
    expect((await merge(member, again, "nobody")).status).toBe(404);
    expect((await merge(member, again, two.id)).status).toBe(200);
    body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.people).toHaveLength(3);
    const merged = body.people.find((p: { id: string }) => p.id === two.id);
    expect(merged.name).toBe("Kabir");
    expect(merged.photoIds).toEqual(expect.arrayContaining([side, sideOfTwo]));
    expect(await db.smartAlbum.count({ where: { id: again } })).toBe(0);
  });

  it("lets admins sort everything again, keeping names for albums made of mostly the same photos", async () => {
    const before = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    const rohan = before.people.find((p: { name: string }) => p.name === "Rohan");
    const solo = rohan.photoIds.find((id: string) => !before.people.some((p: { id: string; photoIds: string[] }) => p.id !== rohan.id && p.photoIds.includes(id)));
    expect((await member.req("POST", `/trips/${tripId}/smart-albums/resort`)).status).toBe(403);
    expect((await owner.req("POST", `/trips/${tripId}/smart-albums/resort`)).status).toBe(200);
    let body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body).toMatchObject({ enabled: true, people: [], scenes: [], unsure: [], scanned: [] });

    // The browser looks at the photos again: Rohan's face (1) and a stranger who was never named (9).
    const scan = (photoId: string, n: number) => member.req("POST", `/trips/${tripId}/smart-albums/scan`, { photoId, faces: [{ box, embedding: face(n) }] });
    await scan(solo, 1);
    body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.people[0].name).toBe("Rohan");
    const other = await photo();
    await scan(other, 9);
    body = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    expect(body.people.find((p: { photoIds: string[] }) => p.photoIds.includes(other)).named).toBe(false);
  });

  it("forgets deleted photos, and deletes all face data when turned off", async () => {
    const before = (await owner.req("GET", `/trips/${tripId}/smart-albums`)).body;
    const stranger = before.people.find((p: { named: boolean; photoIds: string[] }) => !p.named && p.photoIds.length === 1);
    await db.photo.delete({ where: { id: stranger.photoIds[0] } });
    expect((await owner.req("GET", `/trips/${tripId}/smart-albums`)).body.people.some((p: { id: string }) => p.id === stranger.id)).toBe(false);
    expect((await owner.req("PUT", `/trips/${tripId}/smart-albums/settings`, { enabled: false })).status).toBe(200);
    expect(await db.photoFace.count({ where: { tripId } })).toBe(0);
    expect(await db.smartAlbum.count({ where: { tripId } })).toBe(0);
    expect((await owner.req("GET", `/trips/${tripId}/smart-albums`)).body.enabled).toBe(false);
  });

  it("keeps strangers out", async () => {
    const outsider = await Client.person("Kabir");
    expect((await outsider.req("GET", `/trips/${tripId}/smart-albums`)).status).toBe(403);
  });
});
