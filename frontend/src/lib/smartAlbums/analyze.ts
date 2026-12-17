// Smart albums, in the browser: find the faces in a photo (YuNet), turn each into 128 numbers that are close for the
// same person (SFace), and, for a photo with nobody in it, pick the kind of scene (SigLIP). Photos never leave
// the device for this; only the numbers go to the server. All three models are free, with licences that allow use
// in an app like this: YuNet (MIT), SFace (Apache 2.0), SigLIP (Apache 2.0).
import type { InferenceSession, Tensor } from "onnxruntime-web";
import sceneLabels from "./sceneLabels.json";
import { SCENE_KEYS, type SceneKey } from "./scenes";

// Pinned to exact revisions, so a change upstream can't change how photos are grouped.
const YUNET_URL = "https://huggingface.co/opencv/face_detection_yunet/resolve/3cc26e7f1014a5ee5d74a42acee58bafc9d0a310/face_detection_yunet_2023mar.onnx";
const SFACE_URL = "https://huggingface.co/opencv/face_recognition_sface/resolve/3d7082438a6e4551e840c9b2bb60b71e8da4b524/face_recognition_sface_2021dec.onnx";
const ORT_WASM = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";
const MODEL_CACHE = "tripos-models-v1";

/** YuNet's fixed input size. Bigger photos are also looked at in overlapping tiles, so small faces in group shots are found. */
const SIZE = 640;
/** Photos are worked on at up to this size: enough detail for faces at the back of a group photo. */
const WORK_MAX = 2048;
/** How sure YuNet must be. Real faces score about 0.9+; blurry backgrounds in zoomed tiles can reach 0.8. */
const MIN_SCORE = 0.85;
/** Faces smaller than this (in pixels, at working size) are too blurry to tell people apart reliably. */
const MIN_FACE = 28;
/** Below this, a photo with no people goes to "Everything else" rather than a guessed scene. */
const MIN_SCENE = -0.015;
/** The positions SFace expects eyes, nose and mouth corners to be in, on its 112×112 input. */
const TEMPLATE: [number, number][] = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

export interface FoundFace {
  /** x, y, width, height as fractions of the photo. */
  box: [number, number, number, number];
  embedding: number[];
  /** Turned well to the side. The face model can't tell people apart reliably from a profile. */
  side?: boolean;
}
export interface PhotoAnalysis {
  faces: FoundFace[];
  scene: SceneKey | null;
}

type Ort = typeof import("onnxruntime-web");
let ortModule: Promise<Ort> | undefined;
let detector: Promise<InferenceSession> | undefined;
let recognizer: Promise<InferenceSession> | undefined;
let siglip: Promise<{ embed: (blob: Blob) => Promise<number[]> }> | undefined;

