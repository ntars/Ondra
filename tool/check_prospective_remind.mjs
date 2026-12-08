#!/usr/bin/env node
/**
 * W21 门禁：定时提醒要「说出去了才算提过」。
 *
 * `dueForReminder()` 只是候选：它按时间窗口把到期的承诺捞出来，还没有说给任何人听。
 * 调用方一查到就 `markReminded()`，那么这次提醒一旦没送出去（窗口被别的主动消息占掉、
 * 平台发送失败、用户当时静音），这条承诺就再也不会被提 —— 而 `reminded_at` 上写着
 * 「已提醒」。**漏提醒比不提醒更像背叛**：用户以为自己被记着。
 *
 * 验收：`remindThen()` 先判后发、失败不记账、成功才落 `remindedAt`；
 * 提醒那句话里的时间由同一份 `hoursLeft` 算出，承诺原文逐字带上。
 */
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { rmSync } from 'node:fs';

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

const { JsonlStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-json/lib/port.js`);
const { reminderTextOf, hoursLeftOf } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/urgency.js`);
const { ProspectiveRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/service.js`);
const { DEFAULT_CONFIG, completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/settings.js`);

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);

// ── §1 提醒文案：时间由 hoursLeft 算，原文逐字带上 ──────────────────────
const one = [{
  promise: { id: 'p1', text: '周五把书还给你' },
  hoursLeft: 5,
  urgency: 0.9,
  inGrace: false,
}];
const oneText = reminderTextOf(one);
check('带上承诺原文', oneText.includes('「周五把书还给你」'), oneText);
check('时间说成小时（5 小时）', oneText.includes('5 小时'), oneText);
check('用问句收尾，不是催促', oneText.trim().endsWith('？'), oneText);

const twoDays = reminderTextOf([{ promise: { id: 'p', text: '交房租' }, hoursLeft: 50, urgency: 0.5, inGrace: false }]);
check('超过 48 小时说成天', twoDays.includes('2 天'), twoDays);

const grace = reminderTextOf([{ promise: { id: 'p', text: '回她消息' }, hoursLeft: -3, urgency: 1, inGrace: true }]);
check('宽限期内说「已经到时间了」', grace.includes('已经到时间了'), grace);

const soon = reminderTextOf([{ promise: { id: 'p', text: '倒垃圾' }, hoursLeft: 0.4, urgency: 1, inGrace: false }]);
check('不到一小时单独一档', soon.includes('不到一小时'), soon);

const noDue = reminderTextOf([{ promise: { id: 'p', text: '学吉他' }, hoursLeft: Number.POSITIVE_INFINITY, urgency: 0.1, inGrace: false }]);
check('无期限说「没有定时间」', noDue.includes('没有定时间'), noDue);

const many = reminderTextOf([
  { promise: { id: 'a', text: '还书' }, hoursLeft: 5, urgency: 0.9, inGrace: false },
  { promise: { id: 'b', text: '交房租' }, hoursLeft: 50, urgency: 0.5, inGrace: false },
]);
check('多条时逐条列出', many.includes('还书') && many.includes('交房租'), many);
check('多条时问「先处理哪一件」', many.includes('先处理哪一件'), many);
eq('空清单不给话', reminderTextOf([]), '');

// ── §2 remindThen：先判后发，失败不记账 ────────────────────────────────
const settings = completeConfig({ ...DEFAULT_CONFIG });

/** 造一个真实的存储端口（JSONL 后端）：不手写 mock，测的是端口契约本身。 */
let dirSeq = 0;
function makeStore() {
  dirSeq += 1;
  const dir = join(tmpdir(), `ondra-w21-${process.pid}-${dirSeq}`);
  const store = new JsonlStore(dir, dir, 5000, 0, false);
  store.dirs = store.dirs ?? [];
  store.__dir = dir;
  return store;
}

const log = { info() {}, warn() {}, debug() {}, error() {} };
const makeMemory = (store) => {
  const memory = new ProspectiveRepository(store, undefined, settings, log, () => NOW, () => undefined);
  memory.ready();
  return memory;
};

/** 放一条已到提醒窗口的承诺进库（按真实表结构写，非空列一个不缺）。 */
function seedDue(store, id, text, dueInHours = 5) {
  store.insert('memory_promise', {
    id,
    fact_id: `f-${id}`,
    text,
    due_at: NOW + dueInHours * HOUR,
    remind_at: NOW - 1000,
    grace_until: NOW + 100 * HOUR,
    state: 'open',
    created_at: NOW - 10 * HOUR,
    settled_at: 0,
    reminded_at: 0,
    time_word: '周五',
  });
}

