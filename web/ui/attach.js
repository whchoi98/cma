// What the prompt can attach to a message: images, sent inside the message itself, and
// other files, uploaded to the session's folder where the agent reads them. The rules are
// here as functions without a browser; the two that draw are handed in (browserImages).

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_NAME = 200;
const AS_IS_CHARS = 400_000; // an image up to about 300 KB is sent as the file is

// The longest edge and the JPEG quality to try, in order, until an image fits.
export const TRIES = [[1568, 0.85], [1280, 0.8], [1024, 0.75], [768, 0.7], [512, 0.6]];

export const base64Chars = (bytes) => Math.ceil(bytes / 3) * 4;

export function splitFiles(files) {
  const list = Array.from(files ?? []);
  return { images: list.filter((file) => IMAGE_TYPES.includes(file.type)), others: list.filter((file) => !IMAGE_TYPES.includes(file.type)) };
}

// A size that keeps the shape and whose longer edge is at most `maxEdge`; never larger
// than the picture is.
export function scaled(width, height, maxEdge) {
  const ratio = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * ratio)), height: Math.max(1, Math.round(height * ratio)) };
}

// The name an upload is stored under: composed characters (macOS hands over decomposed
// Hangul), no folder, no control character, no dot in front, at most 200 characters with
// the extension kept.
export function uploadName(name) {
  // trimmed first: a line break at the end of a name is dropped, one inside it becomes "_"
  let clean = String(name ?? '').normalize('NFC').trim().replace(/[/\\\0-\x1f\x7f]/g, '_').replace(/^[.\s]+/, '');
  if (!clean) return 'file';
  const chars = Array.from(clean);
  if (chars.length > MAX_NAME) {
    const dot = clean.lastIndexOf('.');
    const extension = dot > 0 && clean.length - dot <= 12 ? Array.from(clean.slice(dot)) : [];
    clean = [...chars.slice(0, MAX_NAME - extension.length), ...extension].join('');
  }
  return clean.trimEnd() || 'file';
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  const megabytes = bytes / (1024 * 1024);
  return `${megabytes >= 10 || Number.isInteger(megabytes) ? Math.round(megabytes) : megabytes.toFixed(1)} MB`;
}

// `[Image #1] [Image #2]`: what a message of images alone says.
export const imageLabels = (count) => Array.from({ length: count }, (_, index) => `[Image #${index + 1}]`).join(' ');

async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let at = 0; at < bytes.length; at += 0x8000) binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

// An image as `{ mediaType, data, chars }` of at most `maxChars` base64 characters. A small
// file goes as it is; a larger one is drawn smaller, as JPEG, until it fits. `decode(file)`
// gives something with a width and a height, `render(picture, width, height, quality)` a
// JPEG blob. Fails with `unreadable` or `too_large`.
export async function encodeImage(file, maxChars, { decode, render }) {
  if (base64Chars(file.size) <= Math.min(maxChars, AS_IS_CHARS)) {
    const data = await toBase64(file);
    return { mediaType: file.type, data, chars: data.length };
  }
  let picture;
  try {
    picture = await decode(file);
  } catch {
    throw new Error('unreadable');
  }
  for (const [edge, quality] of TRIES) {
    const { width, height } = scaled(picture.width, picture.height, edge);
    const blob = await render(picture, width, height, quality);
    if (blob && base64Chars(blob.size) <= maxChars) {
      const data = await toBase64(blob);
      return { mediaType: 'image/jpeg', data, chars: data.length };
    }
  }
  throw new Error('too_large');
}

// The two drawing functions in a browser. A transparent picture gets a white ground, since
// JPEG has none.
export const browserImages = {
  decode: (file) => createImageBitmap(file),
  render(picture, width, height, quality) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(picture, 0, 0, width, height);
    return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  },
};
