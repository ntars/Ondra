#!/usr/bin/env node
/**
 * 门禁：两版试用互不污染（手册实测表第 13 项）。
 *
 * 手册实测：先用带角色摘选的版本聊，角色写下「妹妹给我打拍子」；关掉摘选
 * 开关用原版再聊，已有摘要仍帮它接话。反过来用户已知结尾，第二次续写天然更快。
 * 也就是说「同一批人先后试两版」的轮换顺序本身就在洗掉上一版刚才留下的记忆。
 *
 * 这里钉五件事：
 * 1. 两版都从试验前存档的**独立副本**开始，起点指纹一致；
 * 2. 在 A 版跑过之后，B 版文件一字未动；
 * 3. 重开一轮时副本整份重来，不带上一版跑过的痕迹；
 * 4. 轮换顺序只改执行先后，不改起点；
 * 5. 短场景只认首次出现的题，参与者中途退出后不再采样。
 *
 * 用法：node tool/check_trial_isolation.mjs
 */
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { createTrialCopies, fingerprint, markRun, TrialRegistry } = await import('./trial_isolation.mjs');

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

const root = mkdtempSync(join(tmpdir(), 'ondra-trial-'));
const baseline = join(root, 'baseline');
mkdirSync(baseline, { recursive: true });
writeFileSync(join(baseline, 'memory.json'), '{"facts":[]}\n', 'utf8');
writeFileSync(join(baseline, 'cordis.yml'), 'plugins: []\n', 'utf8');
const original = fingerprint(baseline);

try {
  // ── §1 起点一致且隔离 ──────────────────────────────────────────────
  const copies = createTrialCopies({ baselineDir: baseline, outDir: join(root, 'run-1') });
  eq('A 版起点 = 试验前存档', fingerprint(copies.A), original);
  eq('B 版起点 = 试验前存档', fingerprint(copies.B), original);
  eq('两版起点彼此一致', fingerprint(copies.A), fingerprint(copies.B));

  markRun(copies.A, 'A 版：妹妹给我打拍子');
  check('A 版跑过之后变了', fingerprint(copies.A) !== original);
  eq('B 版一个字节都没动', fingerprint(copies.B), original);
  check('试验前存档本身也没被动过', fingerprint(baseline) === original);

  // ── §2 重开一轮整份重来 ───────────────────────────────────────────
  const again = createTrialCopies({ baselineDir: baseline, outDir: join(root, 'run-2') });
  eq('重开一轮 A 版回到试验前状态', fingerprint(again.A), original);
  eq('重开一轮 B 版回到试验前状态', fingerprint(again.B), original);
  check('上一版跑过的痕迹没有跟着过来', !existsSync(join(again.A, 'trial-run.txt')));

  // ── §3 轮换顺序只改执行先后 ───────────────────────────────────────
  const registry = new TrialRegistry();
  const first = registry.assign('u-1', 'AB');
  const second = registry.assign('u-2', 'BA');
  eq('u-1 先 A 后 B', first.order, 'AB');
  eq('u-2 先 B 后 A', second.order, 'BA');
  eq('分组不同但起点相同', fingerprint(again.A), fingerprint(again.B));

  // ── §4 中途退出 ────────────────────────────────────────────────────
  check('退出登记成功', registry.withdraw('u-2') === true);
  eq('退出后只剩一个人在样本里', registry.active().length, 1);
  check('退出者之后不再采样', registry.recordSeen('u-2', 'B') === false);
  check('未退出者照常记录', registry.recordSeen('u-1', 'A') === true);
  check('样本里的 seen 是副本，外部改不动', JSON.stringify(registry.active()[0].seen) === JSON.stringify(['A']) && registry.active()[0].seen !== registry.participants.get('u-1').seen);

  // ── §5 短场景要陌生题 ─────────────────────────────────────────────
  const novel = registry.registerScenario('u-1', '她当时读过什么书？');
  const repeated = registry.registerScenario('u-2', '她当时读过什么书？');
  check('第一次出现可作陌生题', novel.first === true);
  check('换个人再问同一题不算新题', repeated.first === false);
  eq('陌生题池里只有一道', registry.novelScenarios().length, 1);
  check('两个版本都见过这道题会被如实记下', repeated.usedBy.length === 2, JSON.stringify(repeated.usedBy));
} finally {
  try {
    rmSync(root, { recursive: true, force: true });
  } catch {}
}

if (fails.length > 0) {
  console.error(`FAIL 试验隔离（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 试验隔离门禁通过（${ok} 项断言：独立副本、互不污染、重开整份重来、顺序不改起点、退出与陌生题如实记）`);