/** Model files are big, so they're kept in the browser's cache after the first download. */
async function cachedBytes(url: string) {
  try {
    const cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(url);
    if (hit) return new Uint8Array(await hit.arrayBuffer());
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn't download a model (${res.status})`);
    await cache.put(url, res.clone());
    return new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("Couldn't")) throw e;
    // No Cache API (private browsing): just download it.
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Couldn't download a model (${res.status})`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

function ort() {
  ortModule ??= import("onnxruntime-web").then((m) => {
    m.env.wasm.wasmPaths = ORT_WASM;
    m.env.logLevel = "error";
    return m;
  });
  return ortModule;
}
const session = async (url: string) => (await ort()).InferenceSession.create(await cachedBytes(url), { executionProviders: ["wasm"], logSeverityLevel: 3 });

const unit = (v: ArrayLike<number>) => {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  return Array.from(v, (x) => x / n);
};

/** Draws (part of) the photo into a canvas. */
function canvasOf(w: number, h: number) {
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  return { c, ctx };
}

interface Detection { score: number; box: [number, number, number, number]; kps: [number, number][] }

/** Runs YuNet on one square region of the photo, letterboxed into 640×640, and maps what it finds back. */
async function detectRegion(img: ImageBitmap, sx: number, sy: number, sw: number, sh: number): Promise<Detection[]> {
  const o = await ort();
  const net = await (detector ??= session(YUNET_URL));
  const scale = SIZE / Math.max(sw, sh);
  const { ctx } = canvasOf(SIZE, SIZE);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw * scale, sh * scale);
  const px = ctx.getImageData(0, 0, SIZE, SIZE).data;
  // YuNet reads blue, green, red, 0-255, channels first.
  const input = new Float32Array(3 * SIZE * SIZE);
  for (let i = 0, p = 0; i < SIZE * SIZE; i++, p += 4) {
    input[i] = px[p + 2];
    input[SIZE * SIZE + i] = px[p + 1];
    input[2 * SIZE * SIZE + i] = px[p];
  }
  const out = await net.run({ input: new o.Tensor("float32", input, [1, 3, SIZE, SIZE]) });
  const found: Detection[] = [];
  for (const stride of [8, 16, 32]) {
    const cols = SIZE / stride;
    const cls = (out[`cls_${stride}`] as Tensor).data as Float32Array;
    const obj = (out[`obj_${stride}`] as Tensor).data as Float32Array;
    const bb = (out[`bbox_${stride}`] as Tensor).data as Float32Array;
    const kp = (out[`kps_${stride}`] as Tensor).data as Float32Array;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < MIN_SCORE) continue;
      const r = Math.floor(i / cols), c = i % cols;
      const cx = (c + bb[i * 4]) * stride, cy = (r + bb[i * 4 + 1]) * stride;
      const w = Math.exp(bb[i * 4 + 2]) * stride, h = Math.exp(bb[i * 4 + 3]) * stride;
      const kps: [number, number][] = [];
      for (let n = 0; n < 5; n++) kps.push([sx + ((kp[i * 10 + 2 * n] + c) * stride) / scale, sy + ((kp[i * 10 + 2 * n + 1] + r) * stride) / scale]);
      found.push({ score, box: [sx + (cx - w / 2) / scale, sy + (cy - h / 2) / scale, w / scale, h / scale], kps });
    }
  }
  return found;
}

function overlap(a: Detection["box"], b: Detection["box"]) {
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return inter / Math.min(a[2] * a[3], b[2] * b[3]);
}

/** Every face in the photo: the whole photo first, then overlapping tiles for the small ones. */
async function detectFaces(img: ImageBitmap) {
  const { width: W, height: H } = img;
  let all = await detectRegion(img, 0, 0, W, H);
  if (Math.max(W, H) > 900) {
    const tile = Math.round(Math.max(W, H) * 0.55);
    for (const ty of [0, Math.max(0, H - tile)]) for (const tx of [0, Math.max(0, W - tile)]) all = all.concat(await detectRegion(img, tx, ty, Math.min(tile, W - tx), Math.min(tile, H - ty)));
  }
  all.sort((a, b) => b.score - a.score);
  const kept: Detection[] = [];
  for (const d of all) if (!kept.some((k) => overlap(k.box, d.box) > 0.4)) kept.push(d);
  return kept.filter((d) => d.box[2] >= MIN_FACE && d.box[3] >= MIN_FACE);
}

/** The rotation, scale and shift that best moves the five landmarks onto SFace's template (Umeyama). */
function similarity(src: [number, number][]) {
  const n = src.length;
  let mx = 0, my = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { mx += src[i][0]; my += src[i][1]; dx += TEMPLATE[i][0]; dy += TEMPLATE[i][1]; }
  mx /= n; my /= n; dx /= n; dy /= n;
  let sxx = 0, sxy = 0, v = 0;
  for (let i = 0; i < n; i++) {
    const ax = src[i][0] - mx, ay = src[i][1] - my, bx = TEMPLATE[i][0] - dx, by = TEMPLATE[i][1] - dy;
    sxx += ax * bx + ay * by;
    sxy += ax * by - ay * bx;
    v += ax * ax + ay * ay;
  }
  const a = sxx / v, b = sxy / v;
  return { a, b, tx: dx - (a * mx - b * my), ty: dy - (b * mx + a * my) };
}

