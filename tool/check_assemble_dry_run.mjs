#!/usr/bin/env node
/**
 * 门禁：P8 静态装配预检在没有官方大包时仍可重复运行。
 *
 * 本机没装 @deepseek-ai/dsh（官方包 906MB）。原本 `assemble_runtime.mjs --dry-run`
 * 第一句就 die「找不到 @deepseek-ai/dsh」，于是「缺哪些上游依赖」这件事
 * 连静态核对都做不了。现在用仓库骨架跑预检，把缺包逐项列出来。
 *
 * 这条门禁**不假装**缺包问题消失了：它钉的是「预检能跑、缺项如实报、不落盘」。
 * 用法：node tool/check_assemble_dry_run.mjs
 */
const { spawnSync } = await import('node:child_process');
let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) ok += 1;
  else fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const run = spawnSync(process.execPath, ['tool/assemble_runtime.mjs', '--dry-run'], {
  cwd: process.cwd(),
  encoding: 'utf8',
});
const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;

check('dry-run 进程没有被信号打断', run.error === undefined, String(run.error ?? ''));
check('不再在第一句 die「找不到 @deepseek-ai/dsh」', !out.includes('die: 找不到 @deepseek-ai/dsh'), out.slice(0, 300));
check('明确标注用的是静态骨架', out.includes('静态骨架'), out.slice(0, 400));
check('缺依赖被逐项列出', /缺少 \d+ 个必需依赖/.test(out), out.slice(-500));
check('点名了装配描述里的内核包', out.includes('@deepseek-ai/dsh-app-boot') && out.includes('@deepseek-ai/dsh-tool-fs'));
check('承诺未写入产物', out.includes('未写入产物'), out.slice(-300));
check('没有偷偷 npm 补装', !/(?:正在|开始)\s*npm\s+(?:install|i)\b/i.test(out) && out.includes('未尝试 npm 补装'), out.slice(-300));

if (fails.length > 0) {
  console.error(`FAIL 装配预检（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 装配预检门禁通过（${ok} 项断言：无官方包也能静态预检、缺项如实列名、不落盘不补装）`);
