import { CHAT_IMAGE_MAX_CHARS, CHAT_IMAGES_MAX } from "@pexveth/api-contracts";

export { CHAT_IMAGES_MAX };

const TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
/** Photos larger than this are scaled down before sending, to keep requests small. */
const DOWNSCALE_ABOVE_BYTES = 1_500_000;
const MAX_SIDE = 1600;

export const isSupportedImage = (file: File) => TYPES.has(file.type);

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the image"));
    reader.readAsDataURL(file);
  });
}

/** Scale a large photo to at most 1600 px on its longest side, as JPEG. Returns null if unsupported. */
async function downscale(file: File): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** An image file as a data: URL the server accepts (PNG, JPEG, WebP or GIF, about 5 MB at most). */
export async function readImage(file: File): Promise<string> {
  if (!isSupportedImage(file)) throw new Error(`${file.name} is not a PNG, JPEG, WebP or GIF image.`);
  let url = file.size > DOWNSCALE_ABOVE_BYTES && file.type !== "image/gif" ? ((await downscale(file)) ?? (await readAsDataUrl(file))) : await readAsDataUrl(file);
  // Some browsers label JPEGs as image/jpg in the data URL; the server expects image/jpeg.
  url = url.replace(/^data:image\/jpg;/, "data:image/jpeg;");
  if (url.length > CHAT_IMAGE_MAX_CHARS) throw new Error(`${file.name} is too large (max about 5 MB).`);
  return url;
}
