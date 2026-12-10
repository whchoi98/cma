// 05: skills from S3 and the per-session output folder.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { createClient, createTempAgent, createSession, runTurn, userMessage, textOf, summarize, saveFixture, saveRaw, cleanup, log, env, root, describeError } from './lib.mjs';

const require = createRequire(join(root, 'web', 'package.json'));
const { S3Client, ListObjectsV2Command, GetObjectCommand } = require('@aws-sdk/client-s3');

const e = env();
const client = createClient();
const s3 = new S3Client({ region: e.region });
const made = { sessions: [], agents: [] };
const out = {};
let ok = false;

function toolLines(frames) {
  const lines = [];
  for (const frame of frames) {
    if (frame.type === 'agent.tool_use') lines.push(`tool_use ${frame.name} ${JSON.stringify(frame.input).slice(0, 300)}`);
    if (frame.type === 'agent.tool_result') {
      const text = (frame.content ?? []).map((block) => block.text ?? `[${block.type}]`).join(' ');
      lines.push(`tool_result error=${frame.is_error} ${text.slice(0, 500).replace(/\n/g, ' | ')}`);
    }
    if (frame.type === 'session.error') lines.push(`session.error ${JSON.stringify(frame.error).slice(0, 600)}`);
  }
  return lines;
}

try {
  const agent = await createTempAgent(client, {
    skills: [{ type: 's3_mount', mount_path: '/mnt/skills', region: e.region, s3_uri: `s3://${e.bucket}/skills/` }],
  });
  made.agents.push(agent.id);
  log('agent skills', JSON.stringify(agent.skills).replaceAll(e.bucket, '<bucket>'));

  const session = await createSession(client, agent.id, {
    resources: [{
      type: 's3_mount',
      mount_as: 'read_write',
      mount_path: '/mnt/outputs',
      region: e.region,
      s3_uri: `s3://${e.bucket}/outputs/{session_id}/`,
      is_output: true,
      description: 'Finished files for the user.',
    }],
  });
  made.sessions.push(session.id);
  log('session resources', JSON.stringify(session.resources).replaceAll(e.bucket, '<bucket>').replaceAll(session.id, '<session>'));

  const started = Date.now();
  const first = await runTurn(client, session.id, [userMessage(
    "seoul-chart 스킬을 써서 다음 데이터를 막대 차트로 만들어 주세요. 강남구 54, 송파구 66, 마포구 37, 종로구 14, 관악구 49 (단위: 만 명). 제목은 '자치구 인구'입니다. 결과 PNG를 산출물 폴더에 저장해 주세요.",
  )], { timeoutMs: 600000 });
  const firstTool = first.frames.find((frame) => frame.type === 'agent.tool_result');
  out.chart = {
    stop: first.idle?.stop_reason?.type ?? null,
    firstFrameMs: first.firstFrameMs,
    turnMs: Date.now() - started,
    firstToolResultAt: firstTool?.processed_at,
    counts: summarize(first.frames),
  };
  log('chart turn', JSON.stringify(out.chart));
  for (const line of toolLines(first.frames)) log('  ', line.replaceAll(e.bucket, '<bucket>'));
  log('answer', textOf(first.frames).slice(0, 400));

  const second = await runTurn(client, session.id, [userMessage(
    "bash로 다음 명령을 한 번에 실행하고 출력을 그대로 보여 주세요: env | grep -E '^(MPL|MATPLOTLIBRC|HOME|LANG|PATH)=' ; id ; fc-match NanumSquareOTF ; ls -la /mnt/skills /mnt/outputs ; echo x >> /mnt/outputs/append.txt ; echo append=$?",
  )], { timeoutMs: 300000 });
  out.env = { stop: second.idle?.stop_reason?.type ?? null, counts: summarize(second.frames) };
  for (const line of toolLines(second.frames)) log('  ', line.replaceAll(e.bucket, '<bucket>'));
  saveFixture('skills-outputs', [...first.frames, ...second.frames]);

  // what reached S3
  const listed = await s3.send(new ListObjectsV2Command({ Bucket: e.bucket, Prefix: `outputs/${session.id}/` }));
  out.objects = (listed.Contents ?? []).map((object) => ({ key: object.Key.replace(session.id, '<session>'), size: object.Size }));
  log('s3 objects', JSON.stringify(out.objects));
  const png = (listed.Contents ?? []).find((object) => object.Key.endsWith('.png'));
  if (png && process.env.SPIKE_DOWNLOAD_DIR) {
    const body = await (await s3.send(new GetObjectCommand({ Bucket: e.bucket, Key: png.Key }))).Body.transformToByteArray();
    writeFileSync(join(process.env.SPIKE_DOWNLOAD_DIR, 'chart.png'), body);
    log('downloaded the chart for a look');
  }
  ok = Boolean(png) && out.chart.stop === 'end_turn';
} catch (error) {
  out.error = describeError(error);
  log('ERROR', JSON.stringify(out.error).replaceAll(e.bucket, '<bucket>'));
} finally {
  saveRaw('05-skills-result', out);
  await cleanup(client, made);
}
log(ok ? 'PASS: the chart PNG is in the session output folder' : 'FAIL: see above');
process.exit(ok ? 0 : 1);
