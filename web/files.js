// Output files of a session: what the agent saved under /mnt/outputs, read from S3.
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const SESSION_ID = /^[A-Za-z0-9_-]{1,200}$/;
const CONTROL = /[\0-\x1f\x7f]/;
const MAX_PATH = 500;
const MAX_LIST = 1000;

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
      const name = key.slice(key.lastIndexOf('/') + 1);
      const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
      const inline = Object.hasOwn(INLINE, extension);
      return {
        body: object.Body,
        size: object.ContentLength,
        contentType: inline ? INLINE[extension] : Object.hasOwn(DOWNLOAD, extension) ? DOWNLOAD[extension] : 'application/octet-stream',
        disposition: disposition(inline ? 'inline' : 'attachment', name),
      };
    },
  };
}
