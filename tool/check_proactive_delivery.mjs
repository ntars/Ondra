#!/usr/bin/env node
/**
 * W20 门禁：主动开口要「发成功才算一条」。
 *
 * `deliver()` 的语义是「记账即视为已发」——适合同进程同步写入。但主动开口真正要做的
 * 是「过网络发到平台上」，那一步会失败（超时、令牌过期、平台 5xx）。失败之后如果额度
 * 已经扣掉、收件里还躺着一行 `delivered`，用户看到的是「今天已经主动说过话了」，
 * 而实际上他什么都没收到——额度被一次失败悄悄吃掉。
 *
 * 验收：`deliverThen()` 先判后发；发送失败或抛错**不写盘、不扣额度**；发送成功才记一次；
 * 同键重复不重发；判定不放行根本不调发送方。
 */
import { mkdtempSync, rmSync } from 'node:fs';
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

const { ProactiveGate } = await import(`./../${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/service.js`);
const { DEFAULT_CONFIG, completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/settings.js`);
const { dailyUsageOf } = await import(`./../${ONDRA}/cordis-plugin-ondra-proactive-gate/lib/gate.js`).catch(() => ({ dailyUsageOf: undefined }));

const dir = mkdtempSync(join(tmpdir(), 'ondra-w20-'));
const logLines = [];
const log = {
  info: (...args) => logLines.push(['info', args]),
  warn: (...args) => logLines.push(['warn', args]),
  debug: () => {},
  error: () => {},
};

/** 造一个门控实例。时间固定在白天（避开静默窗口）。 */
function makeGate(patch = {}) {
  let at = Date.UTC(2026, 0, 5, 4, 0, 0); // 12:00 @ UTC+8
  const settings = completeConfig({ ...DEFAULT_CONFIG, ...patch });
  const gate = new ProactiveGate({
    settings,
    log,
    clock: () => undefined,
    path: () => ({ stateDir: dir, stateFile: (name) => join(dir, name) }),
    now: () => at,
  });
  return {
    gate,
    settings,
    advance: (ms) => {
      at += ms;
    },
    at: () => at,
  };
}

/** 一次常规的主动开口请求。 */
const request = (peerId = 'peer-a') => ({
  personaId: 'ondra',
  peerId,
  itemId: 'item-1',
  batchId: 'batch-1',
  text: '在做什么',
  // 只有 `reason === 'active'` 才计入「今天主动说了几条」。
  reason: 'active',
  conversationId: `conv-${peerId}`,
});

/** 今日已用掉的额度：以 `stats().budget.used` 为准（这是面板上显示的那个数）。 */
function usedToday(gate) {
  return gate.stats().budget.used;
}

// ── §1 发送失败不记账 ───────────────────────────────────────────────────
const a = makeGate({ dailyQuota: 10 });
const usedBefore = usedToday(a.gate);
const outboxBefore = a.gate.outbox(200).length;

const failed = await a.gate.deliverThen(request(), () => false);
eq('发送方回 false → action 是 failed', failed.action, 'failed');
eq('failed 不算已投递', failed.delivered, false);

const threw = await a.gate.deliverThen(request('peer-b'), () => {
  throw new Error('平台 502');
});
eq('发送方抛错 → action 也是 failed', threw.action, 'failed');
check('失败原因被带回来', typeof threw.detail === 'string' && threw.detail.includes('502'), threw.detail);

eq('两次失败之后额度没动', usedToday(a.gate), usedBefore);
eq('两次失败之后收件箱仍是空的', a.gate.outbox(200).length, outboxBefore);
eq('失败计数记了 2 次', a.gate.stats().sendFailures, 2);

// ── §2 发送成功才记账 ───────────────────────────────────────────────────
const sent = await a.gate.deliverThen(request(), () => true);
eq('发送成功 → delivered', sent.action, 'delivered');
eq('delivered 标记为真', sent.delivered, true);
eq('额度用了 1 条', usedToday(a.gate), usedBefore + 1);
eq('收件箱里有 1 条', a.gate.outbox(200).length, 1);
eq('收件条目的正文是那句话', a.gate.outbox(200)[0].text, '在做什么');
eq('收件条目状态是 delivered', a.gate.outbox(200)[0].status, 'delivered');

// 异步发送方（真网络就是异步的）。先前进 30 分钟：两次主动之间有冷却，不能连发。
a.advance(30 * 60 * 1000);
const asyncSent = await a.gate.deliverThen(request('peer-c'), async () => {
  await Promise.resolve();
  return true;
});
eq('异步发送方也算成功', asyncSent.action, 'delivered');

// ── §3 同键不重发 ───────────────────────────────────────────────────────
let called = 0;
const dup = await a.gate.deliverThen(request(), () => {
  called += 1;
  return true;
});
eq('同一次机会第二次调用 → duplicate', dup.action, 'duplicate');
eq('duplicate 不调用发送方', called, 0);
eq('duplicate 不再扣额度', usedToday(a.gate), usedBefore + 2);

// ── §4 判定不放行时根本不发 ─────────────────────────────────────────────
const off = makeGate({ enable: false, dailyQuota: 10 });
let offCalled = 0;
const blocked = await off.gate.deliverThen(request(), () => {
  offCalled += 1;
  return true;
});
eq('关掉时 action 是 blocked', blocked.action, 'blocked');
eq('blocked 不调用发送方', offCalled, 0);
eq('blocked 不写收件', off.gate.outbox(200).length, 0);

// 静默窗口：判定要拦在发送之前。
const quiet = makeGate({ quietStart: '23:00', quietEnd: '07:00', dailyQuota: 10 });
let quietCalled = 0;
const quietStamp = Date.UTC(2026, 0, 5, 15, 0, 0); // 23:00 @ UTC+8
const quietResult = await quiet.gate.deliverThen(request(), () => {
  quietCalled += 1;
  return true;
}, quietStamp);
eq('静默窗口内不投递', quietResult.delivered, false);
eq('静默窗口内根本没调发送方', quietCalled, 0);

// ── §5 与 deliver() 的关系：两条路都能用，语义分得清 ────────────────────
check('deliverThen 存在且是异步的', typeof a.gate.deliverThen === 'function' && a.gate.deliverThen.constructor.name === 'AsyncFunction', '不是 async');
check('deliver 仍在（同步记账路径不删）', typeof a.gate.deliver === 'function', '被删了');
check('两条路走同一套判定', typeof a.gate.decide === 'function', '没有 decide');
const stats = a.gate.stats();
check('stats 报出 sendFirst 次数', typeof stats.sendFirst === 'number' && stats.sendFirst >= 3, JSON.stringify(stats));
check('stats 报出 sendFailures 次数', stats.sendFailures === 2, JSON.stringify(stats));

// ── §6 默认档：失败不产生「已说」的记录（用户可见的后果） ───────────────
const b = makeGate({ dailyQuota: 10 });
for (let i = 0; i < 3; i += 1) {
  b.advance(30 * 60 * 1000);
  await b.gate.deliverThen(request(`p-${i}`), () => false);
}
eq('三次全失败后收件箱空', b.gate.outbox(200).length, 0);
eq('三次全失败后额度 0', usedToday(b.gate), 0);
b.advance(30 * 60 * 1000);
await b.gate.deliverThen(request('p-ok'), () => true);
eq('随后成功一次才出现 1 条', b.gate.outbox(200).length, 1);
eq('额度也才是 1', usedToday(b.gate), 1);

rmSync(dir, { recursive: true, force: true });

if (fails.length > 0) {
  console.error(`FAIL W20 主动额度（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W20 主动额度门禁通过（${ok} 项断言：先判后发、失败不记账、成功才扣、同键不重发、拦住即不发）`);
