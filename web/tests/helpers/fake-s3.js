// A strict in-memory S3 for tests: ListObjectsV2 (prefix, delimiter, pages), GetObject and
// PutObject.
import { Readable } from 'node:stream';

export function fakeS3(objects = {}, { bucket = 'bucket-x', pageSize = 1000, modified = new Date('2026-12-10T01:02:03Z') } = {}) {
  const calls = [];
  const s3 = {
    calls,
    objects,
    fail: null, // set to an error to make every call fail
    async send(command) {
      const name = command.constructor.name;
      const input = command.input;
      calls.push([name, input]);
      if (s3.fail) throw s3.fail;
      if (input.Bucket !== bucket) throw new Error(`unexpected bucket ${input.Bucket}`);
      if (name === 'ListObjectsV2Command') {
        if (typeof input.Prefix !== 'string' || !input.Prefix.endsWith('/')) throw new Error(`unexpected prefix ${input.Prefix}`);
        const keys = Object.keys(s3.objects).filter((key) => key.startsWith(input.Prefix)).sort();
        const contents = [];
        const folders = new Set();
        for (const key of keys) {
          const rest = key.slice(input.Prefix.length);
          const cutAt = input.Delimiter ? rest.indexOf(input.Delimiter) : -1;
          if (cutAt >= 0) folders.add(input.Prefix + rest.slice(0, cutAt + 1));
          else contents.push({ Key: key, Size: Buffer.byteLength(s3.objects[key]), LastModified: modified });
        }
        const entries = [...contents.map((item) => ({ item })), ...[...folders].map((folder) => ({ folder }))];
        const from = input.ContinuationToken ? Number(input.ContinuationToken) : 0;
        const page = entries.slice(from, from + pageSize);
        const next = from + pageSize < entries.length ? String(from + pageSize) : undefined;
        return {
          Contents: page.filter((entry) => entry.item).map((entry) => entry.item),
          CommonPrefixes: page.filter((entry) => entry.folder).map((entry) => ({ Prefix: entry.folder })),
          IsTruncated: next !== undefined,
          NextContinuationToken: next,
        };
      }
      if (name === 'GetObjectCommand') {
        if (!Object.hasOwn(s3.objects, input.Key)) {
          throw Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
        }
        let data = Buffer.from(s3.objects[input.Key]);
        if (input.Range) {
          const range = /^bytes=0-(\d+)$/.exec(input.Range);
          if (!range) throw new Error(`unexpected range ${input.Range}`);
          data = data.subarray(0, Number(range[1]) + 1);
        }
        const body = Object.assign(Readable.from([data]), { transformToString: async () => data.toString('utf8') });
        return { Body: body, ContentLength: data.length, ContentType: 'binary/octet-stream', LastModified: modified };
      }
      if (name === 'PutObjectCommand') {
        if (typeof input.Key !== 'string' || !Buffer.isBuffer(input.Body)) throw new Error('unexpected put input');
        s3.objects[input.Key] = input.Body;
        return {};
      }
      throw new Error(`unexpected command ${name}`);
    },
  };
  return s3;
}

export const s3Error = (name, status) => Object.assign(new Error(name), { name, $metadata: { httpStatusCode: status } });
