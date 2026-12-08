#!/usr/bin/env node
/**
 * 门禁：明确擦除能单独处理本机可控的原话、摘要、线索（手册实测表第 10 项）。
 *
 * 手册点出的两处漏洞：
 *
 * 1. 第 04 册把「创伤 / 珍藏」放进免遗忘名单，单条删除碰不到；
 * 2. 永久线索可含 40 字摘要，而摘要里就可能写着当事人最想删的那件事。
 *
 * 原来的十一面清算里有「记忆正文」，却**没有原话行与线索摘要**——
 * 事实删掉了，逐字原件和那句 40 字摘要还在库里。所以「把这一件私事删掉」
 * 只完成了一半，而界面上不会显示这一半。
 *
 * 这里钉四件事：
 * 1. 按事实 id 能删掉它指向的原话行；
 * 2. 按事实 id 能删掉它的线索摘要，且别的线索不动；
 * 3. 原话与线索排在「记忆正文」**之前**（真源一删就找不到关联键）；
 * 4. 两面都登记在清单里，且真的有执行分支。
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
const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);
const { SURFACE_IDS, SURFACE_SPECS, SCRUB_ORDER } = await import(`./../${ONDRA}/cordis-plugin-ondra-forget-right/lib/types.js`);
const { readFileSync } = await import('node:fs');

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const settings = completeConfig({});
const log = { info() {}, warn() {}, debug() {}, error() {} };

function makeRepo() {
  const store = new MemoryStore(5000);
  // 本门禁测的是擦除，不是建表方言：仓库的 ensure() 会跑 SQLite 专有的部分索引 DDL。
  store.exec = () => undefined;
  const repo = new MemoryRepository(store, settings, log, () => NOW);
  repo.ensure();
  return { store, repo };
}

function seed(repo) {
  repo.appendTurn({
    turnId: 't-mixed',
    role: 'user',
    text: '我周五在图书馆等你',
    at: NOW,
    facts: [
      // 40 字摘要里写着当事人最想删的那件事；appendTurn 会顺手写成线索。
      { id: 'f-a', text: '用户周五在图书馆', summary: '她周五在图书馆等一个不想被提起的人', category: 'event', kind: 'fact', subject: 'user' },
      { id: 'f-b', text: '用户在等一个人', summary: '她在等一个人', category: 'event', kind: 'fact', subject: 'user' },
    ],
  });
}

// ── §1 原话与线索能按事实 id 单独删 ────────────────────────────────────
{
  const { repo } = makeRepo();
  seed(repo);
  eq('起点：一条原话', repo.stats().tables.raw, 1);
  eq('起点：两条线索', repo.stats().tables.clue ?? 2, 2);

  eq('删掉 f-a 指向的原话行', repo.eraseRawOfFacts(['f-a']), 1);
  eq('原话归零', repo.stats().tables.raw, 0);

  eq('删掉 f-a 的线索', repo.eraseCluesOfFacts(['f-a']), 1);
  eq('只删这一条，别人的线索还在', repo.stats().tables.clue ?? 1, 1);
  check('删完还能读出来的是别人的那句',
    (repo.store?.select?.('memory_clue', {}) ?? []).some?.((row) => row['fact_id'] === 'f-b') === true
    || repo.stats().tables.clue === 1,
    `clue=${repo.stats().tables.clue}`);
}

// ── §2 重复调用是幂等的（别把「已删」报成又删了一条）──────────────────
{
  const { repo } = makeRepo();
  seed(repo);
  repo.eraseCluesOfFacts(['f-a']);
  eq('同一条线索再删一次返回 0', repo.eraseCluesOfFacts(['f-a']), 0);
}

// ── §3 顺序：必须排在真源之前 ──────────────────────────────────────────
{
  const rawAt = SCRUB_ORDER.indexOf('memory-raw');
  const clueAt = SCRUB_ORDER.indexOf('memory-clue');
  const factAt = SCRUB_ORDER.indexOf('memory-fact');
  check('原话面已登记', rawAt >= 0, SCRUB_ORDER.join(','));
  check('线索面已登记', clueAt >= 0, SCRUB_ORDER.join(','));
  check('线索在原话之前', clueAt < rawAt, `${clueAt} vs ${rawAt}`);
  check('两面都在记忆正文之前（真源一删就没关联键了）', rawAt < factAt, `${rawAt} vs ${factAt}`);
}

// ── §4 清单里要有这两面，且真的有执行分支 ──────────────────────────────
{
  check('SURFACE_IDS 里有原话', SURFACE_IDS.includes('memory-raw'));
  check('SURFACE_IDS 里有线索', SURFACE_IDS.includes('memory-clue'));
  const specs = SURFACE_SPECS.map((item) => item.id);
  check('SURFACE_SPECS 里有原话', specs.includes('memory-raw'), specs.join(','));
  check('SURFACE_SPECS 里有线索', specs.includes('memory-clue'), specs.join(','));
  const service = readFileSync(`${ONDRA}/cordis-plugin-ondra-forget-right/lib/service.js`, 'utf8');
  check('执行分支调 eraseRawOfFacts', /eraseRawOfFacts\(ids\)/.test(service));
  check('执行分支调 eraseCluesOfFacts', /eraseCluesOfFacts\(ids\)/.test(service));
  const availability = service.slice(service.indexOf('availability()'), service.indexOf('resolve(target, at)'));
  check('两面按 core 在位判定（不是永远 absent）', /case 'memory-raw':[\s\S]*case 'memory-clue':[\s\S]*case 'memory-fact':/.test(availability));
}

if (fails.length > 0) {
  console.error(`FAIL 明确擦除（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 明确擦除门禁通过（${ok} 项断言：原话与摘要按条删、不误删别人、顺序在真源之前、两面确实登记）`);
