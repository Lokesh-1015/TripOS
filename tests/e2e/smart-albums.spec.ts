// Smart albums in Memories: people and places. The real models (YuNet, SFace, SigLIP) are too big to download on
// every run, so a stand-in tells people apart by image width; the app, API and database are all real.
import { expect, test, type Browser, type Page } from '@playwright/test';
import { deflateSync } from 'node:zlib';

const stamp = Date.now().toString(36);
let n = 0;

/** A plain PNG of the given width. Its width says who is "in" it, for the stand-in below. */
function png(width: number, height = 80) {
  const crcTable = Array.from({ length: 256 }, (_, i) => { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf: Buffer) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((width * 3 + 1) * height, 0x88);
  for (let y = 0; y < height; y++) raw[y * (width * 3 + 1)] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Who each width stands for: [people in it] (negative: seen from the side), or a scene for a photo with nobody in it. */
const WHO: Record<number, number[] | string> = { 101: [1], 102: [1], 103: [2], 104: [1, 2], 105: 'food', 106: [1], 107: [-3] };

async function stubModels(page: Page) {
  await page.addInitScript((who) => {
    const face = (person: number) => Array.from({ length: 128 }, (_, i) => (i % 16 === person ? 1 : 0) + Math.sin(i * 7 + person) * 0.05);
    (window as unknown as { __triposAnalyzePhoto: unknown }).__triposAnalyzePhoto = async (url: string) => {
      const bitmap = await createImageBitmap(await (await fetch(url, { credentials: 'include' })).blob());
      const what = who[bitmap.width];
      return Array.isArray(what) ? { faces: what.map((p, i) => ({ box: [0.1 + i * 0.4, 0.2, 0.3, 0.4], embedding: face(Math.abs(p)), side: p < 0 })), scene: null } : { faces: [], scene: what ?? 'other' };
    };
  }, WHO);
}

async function newUser(browser: Browser, first: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await stubModels(page);
  await page.goto('/signup');
  await page.getByTestId('signup-name-input').fill(`${first} Tester`);
  await page.getByTestId('signup-email-input').fill(`${first.toLowerCase()}-sa-${stamp}-${n++}@example.test`);
  await page.getByTestId('signup-password-input').fill('correct-horse');
  await page.getByTestId('signup-submit-button').click();
  await page.getByTestId('onboarding-next-button').click();
  await page.getByTestId('onboarding-finish-button').click();
  await page.getByTestId('onboarding-friends-skip').click();
  await page.getByTestId('dashboard-welcome').waitFor();
  return { page, context, errors };
}

const upload = (page: Page, widths: number[]) =>
  page.getByTestId('memories-file-input').setInputFiles(widths.map((w) => ({ name: `w${w}.png`, mimeType: 'image/png', buffer: png(w) })));

const albums = (page: Page, tripId: string) => page.request.get(`/api/trips/${tripId}/smart-albums`).then((r) => r.json());

test('photos sort into people and places, can be renamed and downloaded, and new uploads join the right person', async ({ browser }) => {
  const owner = await newUser(browser, 'Owner');
  const member = await newUser(browser, 'Member');
  const tripId = `trip-sa-${stamp}`;
  const created = await owner.page.request.post('/api/trips', { data: { id: tripId, name: 'Smart Trip', destination: 'Goa', cover: 'https://images.unsplash.com/photo-1597167231350-d057a45dc868', startDate: '2026-01-10', endDate: '2026-01-14' } });
  expect(created.status()).toBe(201);
  await member.page.request.post(`/api/invites/${(await created.json()).joinCode}/accept`);

  const p = owner.page;
  await p.goto(`/app/trips/${tripId}/memories`);
  await upload(p, [101, 102, 103, 104, 105]);
  await expect(p.locator('[data-testid^="memory-photo-"]')).toHaveCount(5, { timeout: 30_000 });

  await test.step('only an admin is offered the switch, and nothing is sorted before it is on', async () => {
    await member.page.goto(`/app/trips/${tripId}/memories`);
    await expect(member.page.getByTestId('smart-albums-offer')).toHaveCount(0);
    expect((await albums(p, tripId)).enabled).toBe(false);
    await p.getByTestId('smart-albums-enable').click();
  });

  await test.step('people get albums, a group photo is in each, and a photo without people goes to a scene', async () => {
    await p.getByTestId('memories-mode-people').click();
    await expect.poll(async () => (await albums(p, tripId)).scanned.length, { timeout: 30_000 }).toBe(5);
    const data = await albums(p, tripId);
    expect(data.people.map((a: { photoIds: string[] }) => a.photoIds.length).sort()).toEqual([2, 3]);
    const both = data.people[0].photoIds.filter((id: string) => data.people[1].photoIds.includes(id));
    expect(both).toHaveLength(1);
    expect(data.scenes).toHaveLength(1);
    expect(data.scenes[0].name).toBe('Food & drinks');
    expect(data.scenes[0].photoIds).not.toContain(both[0]);
    await expect(p.locator('[data-testid^="smart-album-card-"]')).toHaveCount(2);
    await p.getByTestId('memories-mode-places').click();
    await expect(p.locator('[data-testid^="smart-album-card-"]')).toHaveCount(1);
  });

  await test.step('an album can be renamed, for everyone, and downloaded as a ZIP', async () => {
    await p.getByTestId('memories-mode-people').click();
    const first = (await albums(p, tripId)).people[0];
    await p.getByTestId(`smart-album-rename-${first.id}`).click();
    await p.getByTestId('smart-album-rename-input').fill('Rohan');
    await p.getByTestId('smart-album-rename-save').click();
    await expect(p.getByTestId(`smart-album-name-${first.id}`)).toHaveText('Rohan');
    await member.page.goto(`/app/trips/${tripId}/memories`);
    await member.page.getByTestId('memories-mode-people').click();
    await expect(member.page.getByTestId(`smart-album-name-${first.id}`)).toHaveText('Rohan');
    const [download] = await Promise.all([p.waitForEvent('download'), p.getByTestId(`smart-album-download-${first.id}`).click()]);
    expect(download.suggestedFilename()).toBe('Rohan.zip');
    await p.getByTestId(`smart-album-open-${first.id}`).click();
    await expect(p.locator('[data-testid^="smart-album-photo-"]')).toHaveCount(first.photoIds.length);
  });

  await test.step('a photo added later joins the person it matches', async () => {
    const before = (await albums(p, tripId)).people.find((a: { photoIds: string[] }) => a.photoIds.length === 3);
    await p.getByTestId('memories-mode-photos').click();
    await upload(p, [106]);
    await expect.poll(async () => (await albums(p, tripId)).scanned.length, { timeout: 30_000 }).toBe(6);
    const after = (await albums(p, tripId)).people.find((a: { id: string }) => a.id === before.id);
    expect(after.photoIds).toHaveLength(4);
    expect((await albums(p, tripId)).people).toHaveLength(2);
  });

  await test.step('a side view nobody matches waits under Not sure who, and faces and people can be put right', async () => {
    await upload(p, [107]);
    await expect.poll(async () => (await albums(p, tripId)).scanned.length, { timeout: 30_000 }).toBe(7);
    let data = await albums(p, tripId);
    expect(data.people).toHaveLength(2);
    expect(data.unsure).toHaveLength(1);
    await p.getByTestId('memories-mode-people').click();
    await p.getByTestId('smart-album-unsure-card').click();
    await p.getByTestId(`smart-unsure-face-${data.unsure[0].id}`).click();
    const rohan = data.people.find((a: { name: string }) => a.name === 'Rohan');
    await p.getByTestId(`smart-person-pick-${rohan.id}`).click();
    await expect(p.getByTestId('smart-person-picker')).toHaveCount(0);
    await expect(p.getByTestId('smart-albums-people')).toBeVisible();
    await expect(p.getByTestId('smart-album-unsure-card')).toHaveCount(0);
    data = await albums(p, tripId);
    expect(data.unsure).toHaveLength(0);
    expect(data.people.find((a: { id: string }) => a.id === rohan.id).photoIds).toHaveLength(5);

    // "Not Rohan?" on one photo, then put the other person together with Rohan.
    await p.getByTestId(`smart-album-open-${rohan.id}`).click();
    const moved = data.people.find((a: { id: string }) => a.id === rohan.id).faces.at(-1).photoId;
    await p.getByTestId(`smart-album-not-${moved}`).click();
    await p.getByTestId('smart-person-pick-unsure').click();
    await expect(p.getByTestId('smart-person-picker')).toHaveCount(0);
    await expect(p.getByTestId(`smart-album-photo-${moved}`)).toHaveCount(0);
    expect((await albums(p, tripId)).unsure).toHaveLength(1);
    await p.getByTestId('smart-album-back').click();
    const other = (await albums(p, tripId)).people.find((a: { id: string }) => a.id !== rohan.id);
    await p.getByTestId(`smart-album-open-${other.id}`).click();
    await p.getByTestId('smart-album-merge').click();
    await p.getByTestId(`smart-person-pick-${rohan.id}`).click();
    await expect(p.getByTestId('smart-album-title')).toContainText('Rohan');
    data = await albums(p, tripId);
    expect(data.people).toHaveLength(1);
    await p.getByTestId('smart-album-back').click();
  });

  await test.step('an admin can sort everything again, and names come back', async () => {
    await expect(member.page.getByTestId('smart-albums-resort')).toHaveCount(0);
    await p.getByTestId('smart-albums-resort').click();
    await p.getByTestId('confirm-accept-button').click();
    await expect.poll(async () => (await albums(p, tripId)).scanned.length, { timeout: 30_000 }).toBe(7);
    const data = await albums(p, tripId);
    expect(data.people).toHaveLength(2);
    expect(data.people.filter((a: { name: string }) => a.name === 'Rohan')).toHaveLength(1);
    expect(data.unsure).toHaveLength(1);
    await expect(p.locator('[data-testid^="smart-album-card-"]')).toHaveCount(2);
  });

  await test.step('turning it off removes the albums', async () => {
    await p.getByTestId('memories-mode-people').click();
    await p.getByTestId('smart-albums-disable').click();
    await p.getByTestId('confirm-accept-button').click();
    await expect(p.getByTestId('memories-modes')).toHaveCount(0);
    expect((await albums(p, tripId)).enabled).toBe(false);
  });

  expect(owner.errors).toEqual([]);
  expect(member.errors).toEqual([]);
  await owner.context.close();
  await member.context.close();
});
