#!/usr/bin/env node
/**
 * W06 门禁：ASR 的「可用」要经得起真探，而不是只看配置。
 *
 * 官方审查的实测是「自检说 ASR 可用，第一次转写就失败」。根因是可用性判据只看
 * 「文件存不存在 / 字段填没填」：
 *
 * - 本地：`existsSync` 为真但**不可执行**（下载后没 chmod、挂在 noexec 分区），
 *   或者架构不匹配（x86 的 whisper 在 arm 上没装 Rosetta 就是 `bad CPU type`）；
 * - 云端：`ready` 刻意不含凭据（凭据是异步解析的），于是「配了 key 没有」根本没答。
 *
 * 验收：不可执行要判不可用；`probe()` 真跑一次二进制；凭据真解析一次；两者都带缓存。
 */
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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

const { LocalWhisper, whichSync } = await import(`./../${ONDRA}/cordis-plugin-ondra-asr/lib/local.js`);
const { CloudAsr } = await import(`./../${ONDRA}/cordis-plugin-ondra-asr/lib/cloud.js`);

const dir = mkdtempSync(join(tmpdir(), 'ondra-asr-probe-'));
const log = { info() {}, warn() {}, debug() {} };

/** 造一个可执行脚本（打印一行），用来代替 whisper 二进制。 */
function fakeBinary(name, body, mode) {
  const path = join(dir, name);
  writeFileSync(path, body);
  chmodSync(path, mode);
  return path;
}

const modelPath = join(dir, 'model.bin');
writeFileSync(modelPath, 'fake model');

// ── §1 不可执行的文件不算可用 ───────────────────────────────────────────
const notExec = fakeBinary('whisper-noexec', '#!/bin/sh\necho ok\n', 0o644);
const localNoExec = new LocalWhisper({ binary: notExec, modelPath, log });
eq('存在但不可执行 → 不可用', localNoExec.ready, false);
eq('原因是不可执行', localNoExec.reason, 'binary-not-executable');
const probeNoExec = localNoExec.probe(1000);
eq('探针也说不可用', probeNoExec.ok, false);
eq('探针原因一致', probeNoExec.reason, 'binary-not-executable');

// ── §2 可执行且真能跑 → 可用 ─────────────────────────────────────────────
const good = fakeBinary('whisper-ok', '#!/bin/sh\necho "whisper-cli: usage: whisper-cli -m model"\n', 0o755);
const localOk = new LocalWhisper({ binary: good, modelPath, log });
eq('可执行 → 可用', localOk.ready, true);
eq('没有降级原因', localOk.reason, undefined);
const probeOk = localOk.probe(1000);
eq('探针通过', probeOk.ok, true);
check('探针带回一行证据', typeof probeOk.detail === 'string' && probeOk.detail.length > 0, probeOk.detail);
eq('首次探针不是缓存', probeOk.cached, false);

// 缓存：同一毫秒内再问一次，不再起子进程。
const probeCached = localOk.probe(2000);
eq('TTL 内命中缓存', probeCached.cached, true);
eq('缓存结论一致', probeCached.ok, true);
// 过期后重探。
const probeAgain = localOk.probe(1000 + 300_001);
eq('TTL 过后重新探', probeAgain.cached, false);

// ── §3 跑不起来的可执行文件 —— 探针要抓住 ready 抓不到的那种 ─────────────
const crashes = fakeBinary('whisper-crash', '#!/bin/sh\nexit 3\n', 0o755);
const localCrash = new LocalWhisper({ binary: crashes, modelPath, log });
eq('ready 认为可用（文件在、权限对）', localCrash.ready, true);
const probeCrash = localCrash.probe(1000);
eq('探针发现它没有任何输出', probeCrash.ok, false);
eq('原因是 probe-silent', probeCrash.reason, 'probe-silent');

const silent = fakeBinary('whisper-silent', '#!/bin/sh\nexit 0\n', 0o755);
const localSilent = new LocalWhisper({ binary: silent, modelPath, log });
eq('退出码 0 但没输出也不算通过', localSilent.probe(1000).reason, 'probe-silent');

const missingModel = new LocalWhisper({ binary: good, modelPath: join(dir, 'nope.bin'), log });
eq('模型不在 → 不可用', missingModel.ready, false);
eq('原因是 no-model', missingModel.reason, 'no-model');
eq('探针先回答模型', missingModel.probe(1000).reason, 'no-model');

const noBinary = new LocalWhisper({ binary: 'whisper-definitely-not-installed-xyz', modelPath, log });
eq('找不到二进制 → no-binary', noBinary.probe(1000).reason, 'no-binary');
eq('whichSync 对空串返回 undefined', whichSync(''), undefined);

// ── §4 云端：凭据真解析一次 ─────────────────────────────────────────────
const makeCloud = (secret) => new CloudAsr({
  model: 'whisper-1',
  base: 'https://example.invalid/v1',
  timeoutMs: 1000,
  fetch: () => (() => {}),
  secret,
  log,
});

const cloudNoKey = makeCloud(async () => undefined);
const probeNoKey = await cloudNoKey.probe(1000);
eq('传输层在但没凭据 → 不可用', probeNoKey.ok, false);
eq('原因是 no-credential', probeNoKey.reason, 'no-credential');

const cloudEmptyKey = makeCloud(async () => '   ');
eq('空白 key 也算没有', (await cloudEmptyKey.probe(1000)).reason, 'no-credential');

const cloudOk = makeCloud(async () => 'sk-test-123456');
const probeHasKey = await cloudOk.probe(1000);
eq('有 key → 可用', probeHasKey.ok, true);
check('只说长度，不回显 key', probeHasKey.detail.includes('长度') && !probeHasKey.detail.includes('sk-test'), probeHasKey.detail);
eq('首次不是缓存', probeHasKey.cached, false);
eq('TTL 内命中缓存', (await cloudOk.probe(1500)).cached, true);

const cloudThrows = makeCloud(async () => {
  throw new Error('凭据库打不开');
});
eq('读凭据抛错如实报', (await cloudThrows.probe(1000)).reason, 'credential-error');

const cloudNoTransport = new CloudAsr({ model: '', base: '', timeoutMs: 1000, fetch: () => undefined, secret: async () => 'k', log });
eq('传输层缺 → 先报 no-transport', (await cloudNoTransport.probe(1000)).reason, 'no-transport');

// ── §5 服务层把两条路一起探 ─────────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const serviceSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-asr/lib/service.js'), 'utf8');
check('服务暴露 probe()', /async probe\(at = this\.deps\.now\(\)\)/.test(serviceSrc), '没有');
check('服务同时探本地与云端',
  serviceSrc.includes('const local = this.local.probe(at);') && serviceSrc.includes('cloud = await this.cloud.probe(at);'),
  '没都探');
check('探针结果带时间戳（调用方可判新鲜度）', /return \{ local, cloud, at \}/.test(serviceSrc), '没有');

rmSync(dir, { recursive: true, force: true });

if (fails.length > 0) {
  console.error(`FAIL W06 ASR 可用性（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W06 ASR 可用性门禁通过（${ok} 项断言：不可执行判不可用、探针真跑、凭据真读、缓存有 TTL、服务层双路）`);
