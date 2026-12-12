// 20: what a user can attach. An image block in a message, and a file put into the
// session's S3 folder while the session runs, read by the agent from /mnt/outputs.
import { deflateSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, saveFixture, saveRaw, cleanup, log, describeError, env, root } from './lib.mjs';

const require = createRequire(join(root, 'web', 'package.json'));
const { S3Client, PutObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

const client = createClient();
const made = { sessions: [], agents: [] };
const out = {};
const e = env();

// A PNG of one colour, written by hand: no image library in this repository.
function png(width, height, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buffer) => {
    let c = 0xffffffff;
    for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => [r, g, b]).flat())]);
  const pixels = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]);
}

try {
  const agent = await createTempAgent(client);
  made.agents.push(agent.id);

  // A. an image block
  {
    const session = await createSession(client, agent.id);
    made.sessions.push(session.id);
    const image = png(64, 64, [220, 30, 30]).toString('base64');
    try {
      const turn = await runTurn(client, session.id, [{
        type: 'user.message',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
          { type: 'text', text: '이 이미지의 색을 한 단어로 답하세요.' },
        ],
      }]);
      const echo = turn.frames.find((frame) => frame.type === 'user.message');
      out.image = {
        ok: true,
        stop: turn.idle?.stop_reason?.type ?? null,
        answer: textOf(turn.frames).slice(0, 80),
        echoBlocks: echo?.content?.map((block) => ({ type: block.type, keys: Object.keys(block), sourceKeys: block.source ? Object.keys(block.source) : undefined, dataLength: block.source?.data?.length })) ?? null,
        errors: turn.frames.filter((frame) => frame.type === 'session.error').map((frame) => frame.error),
      };
      // the fixture keeps the shape of the image block, not its bytes
      saveFixture('image-input', turn.frames.map((frame) => (frame.type === 'user.message'
        ? { ...frame, content: frame.content.map((block) => (block.type === 'image' && block.source?.data ? { ...block, source: { ...block.source, data: 'iVBORw0KGgo=' } } : block)) }
        : frame)));
    } catch (error) {
      out.image = { ok: false, ...describeError(error) };
    }
    log('image', JSON.stringify(out.image));
  }

  // B. a file put into the session's folder after the mount exists
  {
    const session = await createSession(client, agent.id, {
      resources: [{ type: 's3_mount', s3_uri: `s3://${e.bucket}/outputs/{session_id}/`, region: e.region, mount_path: '/mnt/outputs', mount_as: 'read_write', is_output: true }],
    });
    made.sessions.push(session.id);
    const s3 = new S3Client({ region: e.region });
    const key = `outputs/${session.id}/uploads/hello.csv`;
    try {
      const first = await runTurn(client, session.id, [userMessage('bash로 `ls -la /mnt/outputs`를 실행해 주세요.')]);
      out.mountBefore = { stop: first.idle?.stop_reason?.type ?? null, answer: textOf(first.frames).slice(0, 200) };
      await s3.send(new PutObjectCommand({ Bucket: e.bucket, Key: key, Body: '구,인구\n성동구,280000\n', ContentType: 'text/csv; charset=utf-8' }));
      const started = Date.now();
      const second = await runTurn(client, session.id, [userMessage('read 도구로 /mnt/outputs/uploads/hello.csv 를 읽고 내용을 그대로 보여 주세요.')]);
      const read = second.frames.find((frame) => frame.type === 'user.tool_result' || frame.type === 'agent.tool_result');
      out.upload = { stop: second.idle?.stop_reason?.type ?? null, readText: (read?.content ?? []).map((block) => block.text ?? '').join('').slice(0, 120), isError: read?.is_error ?? null, ms: Date.now() - started };
    } catch (error) {
      out.upload = { ok: false, ...describeError(error) };
    } finally {
      await s3.send(new DeleteObjectCommand({ Bucket: e.bucket, Key: key })).catch(() => {});
    }
    log('upload', JSON.stringify(out.upload));
  }
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error));
} finally {
  saveRaw('20-attachments-result', out);
  await cleanup(client, made);
}
log(JSON.stringify(out, null, 1).slice(0, 4000));
