#!/usr/bin/env node
/**
 * 自检退出码门禁（手册 §6.2「自检 | 退出码 `0` 完整 / `1` 缺项 / `2` 环境不符」）。
 *
 * ## 为什么单独一条门禁
 *
 * `verify()` 内部本来就有三态（`pass` / `fail` / `unverifiable`），但**没有任何
 * 出口把它变成退出码**。外部脚本（备份调度、体检脚本、CI）要的是一个数，而
 * 拿到的是一个对象，于是只能一律按「有没有抛错」判断——缺一个组件和整台机器
 * 环境不对，看起来一模一样，处理方式却完全不同：
 *
 *   - `1` 缺项   → 照着 hint 补内容；
 *   - `2` 环境不对 → 先修环境，补什么都没用。
 *
 * ## 三个容易写错的地方（都已钉在下面的断言里）
 *
 * 1. **空结果不能算 0。** 一条检查都没跑，报「完整」是撒谎。
 * 2. **未知 verdict 不能算 0。** 新加的检查项用了没见过的词、或者上游改了字段名，
 *    静默算通过比报错危险得多。
 * 3. **同时有 fail 和 unverifiable 时报 1。** 缺项是确定的事实，判不了是能力不足，
 *    先报确定的那个。
 *
 * 用法：node tool/check_selfcheck_exit.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const { exitCodeOf } = await import(`${ONDRA}/cordis-plugin-ondra-installer/lib/service.js`);

const fail = [];
const ok = [];

const c = verdict => ({ verdict });
const CASES = [
    ['全部 pass → 0（完整）', [c('pass'), c('pass'), c('pass')], 0],
    ['有 fail → 1（缺项）', [c('pass'), c('fail')], 1],
    ['有 unverifiable → 2（环境不符）', [c('pass'), c('unverifiable')], 2],
    ['fail 与 unverifiable 同时 → 1（先报确定的）', [c('unverifiable'), c('fail')], 1],
    ['空结果 → 2（没跑过不算完整）', [], 2],
    ['未知 verdict → 2（不能静默算通过）', [c('pass'), c('skip')], 2],
    ['全部 unverifiable → 2', [c('unverifiable'), c('unverifiable')], 2],
    ['单项 fail → 1', [c('fail')], 1],
    ['单项 pass → 0', [c('pass')], 0],
];
let bad = 0;
for (const [name, input, want] of CASES) {
    const got = exitCodeOf(input);
    if (got !== want) {
        bad += 1;
        fail.push(`${name}：得 ${got}，应 ${want}`);
    }
}
if (bad === 0)
    ok.push(`退出码映射 ${CASES.length} 个边界正确`);

// 非数组输入不能抛错，也不能算完整。
for (const junk of [undefined, null, 'pass', 42]) {
    let got;
    try {
        got = exitCodeOf(junk);
    }
    catch (error) {
        fail.push(`非数组输入 ${JSON.stringify(junk)} 抛错了：${error?.message ?? error}`);
        continue;
    }
    if (got !== 2)
        fail.push(`非数组输入 ${JSON.stringify(junk)} 得 ${got}，应 2`);
}
if (!fail.some(line => line.startsWith('非数组输入')))
    ok.push('非数组输入一律 2，且不抛错');

// 三个码就是全部取值域——多一个数就说明映射写漏了分支。
const seen = new Set(CASES.map(([, input]) => exitCodeOf(input)));
if ([...seen].every(v => v === 0 || v === 1 || v === 2))
    ok.push('取值域只有 0/1/2');
else
    fail.push(`出现了手册没定义的退出码：${[...seen].join(',')}`);

// `verify()` 必须真的把这个码带出去，否则映射再好也拿不到。
const { readFileSync } = await import('node:fs');
const serviceSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-installer/lib/service.js`, 'utf8');
if (/exitCode:\s*exitCodeOf\(checks\)/.test(serviceSource))
    ok.push('verify() 把 exitCode 挂进返回值');
else
    fail.push('verify() 没有输出 exitCode——外部脚本拿不到这个码');

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 自检退出码：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 自检退出码门禁通过（${ok.length} 项断言）`);
process.exit(0);