/** SFace's 128 numbers for one face: the face is straightened and cropped to 112×112 first. */
async function embed(img: ImageBitmap, kps: [number, number][]) {
  const o = await ort();
  const net = await (recognizer ??= session(SFACE_URL));
  const { a, b, tx, ty } = similarity(kps);
  const { ctx } = canvasOf(112, 112);
  ctx.setTransform(a, b, -b, a, tx, ty);
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, 112, 112).data;
  // SFace reads red, green, blue, 0-255, channels first.
  const input = new Float32Array(3 * 112 * 112);
  for (let i = 0, p = 0; i < 112 * 112; i++, p += 4) {
    input[i] = px[p];
    input[112 * 112 + i] = px[p + 1];
    input[2 * 112 * 112 + i] = px[p + 2];
  }
  const out = await net.run({ data: new o.Tensor("float32", input, [1, 3, 112, 112]) });
  return unit(out.fc1.data as Float32Array);
}

/** SigLIP's image half, loaded only when a photo has nobody in it. */
function sceneModel() {
  siglip ??= (async () => {
    const { AutoProcessor, RawImage, SiglipVisionModel, env } = await import("@huggingface/transformers");
    env.allowLocalModels = false;
    const opts = { revision: sceneLabels.revision };
    const [processor, model] = await Promise.all([AutoProcessor.from_pretrained(sceneLabels.model, opts), SiglipVisionModel.from_pretrained(sceneLabels.model, { ...opts, dtype: "q8" })]);
    return {
      embed: async (blob: Blob) => {
        const image = await RawImage.fromBlob(blob);
        const { pooler_output } = await model(await processor(image));
        return unit(pooler_output.data as Float32Array);
      },
    };
  })();
  return siglip;
}

async function pickScene(blob: Blob): Promise<SceneKey> {
  const e = await (await sceneModel()).embed(blob);
  let best: SceneKey = "other", bestScore = -Infinity;
  for (const key of SCENE_KEYS) {
    const label = (sceneLabels.labels as Record<string, number[]>)[key];
    if (!label) continue;
    const score = label.reduce((s, x, i) => s + x * e[i], 0);
    if (score > bestScore) { bestScore = score; best = key; }
  }
  return bestScore >= MIN_SCENE ? best : "other";
}

/**
 * How far a face is turned, from its landmarks: how far the nose sits from the middle of the eyes, measured in
 * eye-widths. Front-on is about 0 and a three-quarter view about 0.35; past 0.45 SFace stops being reliable, so it counts as a side view.
 */
const SIDE_VIEW = 0.45;
function isSideView(kps: [number, number][]) {
  const [left, right, nose] = kps;
  const eyes = Math.hypot(right[0] - left[0], right[1] - left[1]);
  if (eyes < 1) return true;
  const mid = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
  // Along the line between the eyes, so a tilted head isn't mistaken for a turned one.
  const along = ((nose[0] - mid[0]) * (right[0] - left[0]) + (nose[1] - mid[1]) * (right[1] - left[1])) / (eyes * eyes);
  return Math.abs(along) > SIDE_VIEW;
}

/** What smart albums need from one photo: its faces, or, with nobody in it, its scene. */
export async function analyzePhoto(url: string): Promise<PhotoAnalysis> {
  // Tests can stand in for the models, which are too big to download on every run.
  const fake = (globalThis as { __triposAnalyzePhoto?: (url: string) => Promise<PhotoAnalysis> }).__triposAnalyzePhoto;
  if (fake) return fake(url);
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error(`Couldn't load the photo (${res.status})`);
  const blob = await res.blob();
  const original = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const shrink = Math.min(1, WORK_MAX / Math.max(original.width, original.height));
  const img = shrink < 1 ? await createImageBitmap(original, { resizeWidth: Math.round(original.width * shrink), resizeHeight: Math.round(original.height * shrink), resizeQuality: "high" }) : original;
  try {
    const faces: FoundFace[] = [];
    for (const d of await detectFaces(img)) {
      faces.push({ box: [d.box[0] / img.width, d.box[1] / img.height, d.box[2] / img.width, d.box[3] / img.height], embedding: await embed(img, d.kps), side: isSideView(d.kps) });
    }
    return { faces, scene: faces.length ? null : await pickScene(blob) };
  } finally {
    if (img !== original) img.close();
    original.close();
  }
}
