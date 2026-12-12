// Files of a session: what the agent saved under /mnt/outputs, read from S3, and what the
// user uploaded for the agent, written to the uploads/ folder of the same mount.
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';

const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const CONTROL = /[\0-\x1f\x7f]/;
const MAX_PATH = 500;
const MAX_LIST = 1000;
const MAX_UPLOAD_NAME = 200;
const UPLOAD_FOLDER = 'uploads';

// The S3 key of a file of the session, or null when the path could name anything else.
// `relPath` is the path as the URL carried it and is decoded here, once: a second layer of
// encoding stays in the name.
export function safeKey(sessionId, relPath) {
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || typeof relPath !== 'string') return null;
  let path;
  try {
    path = decodeURIComponent(relPath);
  } catch {
    return null;
  }
  if (path === '' || path.length > MAX_PATH || path.startsWith('/') || path.includes('\\') || CONTROL.test(path)) return null;
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return null;
  }
  return `outputs/${sessionId}/${path}`;
}

// The S3 key of an uploaded file, or null. `name` is one file name, already decoded: no
// folder, no control character, no leading dot and no space at either end.
export function uploadKey(sessionId, name) {
  const clean = uploadName(name);
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId) || clean === null) return null;
  return `outputs/${sessionId}/${UPLOAD_FOLDER}/${clean}`;
}

// The name in the composed form (NFC): macOS hands over decomposed Hangul, and the agent
// types the composed one.
function uploadName(name) {
  if (typeof name !== 'string') return null;
  const clean = name.normalize('NFC');
  if (clean === '' || clean.length > MAX_UPLOAD_NAME || clean !== clean.trim() || clean.startsWith('.')) return null;
  if (clean.includes('/') || clean.includes('\\') || CONTROL.test(clean)) return null;
  return clean;
}

// Only raster images open in the page. HTML and SVG can run script in the app's origin, so
// they are downloads like everything else, with a type no browser renders.
const INLINE = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const DOWNLOAD = {
  csv: 'text/csv; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  json: 'application/json',
  pdf: 'application/pdf',
};

// Content-Disposition with an ASCII fallback name and the real name (RFC 6266, RFC 5987).
function disposition(kind, name) {
  const fallback = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

// A file as the server answers it: the type and the disposition come from the name alone.
export function openedFile(name, body, size) {
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  const inline = Object.hasOwn(INLINE, extension);
  return {
    body,
    size,
    contentType: inline ? INLINE[extension] : Object.hasOwn(DOWNLOAD, extension) ? DOWNLOAD[extension] : 'application/octet-stream',
    disposition: disposition(inline ? 'inline' : 'attachment', name),
  };
}

const isMissing = (error) => error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404;

export function createFiles({ s3, bucket }) {
  return {
    // Files of the session, by name; at most MAX_LIST.
    async list(sessionId) {
      const prefix = safeKey(sessionId, 'x')?.slice(0, -1);
      if (!prefix) throw new Error('invalid session id');
      const found = [];
      let token;
      do {
        const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
        for (const item of page.Contents ?? []) {
          const name = item.Key.slice(prefix.length);
          if (name === '' || name.endsWith('/')) continue; // folder markers
          found.push({ name, size: item.Size ?? 0, modified: item.LastModified ? new Date(item.LastModified).toISOString() : null });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token && found.length < MAX_LIST);
      return found.slice(0, MAX_LIST);
    },

    // One file as a stream, or null when the path is unsafe or the file does not exist.
    async open(sessionId, relPath) {
      const key = safeKey(sessionId, relPath);
      if (!key) return null;
      let object;
      try {
        object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
      return openedFile(key.slice(key.lastIndexOf('/') + 1), object.Body, object.ContentLength);
    },

    // Saves an uploaded file where the agent finds it (/mnt/outputs/uploads/<name>). Null
    // when the name is unsafe. The stored type is never the one the browser named.
    async put(sessionId, name, bytes) {
      const key = uploadKey(sessionId, name);
      if (!key) return null;
      const clean = uploadName(name);
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'application/octet-stream' }));
      return { name: `${UPLOAD_FOLDER}/${clean}`, path: `/mnt/outputs/${UPLOAD_FOLDER}/${clean}`, size: bytes.length };
    },
  };
}
