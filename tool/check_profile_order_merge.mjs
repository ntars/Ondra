#!/usr/bin/env node
/**
 * W24 门禁：新插件补进来之后必须登记进启用清单。
 *
 * 台账现象：沿用旧资料升级时，日记、关系、做梦调度、合并版情绪服务都被补进了
 * 文件，却**未登记进清单**——文件在、内核不加载，界面上看不出任何异常。
 *
 * 判据在 `test/profile_order_merge_test.dart`（9 项）。这里钉的是**接线**：
 * 合并有没有真的接在补缺/升级之后、写清单有没有走过「临时文件 + 回验 + 原子替换」、
 * 有没有把基准（order）记进摘要清单。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const root = join(import.meta.dirname, '..');
const seed = readFileSync(join(root, 'lib/app/runtime_seed_io.dart'), 'utf8');
const merge = readFileSync(join(root, 'lib/app/profile_order_merge.dart'), 'utf8');
const test = readFileSync(join(root, 'test/profile_order_merge_test.dart'), 'utf8');

// ── §1 接线位置：补缺 → 升级 → 合并清单 ───────────────────────────────
const fillAt = seed.indexOf('_fillMissing(');
const upgradeAt = seed.indexOf('_upgradeOwnedFiles(');
const mergeAt = seed.indexOf('_mergePluginOrder(');
check('补缺 → 升级 → 合并依次调用', fillAt > 0 && upgradeAt > fillAt && mergeAt > upgradeAt, `fill=${fillAt} upgrade=${upgradeAt} merge=${mergeAt}`);
check('合并在「目标已存在」的分支里（升级路径，不是首次铺设）', mergeAt > 0 && mergeAt < seed.indexOf('_copyTree('), '位置不对');
check('合并结果记入 changed（日志与结果能看到）', /changed\.addAll\(\s*_mergePluginOrder\(/.test(seed), '没记账');

// ── §2 三份清单都读到了 ─────────────────────────────────────────────────
check('读源快照清单', /_snapshotOrderOf\(File\('\$\{source\.path\}/.test(seed), '没读新版默认');
check('读目标当前清单', /_snapshotOrderOf\(targetFile\)/.test(seed), '没读用户当前');
check('读上次记下的旧版默认', /manifest\['order'\] is List/.test(seed), '没读旧版默认');
check('三份都交给 mergePluginOrder', /mergePluginOrder\(\s*oldDefaults: oldDefaults,\s*newDefaults: sourceOrder,\s*current: currentOrder,/.test(seed), '参数没对齐');

// ── §3 写入必须可回滚 ───────────────────────────────────────────────────
check('先写临时文件', /ondra-package\.json\.tmp/.test(seed), '没有临时文件');
check('写完解析回验', /jsonDecode\(temp\.readAsStringSync\(\)\)/.test(seed), '没有回验');
check('回验不过就删掉临时文件、不替换', /temp\.deleteSync\(\);\s*return const \[\];/.test(seed), '没兜底');
check('原子替换用 rename', /temp\.renameSync\(targetFile\.path\)/.test(seed), '没 rename');
check('任何一份读不出来就一个字节都不动', /if \(sourceOrder == null \|\| currentOrder == null\) return const \[\];/.test(seed), '没有早退');

// ── §4 基准要记进摘要清单 ───────────────────────────────────────────────
check('摘要清单记下 order（下次判「用户删了什么」的唯一基准）', /'order': \?order/.test(seed), '没记');
check('基准取目标的当前状态（含本次合入的）', /final order = _snapshotOrderOf\(\s*File\('\$target/.test(seed), '取错了');

// ── §5 判据本身 ─────────────────────────────────────────────────────────
check('用户删掉的项不补（keptRemoved）', /keptRemoved/.test(merge), '没有');
check('用户自加的项保留（keptUserAdded）', /keptUserAdded/.test(merge), '没有');
check('没有基准就 needsConfirm 而不是猜', /needsConfirm: true/.test(merge), '没有');
check('没变化就不改清单', /bool get changed => added\.isNotEmpty;/.test(merge), '判据不对');
check('插入位置跟新版拓扑序', /newDefaults\.indexOf\(id\)/.test(merge), '没有');

// ── §6 单测在位且覆盖关键方向 ───────────────────────────────────────────
check('单测存在', test.includes('三份清单合并（W24）'), '没有');
check('覆盖「用户删掉的项不补回来」', test.includes('用户删掉的项不补回来'), '没有');
check('覆盖「拿不到旧版默认时不猜」', test.includes('拿不到旧版默认时不猜'), '没有');
check('覆盖四模块同时补进', test.includes('一次升级同时补多个模块'), '没有');

if (fails.length > 0) {
  console.error(`FAIL W24 三份清单比较（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W24 三份清单比较门禁通过（${ok} 项断言：接线位置、三份清单、原子替换、基准记账）`);
