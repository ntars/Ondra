#!/usr/bin/env node
/**
 * S1 门禁：主动开口两阶段账本 `ondra-ledger`（手册 §18.4）。
 *
 * 台账现象（E3）：`ondra-relationship` 的 `mayProactive()` 注释写「只回答能不能」，
 * 却在第 185/186 行 `proactiveUsed += 1` / `lastSpokeAt = now`——**只读语义里藏着写**，
 * 巡查面板看一眼就把机会用掉。且判定与记账分散在两端，两套计数各说各话。
 *
 * 本门禁逐条验 §18.4.7 的 B-1…B-9：只读不落盘、reserve/commit/release 分离、
 * 无回执不结算、幂等、超时回收、重启不丢、多端同值，外加读端口物理上无写方法。
 */
import { mkdtempSync, readFileSync, rmSync, statSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const ROOT = join(import.meta.dirname, '..');
const { LedgerService } = await import(`./../${ONDRA}/cordis-plugin-ondra-ledger/lib/service.js`);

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

const log = { info() {}, warn() {}, debug() {}, error() {} };
const clock = () => ({ dayKey: () => 'DAY1' });

/** 造一份映射到临时目录的路径服务。 */
function makePath(dir) {
  return {
    fileIn: (area, ...seg) => join(dir, area, ...seg),
    prepareFile: (file) => mkdirSync(dirname(file), { recursive: true }),
  };
}

const tmpDirs = [];
function newDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ondra-ledger-'));
  tmpDirs.push(dir);
  return dir;
}

/** 造一个账本实例；不给 dir 就是纯内存模式。 */
function makeSvc({ dir, quota = 3, cooldownMs = 60_000, ttlMs = 1_000, enable = true } = {}) {
  const pathSvc = dir === undefined ? undefined : makePath(dir);
  return new LedgerService({
    settings: { quota, cooldownMs, ttlMs, enable },
    log,
    clock,
    path: () => pathSvc,
    now: () => 0,
  });
}

const S = 's';

