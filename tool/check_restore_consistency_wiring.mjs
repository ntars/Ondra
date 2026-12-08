#!/usr/bin/env node
/**
 * 门禁：恢复前跨文件引用核对必须有调用方，且必须在写入与预备份之前。
 * 「函数写了没人调」是手册反复出现的静默故障形态。
 * 用法：node tool/check_restore_consistency_wiring.mjs
 */
const { readFileSync } = await import('node:fs');
let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) ok += 1;
  else fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const engine = readFileSync('lib/plugins/ondra-core/ondra-ui/ondra-backup/ui/backup_engine_io.dart', 'utf8');
const module = readFileSync('lib/plugins/ondra-core/ondra-ui/ondra-backup/ui/restore_consistency.dart', 'utf8');
const tests = readFileSync('test/restore_consistency_test.dart', 'utf8');

const callAt = engine.indexOf('final conflicts = checkRestoreConsistency(');
const writeAt = engine.indexOf('for (final file in files) {', callAt);
const publishAt = engine.indexOf('(await _publish(', callAt);
check('restore 里确实调了核对（不是只有函数）', callAt > 0, String(callAt));
check('核对在写文件之前', callAt > 0 && writeAt > callAt, `${callAt} vs ${writeAt}`);
check('核对在恢复前预备份之前', callAt > 0 && publishAt > callAt, `${callAt} vs ${publishAt}`);
check('冲突时返回失败，不做半截恢复', /conflicts\.isNotEmpty\)\s*\{\s*return BackupOpResult\.failure\(/m.test(engine));
check('核对接的是快照字节与当前文件', /restoredTexts:/.test(engine) && /keptTexts:/.test(engine));
check('模块明确报「从未在该时点共同存在」', module.includes('从未在该时点共同存在'));
check('判断不了就不猜、不拦', /titles\.isEmpty\).*const <RestoreConflict>\[\]/s.test(module));
for (const name of ['标题甲', '快照里的标题', '清单内', '没有标题信息', '多个清单外文件', '英文标题']) {
  check(`测试覆盖：${name}`, tests.includes(name));
}

if (fails.length > 0) {
  console.error(`FAIL 恢复核对接线（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 恢复核对接线门禁通过（${ok} 项断言：有调用方、在写入与预备份之前、冲突即停、6 组用例齐）`);
