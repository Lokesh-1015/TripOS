// Phone photos are far bigger than a screen needs. Shrinking them first keeps uploads quick on a poor
// connection and makes the free storage last. The server still checks and cleans whatever arrives.
const MAX_SIDE = 2000;
const QUALITY = 0.85;
const WORTH_SHRINKING_BYTES = 500 * 1024;
const SHRINKABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

/** A smaller copy of a photo, or the original if it's already small or can't be read here. */
export async function shrinkPhoto(file: File): Promise<File> {
  if (!SHRINKABLE.has(file.type) || file.size < WORTH_SHRINKING_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const encode = (type: string) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, QUALITY));
    // Safari on iPhone can't make WebP (it hands back a PNG), so it gets a JPEG. Sending the full-size original
    // instead overloaded the small server when several 48-megapixel photos arrived at once.
    let blob = await encode("image/webp");
    if (blob?.type !== "image/webp") blob = await encode("image/jpeg");
    if (!blob || (blob.type !== "image/webp" && blob.type !== "image/jpeg") || blob.size >= file.size) return file;
    const ext = blob.type === "image/webp" ? ".webp" : ".jpg";
    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ext, { type: blob.type });
  } catch {
    return file;
  }
}
