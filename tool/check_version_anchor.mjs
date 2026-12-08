#!/usr/bin/env node
/**
 * 门禁：阅读回执锚定当时的片段与版本（手册实测表第 8 项）。
 *
 * 手册实测：公告从「带一本书」改成「带两本明信片」，没有新增阅读记录，
 * 再查「她当时读过什么」→ 答案已经变成明信片。另一组是定稿「把灯留着」
 * 只对调备选顺序，采用结果就变成另一句。
 *
 * 根因是只记公告编号 / 数组位置，每次取当前正文或当前排序。
 * 修法是记实际交付的片段与版本——版本链已有 `replaced_at`，
 * 这里按时刻取当时那版，不让后来的改动改写昨天的见闻。
 *
 * 用法：node tool/check_version_anchor.mjs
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
const eq = (label, actual, expected) => check(label, actual === expected, `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);

const { MemoryStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-memory/lib/port.js`);
const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const log = { info() {}, warn() {}, debug() {}, error() {} };
const store = new MemoryStore(5000);
store.exec = () => undefined; // 测版本锚定，不测建表方言。
const core = new MemoryRepository(store, completeConfig({}), log, () => NOW);
core.ensure();

core.appendTurn({
  turnId: 't-book',
  role: 'user',
  text: '她带了一本书',
  at: NOW,
  facts: [{ id: 'f-book', text: '她带了一本书', category: 'event', kind: 'fact', subject: 'user' }],
});

// ── §1 当时的回执 ──────────────────────────────────────────────────────
{
  const receipt = core.readingReceiptOf('t-book');
  check('回执存在', receipt !== undefined);
  eq('回执记的是当时的原话', receipt?.parts?.[0]?.text, '她带了一本书');
  eq('回执带版本号（不是只记编号）', receipt?.parts?.[0]?.version, 1);
  eq('回执记下交付时刻', receipt?.at, NOW);
}

// ── §2 公告改了，昨天的见闻不许跟着变 ─────────────────────────────────
{
  core.revise('f-book', '她带了两本明信片', NOW + 30000);

  const currentFact = core.listFacts({ ids: ['f-book'], limit: 1 })[0];
  eq('当前正文确实变了（用例成立）', currentFact?.text, '她带了两本明信片');

  const receipt = core.readingReceiptOf('t-book');
  eq('昨天的阅读回执仍是「一本书」', receipt?.parts?.[0]?.text, '她带了一本书');
  eq('回执版本仍是第 1 版', receipt?.parts?.[0]?.version, 1);
}

// ── §3 按时刻查版本：两个时刻两个答案，但不是同一件事 ─────────────────
{
  eq('订正前的版本', core.factAt('f-book', NOW + 1000)?.text, '她带了一本书');
  eq('订正后的版本', core.factAt('f-book', NOW + 31000)?.text, '她带了两本明信片');
  check('版本号递增', (core.factAt('f-book', NOW + 31000)?.version ?? 0) > (core.factAt('f-book', NOW + 1000)?.version ?? 0));
  check('早于创建时刻查不到（不凭空造一段见闻）', core.factAt('f-book', NOW - 1000) === undefined);
}

if (fails.length > 0) {
  console.error(`FAIL 版本锚定（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 版本锚定门禁通过（${ok} 项断言：回执记片段与版本、公告变更后昨天的见闻不变、按时刻取版本）`);
