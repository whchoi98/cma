// The skills the agent mounts, read from the bucket's skills/ folder for the screen.
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const HEAD_BYTES = 8192; // the front matter is at the top of SKILL.md

function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\(["\\])/g, '$1');
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}

// `name` and `description` of a SKILL.md front matter, or null when the text has none or
// names no skill. Reads one-line values and block scalars (`>`, `|`); the body is ignored.
export function parseFrontMatter(text) {
  if (typeof text !== 'string') return null;
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines[0].trimEnd() !== '---') return null;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  if (end < 0) return null;

  const fields = {};
  for (let i = 1; i < end; i += 1) {
    const field = /^([A-Za-z][\w-]*):(?:\s+(.*))?$/.exec(lines[i]);
    if (!field) continue;
    const value = (field[2] ?? '').trim();
    if (/^[>|][+-]?$/.test(value)) {
      const parts = [];
      while (i + 1 < end && (lines[i + 1].trim() === '' || /^\s/.test(lines[i + 1]))) {
        i += 1;
        if (lines[i].trim()) parts.push(lines[i].trim());
      }
      fields[field[1]] = parts.join(' ');
    } else {
      fields[field[1]] = unquote(value);
    }
  }
  if (!fields.name) return null;
  return { name: fields.name, description: fields.description ?? '' };
}

// A folder without a readable SKILL.md is not a skill.
const isAbsent = (error) => error?.name === 'NoSuchKey' || error?.name === 'InvalidRange' || [404, 416].includes(error?.$metadata?.httpStatusCode);

export function createSkills({ s3, bucket, ttlMs = 60_000, now = Date.now }) {
  let cached = null; // { at, list }
  let loading = null;

  async function load() {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: 'skills/', Delimiter: '/', MaxKeys: 200 }));
    const folders = (page.CommonPrefixes ?? []).map((entry) => entry.Prefix).filter(Boolean);
    const found = await Promise.all(folders.map(async (folder) => {
      try {
        const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: `${folder}SKILL.md`, Range: `bytes=0-${HEAD_BYTES - 1}` }));
        return parseFrontMatter(await object.Body.transformToString());
      } catch (error) {
        if (isAbsent(error)) return null;
        throw error;
      }
    }));
    return found.filter(Boolean).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  return {
    // [{ name, description }] by name, cached for ttlMs. Callers during a load share it; when
    // a refresh fails the last list is served.
    async list() {
      if (cached && now() - cached.at < ttlMs) return cached.list;
      loading ??= load()
        .then((list) => {
          cached = { at: now(), list };
          return list;
        })
        .finally(() => {
          loading = null;
        });
      try {
        return await loading;
      } catch (error) {
        if (cached) return cached.list;
        throw error;
      }
    },
  };
}
