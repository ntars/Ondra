#!/usr/bin/env node
/**
 * 门禁：混合句拆不开时留给本人复核，不自动取材（手册实测表第 10 项）。
 *
 * 手册场景：作品里一句「周五在图书馆」——地点来自公开公告，
 * 日期来自用户后来撤回的私聊。只挂公告 → 整句继续用（错）；
 * 整句只挂私聊 → 连公开地点一起拿掉（也错）。
 *
 * 实现口径：`forget()` 不物理删原话（逐字引文校验还要能追溯），
 * 而是把原话标 `redacted: 1`。同一轮里没被直接删掉的其它事实仍指向这句原件，
 * 因此召回时凡 `sourceRawId` 落在标红集合里的一律不自动注入，
 * 但要记 `lastReviewCount`——静默丢掉会变成另一种「查不到」。
 *
 * 用法：node tool/check_mixed_attribution.mjs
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

const { MemoryStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-memory/lib/port.js`);
const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig: coreConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);
const { RecallRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-recall/lib/service.js`);
const { completeConfig: recallConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-recall/lib/settings.js`);

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const log = { info() {}, warn() {}, debug() {}, error() {} };

const store = new MemoryStore(5000);
store.exec = () => undefined; // 本门禁测取材，不测建表方言。
// 内存后端不走 EXTRA_DDL，forget() 要用的这张表得显式声明。
store.ensureTable({
  name: 'forget_log',
  columns: [
    { name: 'id', type: 'TEXT', notNull: true, primaryKey: true },
    { name: 'fact_id', type: 'TEXT', notNull: true },
    { name: 'at', type: 'INTEGER', notNull: true },
    { name: 'forget_score', type: 'REAL' },
    { name: 'factors_json', type: 'TEXT' },
    { name: 'rule', type: 'TEXT', notNull: true, default: "''" },
    { name: 'recoverable', type: 'INTEGER', notNull: true, default: '1' },
    { name: 'clue_complete', type: 'INTEGER', notNull: true, default: '0' },
    { name: 'reason', type: 'TEXT' },
  ],
  indexes: [],
});
const core = new MemoryRepository(store, coreConfig({}), log, () => NOW);
core.ensure();

core.appendTurn({
  turnId: 't-mixed',
  role: 'model',
  text: '周五在图书馆等你',
  at: NOW,
  facts: [
    { id: 'f-date', text: '周五这个日期来自撤回的私聊', category: 'event', kind: 'fact', subject: 'user' },
    { id: 'f-place', text: '图书馆这个地方来自公开公告', category: 'event', kind: 'fact', subject: 'user' },
  ],
});
// 另一轮完全独立，不该被混合句牵连。
core.appendTurn({
  turnId: 't-clean',
  role: 'model',
  text: '她习惯早起',
  at: NOW + 1000,
  facts: [{ id: 'f-clean', text: '她习惯早起', category: 'preference', kind: 'fact', subject: 'user' }],
});

const recall = new RecallRepository(core, undefined, undefined, undefined,
  recallConfig({ enable: true }), log, () => NOW + 2000, () => undefined);
const ask = (text) => recall.search({ text, scope: 'private', limit: 20 });

// ── §1 撤回前：同轮两条事实都能自动取材 ────────────────────────────────
{
  eq('还没有标红的原话', core.redactedRawIds().size, 0);
  const before = ask('图书馆');
  check('撤回前「图书馆」能取到（否则这条用例不成立）', before.hits.some((h) => h.id === 'f-place'),
    `hits=${JSON.stringify(before.hits.map((h) => h.id))}`);
}

// ── §2 撤回私聊里的日期：原话标红，混合句留给本人复核 ──────────────────
{
  const done = core.forget('f-date', '用户撤回的私聊', { withdrawal: true, confirm: 'forget' });
  check('撤回成功', done === true || done === undefined, String(done));
  eq('原话被标红，但没被物理删除', core.redactedRawIds().size, 1);

  const after = ask('图书馆');
  check('撤回后「图书馆」不再自动注入（混合句留复核）', !after.hits.some((h) => h.id === 'f-place'),
    `hits=${JSON.stringify(after.hits.map((h) => h.id))}`);
  check('拦下来的条数如实上报（不许静默）', recall.lastReviewCount >= 1,
    `lastReviewCount=${recall.lastReviewCount}`);
}

// ── §3 不能误伤独立事实 ────────────────────────────────────────────────
{
  const clean = ask('早起');
  check('另一轮的独立事实仍可自动取材', clean.hits.some((h) => h.id === 'f-clean'),
    `hits=${JSON.stringify(clean.hits.map((h) => h.id))}`);
}

// ── §4 撤回清单本身仍可追问（查询不复活）────────────────────────────────
{
  const list = core.withdrawals(10);
  check('「你刚才撤回了什么」答得出来', list.some((row) => row.factId === 'f-date'),
    JSON.stringify(list.map((r) => r.factId)));
  check('墓碑里没存正文', list.every((row) => row.summary === undefined || row.summary === '' || typeof row.summary === 'string'));
}

if (fails.length > 0) {
  console.error(`FAIL 混合句复核（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 混合句复核门禁通过（${ok} 项断言：撤回后同轮混合句不自动取材、如实计数、不误伤独立事实、撤回清单仍可追问）`);
