#!/usr/bin/env node
/**
 * W09 门禁：录音与图片出站要**真的被问一次**，且类型要对得上。
 *
 * 官方审查的实测有两处：
 * 1. 「录音/图片不经审批就出站」—— ASR 与 vision 调裁决器时传的是
 *    `irreversible: false`，而自动档只对「不可逆」才问；于是 auto 档下
 *    这段录音／这张照片直接发了，用户从没被问过「要发给谁」。
 * 2. 「类型只是调用方说的」—— 声明 `payload: 'audio'` 时没人核对实际 mime，
 *    把 .exe 改名成 .wav 也照样按「语音」走同一条路。
 *
 * 验收：语音/图片一律 confirm；声明与 mime 对不上是 block（拿类型当幌子）；
 * 二进制流是 confirm；地址仍按声明判。
 */
const ONDRA = 'plugin-profile/node_modules/@ondra';
let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};
const eq = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(label, same, same ? undefined : `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};

const { evaluateWith } = await import(`./../${ONDRA}/cordis-plugin-ondra-privacy/lib/egress.js`);

const spec = (patch) => ({
  id: 'asr',
  owner: 'ondra-asr',
  title: '语音转写',
  reason: '把录音发给转写服务',
  source: 'manual §9.4',
  hosts: ['api.example.com'],
  payload: 'audio',
  ...patch,
});

/** 走一遍裁决。`mode: 'auto'` 是默认档：只有 block/confirm 才拦。 */
const verdictOf = (request, patch, factsPatch) => evaluateWith({
  spec: spec(patch),
  request: { id: 'asr', host: 'api.example.com', payload: 'audio', ...request },
  strictHosts: true,
  scanSecrets: true,
  enabled: true,
  mode: 'auto',
  consent: undefined,
  now: 1000,
  ...factsPatch,
});

// ── §1 语音：不可逆 → 一定要问 ──────────────────────────────────────────
const audio = verdictOf({ mime: 'audio/wav', irreversible: true });
eq('语音带不可逆标记 → tier 是 confirm', audio.tier, 'confirm');
check('决策是 ask（不是 allow）', audio.decision === 'ask', audio.decision);
eq('码是 consent-missing（这台机器还没同意过）', audio.code, 'consent-missing');
check('提示说清「要发的是语音」', audio.detail.includes('语音'), audio.detail);

// 不带不可逆标记时：仍然因为 payload 是语音而问（payload 先判）。
const audioNoIrreversible = verdictOf({ mime: 'audio/wav' });
eq('语音即使没写不可逆也要问', audioNoIrreversible.tier, 'confirm');

// ── §2 图片：同上 ───────────────────────────────────────────────────────
const image = evaluateWith({
  spec: spec({ id: 'vision', payload: 'image' }),
  request: { id: 'vision', host: 'api.example.com', payload: 'image', mime: 'image/jpeg', irreversible: true },
  strictHosts: true,
  scanSecrets: true,
  enabled: true,
  mode: 'auto',
  consent: undefined,
  now: 1000,
});
eq('图片带不可逆标记 → confirm', image.tier, 'confirm');
check('图片也要 ask', image.decision === 'ask', image.decision);

// ── §3 类型对不上：block（拿类型当幌子） ────────────────────────────────
const disguised = verdictOf({ mime: 'image/png' }, { payload: 'audio' });
eq('声明语音、实际图片 → block', disguised.tier, 'block');
eq('码是 payload-mismatch', disguised.code, 'payload-mismatch');
check('提示点名两边的类型', disguised.detail.includes('audio') || disguised.detail.includes('语音'), disguised.detail);
eq('被拦即 deny', disguised.decision, 'deny');

const exe = verdictOf({ mime: 'application/x-msdownload' }, { payload: 'audio' });
eq('声明语音、实际可执行文件 → block', exe.tier, 'block');

const imageSaysAudio = evaluateWith({
  spec: spec({ id: 'vision', payload: 'image' }),
  request: { id: 'vision', host: 'api.example.com', payload: 'image', mime: 'audio/mpeg', irreversible: true },
  strictHosts: true,
  scanSecrets: true,
  enabled: true,
  mode: 'auto',
  consent: undefined,
  now: 1000,
});
eq('声明图片、实际音频 → block', imageSaysAudio.tier, 'block');

// 大类前缀对得上就放行到 confirm 那一档（子类型不在这里判）。
for (const mime of ['audio/mpeg', 'audio/ogg', 'audio/webm', 'audio/x-wav', 'AUDIO/WAV']) {
  eq(`mime ${mime} 算对得上`, verdictOf({ mime, irreversible: true }).tier, 'confirm');
}

// ── §4 二进制流：confirm（看不出是什么，问一次） ─────────────────────────
const octet = verdictOf({ mime: 'application/octet-stream', irreversible: true });
eq('二进制流 → confirm', octet.tier, 'confirm');
// confirm 转 ask 时 `evaluateWith` 会把码统一成 consent-missing（既有契约），
// 所以「类型存疑」这件事只能从 detail 看出来。
eq('码按同意状态走', octet.code, 'consent-missing');
check('提示说「看不出是什么」', octet.detail.includes('看不出'), octet.detail);
check('提示里仍留着类型存疑的说明', octet.detail.includes('二进制流'), octet.detail);

// ── §5 地址仍按声明判 ───────────────────────────────────────────────────
const wrongHost = verdictOf({ host: 'evil.example.net', mime: 'audio/wav', irreversible: true });
eq('没声明的主机 → block（strictHosts 开）', wrongHost.tier, 'block');
eq('码是 host-not-declared', wrongHost.code, 'host-not-declared');

const wrongHostLoose = evaluateWith({
  spec: spec({}),
  request: { id: 'asr', host: 'evil.example.net', payload: 'audio', mime: 'audio/wav', irreversible: true },
  strictHosts: false,
  scanSecrets: true,
  enabled: true,
  mode: 'auto',
  consent: undefined,
  now: 1000,
});
eq('strictHosts 关着 → 退成 confirm', wrongHostLoose.tier, 'confirm');

// ── §6 调用方真的传了这些字段 ───────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const { Asr, DEFAULT_CONFIG } = await import(`./../${ONDRA}/cordis-plugin-ondra-asr/lib/index.js`);
const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const dir = mkdtempSync(join(tmpdir(), 'ondra-asr-consent-'));
try {
  const wav = Buffer.alloc(256, 42);
  wav.write('RIFF'); wav.write('WAVE', 8);
  const path = join(dir, 'sample.wav');
  writeFileSync(path, wav);
  const settings = { ...DEFAULT_CONFIG, enable: true, provider: 'cloud',
    credentialRef: 'ASR_TEST', cloudBaseUrl: 'https://example.test:8443/v1', cloudModel: 'test' };
  let approved;
  const uploads = [];
  const privacy = { evaluate(request) {
    eq('云端看到实际录音类型', request.mime, 'audio/wav');
    return evaluateWith({ spec: spec({ hosts: ['example.test:8443'] }), request,
      strictHosts: true, enabled: true, mode: 'auto', scanSecrets: true,
      consent: approved, now: 1000 });
  } };
  const asr = new Asr({ settings: () => settings, now: () => 1000, pathLayout: () => undefined,
    log: { warn(){}, debug(){}, info(){} }, privacy: () => privacy, credential: async () => 'synthetic',
    fetch: () => async (_url, options) => {
      uploads.push(Buffer.from(await options.body.get('file').arrayBuffer()));
      return new Response(JSON.stringify({ text: 'ok' }));
    } });
  const section = { path, offset: 0, length: 64 };
  eq('未同意不上传', (await asr.transcribe(section)).reason, 'egress-consent');
  eq('询问前未发送字节', uploads.length, 0);
  approved = { key: 'asr@example.test:8443', id: 'asr', host: 'example.test:8443', at: 500, expiresAt: 0 };
  eq('授权后转写成功', (await asr.transcribe(section)).ok, true);
  eq('仅发送一次', uploads.length, 1);
  eq('仅上传所选区间', uploads[0]?.equals(wav.subarray(0, 64)), true);
  eq('另一个端口需要单独授权', verdictOf({ host:'example.test:9443', mime:'audio/wav', irreversible:true }).decision, 'deny');
} finally { rmSync(dir, { recursive: true, force: true }); }

const visionSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-vision/lib/service.js'), 'utf8');
check('Vision 标了不可逆', /irreversible: true/.test(visionSrc), '还是 false');
check('Vision 带了真实 mime', /mime: media\?\.mime/.test(visionSrc), '没带');
check('Vision 不再写 irreversible: false', !/irreversible: false/.test(visionSrc), '还留着 false');
check('Vision 的 gate 收到媒体信息', /gate\(endpoint, image\)/.test(visionSrc), '没传');

if (fails.length > 0) {
  console.error(`FAIL W09 录音/图片审批（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W09 录音/图片审批门禁通过（${ok} 项断言：不可逆必问、类型不符即拦、二进制流问一次、地址仍判、调用方真传字段）`);