try {
  // ── B-1：连续 inspect 100 次，文件 mtime 不变，三项计数不变 ─────────────
  {
    const dir = newDir();
    const svc = makeSvc({ dir });
    svc.reserve({ scope: S, id: 'r1', at: 1000 }); // 先落一次盘，让文件存在
    const file = join(dir, 'user', 'ledger.json');
    const before = statSync(file);
    const beforeText = readFileSync(file, 'utf8');
    let stable = true;
    for (let i = 0; i < 100; i += 1) {
      const v = svc.inspect(S, 1500);
      if (v.used !== 0 || v.reserved !== 1 || v.cooldownUntil !== 0) stable = false;
    }
    const after = statSync(file);
    check('B-1 100 次 inspect 后 used/reserved/cooldown 不变', stable);
    check('B-1 100 次 inspect 后文件 mtime 不变', before.mtimeMs === after.mtimeMs && before.size === after.size, `${before.mtimeMs}/${before.size} → ${after.mtimeMs}/${after.size}`);
    check('B-1 100 次 inspect 后文件内容不变', beforeText === readFileSync(file, 'utf8'));
    check('B-1 inspect 返回 writes:0 字面量', svc.inspect(S, 1500).writes === 0);
  }

  // ── B-2：同 id 两次 reserve，历史 1 条，reserved===1 ────────────────────
  {
    const svc = makeSvc({ dir: newDir() });
    svc.reserve({ scope: S, id: 'a', at: 1000 });
    const second = svc.reserve({ scope: S, id: 'a', at: 1200 });
    eq('B-2 同 id 重复 reserve 标记 duplicate', second.duplicate, true);
    eq('B-2 历史只有 1 条', svc.history(S).length, 1);
    eq('B-2 reserved === 1', svc.inspect(S, 1300).reserved, 1);
  }

  // ── B-3：reserve 后 inspect：used=0、冷却未推进、remaining 减 1 ─────────
  {
    const svc = makeSvc({ dir: newDir(), quota: 3, ttlMs: 10_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 });
    const v = svc.inspect(S, 1500);
    eq('B-3 used === 0', v.used, 0);
    eq('B-3 cooldownUntil 未推进', v.cooldownUntil, 0);
    eq('B-3 remaining 减 1', v.remaining, 2);
  }

  // ── B-4：commit 不带 receipt 返回 invalid，状态不变 ─────────────────────
  {
    const svc = makeSvc({ dir: newDir(), ttlMs: 10_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 });
    const r = svc.commit({ id: 'a', at: 2000 });
    eq('B-4 无回执 commit === invalid', r.status, 'invalid');
    const v = svc.inspect(S, 2000);
    eq('B-4 状态不变（used）', v.used, 0);
    eq('B-4 状态不变（reserved）', v.reserved, 1);
  }

  // ── B-5：commit 带 receipt：used=1、reserved=0、冷却到 at+cooldown ──────
  {
    const svc = makeSvc({ dir: newDir(), quota: 3, cooldownMs: 60_000, ttlMs: 10_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 });
    const r = svc.commit({ id: 'a', receipt: 'R1', at: 5000 });
    eq('B-5 commit === committed', r.status, 'committed');
    const v = svc.inspect(S, 5000);
    eq('B-5 used === 1', v.used, 1);
    eq('B-5 reserved === 0', v.reserved, 0);
    eq('B-5 冷却推进到 at+cooldownMs', v.cooldownUntil, 5000 + 60_000);
    eq('B-5 remaining = quota-1', v.remaining, 2);
  }

  // ── B-6：同 id 同 receipt 重复 commit → duplicate，used 仍 1 ────────────
  {
    const svc = makeSvc({ dir: newDir(), ttlMs: 10_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 });
    svc.commit({ id: 'a', receipt: 'R1', at: 2000 });
    const again = svc.commit({ id: 'a', receipt: 'R1', at: 2500 });
    eq('B-6 重复 commit === duplicate', again.status, 'duplicate');
    eq('B-6 used 仍为 1', svc.inspect(S, 2500).used, 1);
    // 追加：不同 receipt → conflict，不动状态
    const conflict = svc.commit({ id: 'a', receipt: 'R2', at: 2600 });
    eq('B-6 不同回执 === conflict', conflict.status, 'conflict');
    eq('B-6 conflict 不改 used', svc.inspect(S, 2600).used, 1);
  }

  // ── B-7：预留超时后 sweep：reserved=0，可再次 reserve ───────────────────
  {
    const svc = makeSvc({ dir: newDir(), quota: 3, ttlMs: 1_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 }); // expiresAt 2000
    const rep = svc.sweep(2001);
    check('B-7 sweep 回收 1 条', rep.expired === 1, `expired=${rep.expired}`);
    const v = svc.inspect(S, 2001);
    eq('B-7 reserved 归 0', v.reserved, 0);
    eq('B-7 remaining 恢复', v.remaining, 3);
    check('B-7 可再次 reserve', v.canReserve === true);
    const r2 = svc.reserve({ scope: S, id: 'b', at: 2002 });
    eq('B-7 再 reserve phase', r2.phase, 'reserved');
  }

  // ── B-8：reserve 后「杀进程再启动」：新实例从盘载入，sweep 释放，无扣额 ──
  {
    const dir = newDir();
    const svc = makeSvc({ dir, quota: 3, ttlMs: 1_000 });
    svc.reserve({ scope: S, id: 'a', at: 1000 }); // 落盘：reserved=1
    const svc2 = makeSvc({ dir, quota: 3, ttlMs: 1_000 }); // 重启：从盘载入
    eq('B-8 重启后 reserved 从盘恢复', svc2.inspect(S, 1500).reserved, 1);
    svc2.sweep(3000); // 过期回收
    const v = svc2.inspect(S, 3000);
    eq('B-8 sweep 后 reserved 归 0', v.reserved, 0);
    eq('B-8 无「额度扣了没人收到」', v.used, 0);
  }

  // ── B-9：多端同时巡查：四端读到 used 相同（读同一份盘） ─────────────────
  {
    const dir = newDir();
    const writer = makeSvc({ dir, ttlMs: 10_000 });
    writer.reserve({ scope: S, id: 'a', at: 1000 });
    writer.commit({ id: 'a', receipt: 'R1', at: 2000 }); // used=1 落盘
    const readers = [0, 1, 2, 3].map(() => makeSvc({ dir }).inspect(S, 2500).used);
    eq('B-9 四端读到的 used 全为 1', readers, [1, 1, 1, 1]);
  }

  // ── 读端口隔离（R-18-01）：apply 提供的读端口物理上无写方法 ─────────────
  {
    const provided = {};
    const fakeCtx = {
      get: () => undefined,
      logger: () => log,
      effect: (fn) => fn(),
      provide: (key, value) => {
        provided[key] = value;
        return () => {};
      },
    };
    const idx = await import(`./../${ONDRA}/cordis-plugin-ondra-ledger/lib/index.js`);
    idx.apply(fakeCtx, {});
    check('提供写端口 ondra-ledger', provided['ondra-ledger'] !== undefined);
    const read = provided['ondra-ledger-read'];
    check('提供读端口 ondra-ledger-read', read !== undefined);
    check('读端口无 reserve/commit/release/sweep', read && ['reserve', 'commit', 'release', 'sweep'].every((m) => typeof read[m] === 'undefined'));
    check('读端口 inspect().writes === 0', read && read.inspect().writes === 0);
    const write = provided['ondra-ledger'];
    check('写端口具备四方法', write && ['reserve', 'commit', 'release', 'sweep'].every((m) => typeof write[m] === 'function'));
  }

  // ── 装配：cordis.patch.yml 已注册本插件 ────────────────────────────────
  {
    const yml = readFileSync(join(ROOT, 'plugin-profile', 'cordis.patch.yml'), 'utf8');
    check('cordis.patch.yml 已注册 ondra-ledger', /id: ondra-ledger[\s\S]{0,120}name: '@ondra\/cordis-plugin-ondra-ledger'/.test(yml));
  }
} finally {
  for (const dir of tmpDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* 清理失败不影响结果 */
    }
  }
}

if (fails.length > 0) {
  console.error(`FAIL S1 主动账本 ondra-ledger（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK S1 主动账本 ondra-ledger 门禁通过（${ok} 项断言：只读不落盘 · 四段分离 · 无回执不结算 · 幂等 · 超时回收 · 重启不丢 · 多端同值 · 读端口无写）`);
