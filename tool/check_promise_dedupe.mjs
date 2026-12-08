#!/usr/bin/env node
/**
 * 门禁：同一件事说两遍，只登记一条（手册实测表第 6 项）。
 *
 * 实测现象：同一时刻把「我答应下周整理书单」交给轮后承诺采集跑两次
 * → 登记 **2 条**，到期有 2 个候选；而「我答应今晚整理书单」重跑只 1 条。
 *
 * 根因有两层，第二层才是真的：
 *
 * 1. 主键写成 `p-<factId>`，看着确定，但 `factId` 每次 `addFact` 都是新的，
 *    「重放」并不落在同一条主键上；
 * 2. 采集器只用「当前待办 + 已进提醒时段」的承诺做文字查重 —— 「下周」那条
 *    此刻两个条件都不满足，于是查重**看不见它**，再登记一条。
 *
 * 修法：`remember()` 入口按归一化正文查一次未结算的承诺（窗口 24h；
 * 带来源消息 id 时放宽到 7 天）。这里钉住四件事：
 * 判重要命中、不重复写记忆、不该判的不能被判掉、窗口外要能重新登记。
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
const { ProspectiveRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/settings.js`);

const HOUR = 60 * 60 * 1000;
const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const settings = completeConfig({ enable: true });
const log = { info() {}, warn() {}, debug() {}, error() {} };

let dirSeq = 0;
const cleanups = [];
function makeStore() {
  dirSeq += 1;
  const dir = join(tmpdir(), `ondra-dedupe-${process.pid}-${dirSeq}`);
  cleanups.push(dir);
  return new JsonlStore(dir, dir, 5000, 0, false);
}

/** 假记忆内核：只记 `addFact` 被调用了几次 —— 判重成不成，看这个数最直接。 */
function makeCore() {
  let seq = 0;
  const calls = [];
  return {
    calls,
    addFact(spec) {
      seq += 1;
      calls.push(spec);
      return { id: `f-${seq}` };
    },
  };
}

function makeRepo(store, core, clock = NOW) {
  const repo = new ProspectiveRepository(store, core, settings, log, () => clock, () => undefined);
  repo.ready();
  return repo;
}

// ── §1 同一句重放：只留一条 ─────────────────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  const first = repo.remember('我答应下周整理书单', { at: NOW });
  const second = repo.remember('我答应下周整理书单', { at: NOW });

  eq('重放两次只登记一条', repo.countPromisesByState('open'), 1);
  check('第二条返回的是同一条', second.id === first.id, `${first.id} vs ${second.id}`);
  eq('第二条带 duplicated 标记', second.duplicated, true);
  check('第一条不带标记（正常登记）', first.duplicated === undefined, String(first.duplicated));
  eq('记忆只写了一次', core.calls.length, 1);
  check('问题台账里记了重复（看得见，不是静默吞）',
    repo.issues.some((i) => i.code === 'promise-duplicate'), JSON.stringify(repo.issues.map((i) => i.code)));
}

// ── §2 标点与空白差异仍算同一件事 ───────────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  repo.remember('我答应下周整理书单', { at: NOW });
  repo.remember('我答应下周整理书单。', { at: NOW + 1000 });
  repo.remember('  我答应下周  整理书单  ', { at: NOW + 2000 });
  eq('标点/空白不同仍是同一条', repo.countPromisesByState('open'), 1);
  eq('记忆也只写了一次', core.calls.length, 1);
}

// ── §3 不同的事不能被判掉 ───────────────────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  repo.remember('我答应下周整理书单', { at: NOW });
  repo.remember('我答应周五还书', { at: NOW });
  repo.remember('我答应不再熬夜', { at: NOW });
  eq('三件不同的事各留一条', repo.countPromisesByState('open'), 3);
  eq('记忆写了三次', core.calls.length, 3);
}

// ── §4 窗口外要能重新登记（用户真的又提了一次） ──────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  repo.remember('我答应下周整理书单', { at: NOW });
  repo.remember('我答应下周整理书单', { at: NOW + 25 * HOUR });
  eq('25 小时后再说一遍算新的一条', repo.countPromisesByState('open'), 2);
}

// ── §5 有来源消息 id 时窗口放宽到 7 天 ───────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  repo.remember('我答应下周整理书单', { at: NOW, sourceId: 'm-1' });
  repo.remember('我答应下周整理书单', { at: NOW + 3 * 24 * HOUR, sourceId: 'm-1' });
  eq('同一来源 3 天内仍算同一件事', repo.countPromisesByState('open'), 1);
  repo.remember('我答应下周整理书单', { at: NOW + 8 * 24 * HOUR, sourceId: 'm-1' });
  eq('超过 7 天重新登记', repo.countPromisesByState('open'), 2);
}

// ── §6 已结算的再答应一遍，是新的承诺 ───────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  const first = repo.remember('我答应下周整理书单', { at: NOW });
  repo.settle(first.id, 'kept', NOW + HOUR);
  const again = repo.remember('我答应下周整理书单', { at: NOW + 2 * HOUR });
  check('结算后再说一遍是新的一条', again.id !== first.id, `${first.id} vs ${again.id}`);
  eq('清单里 open 的是一条', repo.countPromisesByState('open'), 1);
  eq('kept 的数量没被改', repo.countPromisesByState('kept'), 1);
}

// ── §7 判重发生在上限检查之前 ───────────────────────────────────────────
{
  const store = makeStore();
  const core = makeCore();
  const tight = completeConfig({ enable: true, maxPromises: 1 });
  const repo = new ProspectiveRepository(store, core, tight, log, () => NOW, () => undefined);
  repo.ready();
  repo.remember('我答应下周整理书单', { at: NOW });
  let threw = false;
  let result;
  try {
    result = repo.remember('我答应下周整理书单', { at: NOW });
  } catch (error) {
    threw = true;
    check('满了再说同一件事不该抛错', false, String(error.message ?? error));
  }
  check('满了也能拿回已有那条', threw === false && result?.duplicated === true);
}


// ── §8 采集侧只报真发生的事 ─────────────────────────────────────────────
{
  const { catchPromises } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-intake/lib/promise.js`);
  const store = makeStore();
  const core = makeCore();
  const repo = makeRepo(store, core);
  const lines = [{ role: 'user', text: '我答应下周整理书单' }];
  const firstRun = catchPromises(repo, lines, log, NOW);
  const secondRun = catchPromises(repo, lines, log, NOW);
  eq('第一次真的登记了一条', firstRun.promises, 1);
  eq('第二次不再说「登记了」（实际没有）', secondRun.promises, 0);
  eq('第二次算进重复', secondRun.duplicates, 1);
  eq('清单里始终一条', repo.countPromisesByState('open'), 1);
  eq('记忆也只写了一次', core.calls.length, 1);
}

for (const dir of cleanups) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {}
}

if (fails.length > 0) {
  console.error(`FAIL 承诺判重（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 承诺判重门禁通过（${ok} 项断言：重放只留一条、不重复写记忆、不同事不误判、窗口外可重登）`);
