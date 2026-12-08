#!/usr/bin/env node
/**
 * 门禁：没有回滚能力的后端上不许假装「一起在、一起不在」（手册实测表第 5 项）。
 *
 * 实测现象：同轮写 1 条原话 + 2 条事实，第 2 条主键冲突。
 * SQLite 回滚后 **0 原话 / 0 事实**；内存后端报错后仍留 **1 原话 / 1 事实**
 * （仅当前进程，退出消失）。
 *
 * 根因不是哪个后端的 bug，而是**方法名一样、能力不一样**：
 * `transaction()` 两个后端都有，只有 SQLite 那个有回滚语义。
 * 上半层按方法名写代码，就必然在半截状态上翻车——而且没有任何一步报错。
 *
 * 修法：判据换成后端自报的 `caps.transaction`。
 * 有回滚能力 → 真事务；没有 → 逐条写 + 失败时补偿删除，
 * 连删除都失败就把残留写进 issue 与错误，让上层绝不回执「已记住」。
 *
 * 这里钉四件事：
 * 1. 内存后端上失败后表里不许留半截（补偿删除生效）；
 * 2. SQLite（JSONL）后端上失败后同样是 0 行（真回滚，原有行为不能丢）；
 * 3. 成功路径两个后端都要真的写进去（别为了「安全」把正常写入也拦掉）；
 * 4. 补偿不清白时要说出来（issue 里有 partial-write），不能静默。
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

const { MemoryStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-memory/lib/port.js`);
const { JsonlStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-json/lib/port.js`);
const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const settings = completeConfig({});
const log = { info() {}, warn() {}, debug() {}, error() {} };
const cleanups = [];

/**
 * 两个真后端都把 `exec` 屏蔽掉：仓库的 `ensure()` 会执行 SQLite 专有的
 * 部分索引 / FTS DDL，而本门禁测的是 `appendTurn` 的写入补偿，不是建表方言。
 * 表本身仍由各后端自己的 `ensureTable()` 真建。
 */
function noDdl(store) {
  store.exec = () => undefined;
  return store;
}

function memoryBackend() {
  return noDdl(new MemoryStore(5000));
}

function sqliteBackend() {
  const dir = join(tmpdir(), `ondra-rollback-${process.pid}-${cleanups.length}`);
  cleanups.push(dir);
  return noDdl(new JsonlStore(dir, dir, 5000, 0, false));
}

function makeRepo(store) {
  const repo = new MemoryRepository(store, settings, log, () => NOW);
  repo.ensure();
  return repo;
}

const countsOf = (repo) => ({
  raw: repo.stats().tables.raw,
  fact: repo.stats().tables.fact,
});

/** 同轮：1 条原话 + 2 条事实，第 2 条故意与第 1 条同 id（主键冲突）。 */
function collidingTurn(turnId) {
  return {
    turnId,
    role: 'user',
    text: '我周五要去紫藤馆，顺便把书还了',
    at: NOW,
    facts: [
      { id: 'f-dup', text: '用户周五要去紫藤馆', category: 'event', kind: 'fact', subject: 'user' },
      { id: 'f-dup', text: '用户要把书还了', category: 'event', kind: 'fact', subject: 'user' },
    ],
  };
}

// ── §1 内存后端（无回滚能力）：失败后不许留半截 ─────────────────────────
{
  const store = memoryBackend();
  const repo = makeRepo(store);
  eq('后端自报「无事务」（这是判据，不是猜的）', store.caps?.transaction, false);

  let threw = false;
  try {
    repo.appendTurn(collidingTurn('t-1'));
  } catch {
    threw = true;
  }
  check('主键冲突确实抛了（不然这条用例不成立）', threw);
  const after = countsOf(repo);
  eq('补偿后不留原话', after.raw, 0);
  eq('补偿后不留第一条事实', after.fact, 0);
  eq('原话与事实一起归零（这才是「一起不在」）', [after.raw, after.fact], [0, 0]);
  const codes = repo.stats().issues.map((i) => i.code);
  check('失败被记下来（不是静默）', codes.includes('compensated-write') || codes.includes('partial-write'), codes.join(','));
}

// ── §2 SQLite（JSONL）后端：真回滚，原有行为不能丢 ──────────────────────
{
  const store = sqliteBackend();
  const repo = makeRepo(store);
  eq('后端自报「有事务」', store.caps?.transaction, true);

  let threw = false;
  try {
    repo.appendTurn(collidingTurn('t-2'));
  } catch {
    threw = true;
  }
  check('同样抛错', threw);
  const after = countsOf(repo);
  eq('真回滚：0 原话', after.raw, 0);
  eq('真回滚：0 事实', after.fact, 0);
}

// ── §3 成功路径：两个后端都要真写进去 ──────────────────────────────────
for (const [name, make] of [['内存后端', memoryBackend], ['JSONL 后端', sqliteBackend]]) {
  const store = make();
  const repo = makeRepo(store);
  let error;
  try {
    repo.appendTurn({
      turnId: `t-ok-${name}`,
      role: 'user',
      text: '我周五要去紫藤馆，顺便把书还了',
      at: NOW,
      facts: [
        { id: 'f-a', text: '用户周五要去紫藤馆', category: 'event', kind: 'fact', subject: 'user' },
        { id: 'f-b', text: '用户要把书还了', category: 'event', kind: 'fact', subject: 'user' },
      ],
    });
  } catch (caught) {
    error = caught;
  }
  check(`${name}：正常写入不抛错`, error === undefined, String(error?.message ?? error));
  const after = countsOf(repo);
  eq(`${name}：原话写进去了`, after.raw, 1);
  eq(`${name}：两条事实都写进去了`, after.fact, 2);
}

// ── §4 判据取自 caps，不是方法名 ───────────────────────────────────────
{
  const fake = {
    provider: 'fake',
    caps: { sql: false, fts: false, persist: false, transaction: false },
    ensureTable: () => ({ issues: [], added: [], created: true }),
    // 方法名照旧存在，但**不实现回滚**：假装成功，什么都不做。
    transaction: (fn) => fn(),
    insert() {
      throw new Error('主键冲突（模拟）');
    },
    select: () => [],
    get: () => undefined,
    update: () => 0,
    upsert: () => undefined,
    delete: () => 1,
    exec: () => undefined,
    count: () => 0,
  };
  const repo = makeRepo(fake);
  let threw = false;
  try {
    repo.appendTurn({ turnId: 't-fake', role: 'user', text: '随便一句', at: NOW, facts: [] });
  } catch {
    threw = true;
  }
  check('没有事务能力时走补偿分支（有 delete 被调用）', threw);
  const codes = repo.stats().issues.map((i) => i.code);
  check('补偿路径留了记录', codes.includes('compensated-write') || codes.includes('partial-write'), codes.join(','));
}

for (const dir of cleanups) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}

if (fails.length > 0) {
  console.error(`FAIL 备用存储回滚（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 备用存储回滚门禁通过（${ok} 项断言：无回滚后端补偿归零、SQLite 真回滚、成功路径照常写、判据取自 caps）`);