const storeA = makeStore();
const memA = makeMemory(storeA); // 先建表（端口契约：没接入的表不能写）
seedDue(storeA, 'p1', '周五把书还给你');
eq('候选里有一条', memA.dueForReminder(NOW).length, 1);
eq('候选阶段还没记「已提醒」', storeA.get('memory_promise', { id: 'p1' })?.reminded_at, 0);

const failed = await memA.remindThen(NOW, () => false);
eq('发送回 false → failed', failed.action, 'failed');
eq('失败不记已提醒', storeA.get('memory_promise', { id: 'p1' })?.reminded_at, 0);
eq('失败时 count 是 0', failed.count, 0);
check('失败原因记进 issues', memA.stats().issues.some((item) => item.code === 'remind-send-failed'), JSON.stringify(memA.stats().issues));

const threw = await memA.remindThen(NOW, () => {
  throw new Error('平台 502');
});
eq('发送抛错 → failed', threw.action, 'failed');
eq('抛错也不记已提醒', storeA.get('memory_promise', { id: 'p1' })?.reminded_at, 0);

const done = await memA.remindThen(NOW, (text, items) => {
  check('发送方收到那句话', typeof text === 'string' && text.includes('周五把书还给你'), text);
  check('发送方收到清单', Array.isArray(items) && items.length === 1, '清单不对');
  return true;
});
eq('发送成功 → reminded', done.action, 'reminded');
eq('记了 1 条', done.count, 1);
eq('成功后才写 remindedAt', storeA.get('memory_promise', { id: 'p1' })?.reminded_at, NOW);
eq('返回的 id 清单对得上', done.ids, ['p1']);

// 再提一次：`remindedAt` 已被写过，但 `dueForReminder` 的判据是时间窗口 +
// `reminded_at` 无关，所以仍然会捞出来 —— 这是刻意的：同一条承诺在宽限期内
// 可以再被提一次，去重靠调用方 / 上层节流，不靠这里假装删掉。
const again = memA.dueForReminder(NOW);
eq('提醒过的仍在候选里（去重不在这层）', again.length, 1);

// ── §3 没有候选时不发 ───────────────────────────────────────────────────
const emptyStore = makeStore();
const memEmpty = makeMemory(emptyStore);
let emptyCalled = 0;
const none = await memEmpty.remindThen(NOW, () => {
  emptyCalled += 1;
  return true;
});
eq('没有候选 → action none', none.action, 'none');
eq('没有候选不调发送方', emptyCalled, 0);
eq('没有候选时 text 是空串', none.text, '');

// ── §4 多条一次说完 ─────────────────────────────────────────────────────
const storeC = makeStore();
const memC = makeMemory(storeC);
seedDue(storeC, 'c1', '还书', 5);
seedDue(storeC, 'c2', '交房租', 50);
const batch = await memC.remindThen(NOW, (text) => {
  check('两条拼成一句话', text.includes('还书') && text.includes('交房租'), text);
  return true;
});
eq('一次提两条', batch.count, 2);
check('两条都写了 remindedAt', storeC.get('memory_promise', { id: 'c1' })?.reminded_at === NOW && storeC.get('memory_promise', { id: 'c2' })?.reminded_at === NOW, '有漏写的');

// ── §5 时间口径与 hoursLeftOf 同源 ──────────────────────────────────────
eq('hoursLeftOf 与文案同源（5 小时）', Math.round(hoursLeftOf(NOW + 5 * HOUR, NOW)), 5);
check('文案里的数字就是 hoursLeftOf 算出来的',
  reminderTextOf([{ promise: { id: 'p', text: 'x' }, hoursLeft: hoursLeftOf(NOW + 7 * HOUR, NOW), inGrace: false }]).includes('7 小时'),
  '对不上');

// ── §6 默认启用（定时提醒工具不需要用户先去开） ─────────────────────────
eq('前瞻记忆默认启用', DEFAULT_CONFIG.enable, true);
eq('提前提醒默认 24 小时', DEFAULT_CONFIG.remindAheadHours, 24);
eq('宽限默认 24 小时', DEFAULT_CONFIG.graceHours, 24);

if (fails.length > 0) {
  console.error(`FAIL W21 定时提醒（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W21 定时提醒门禁通过（${ok} 项断言：说出去才记提过、失败不记、时间口径同源、多条一句话、默认启用）`);
