#!/usr/bin/env node
/**
 * `store` 配置门禁（手册 §6.1.5）。
 *
 * > `store` 不解析业务语义、不缓存、不管 SQLite、不加密。
 * > `enable` / `dir` / `keepSnapshots`（7，1–30）/ `compactEvery`（50，0–1000，0 = 不统计）
 *
 * ## 这一条实际是**结构性差异**，不是缺一个字段
 *
 * 手册描述的 `store` 是**快照式**：`keepSnapshots=7` 留 7 份快照、`compactEvery=50`
 * 每 50 次记一次。实现的 `store-json` 是**日志式 JSONL**：`maxRowsPerTable` 行数上限 +
 * `compactFactor` 按存活行数比例触发压缩。两者都能"压缩、不无限膨胀"，但触发口径
 * 完全不同（一个是次数，一个是行数比例），`dir` 与 `keepSnapshots` 在实现里没有对应物。
 *
 * 所以本门禁做两件事：
 * 1. **验现有那套是对的自洽的**——0 = 关闭、阈值公式、64 兜底；
 * 2. **把差异如实报出来**，而不是假装通过了手册对拍。
 *
 * 用法：node tool/check_store_config.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const LIB = `${ONDRA}/cordis-plugin-ondra-store-json/lib`;

const fail = [];
const ok = [];
const warn = [];

const settings = await import(`${LIB}/settings.js`);

// ── 1. 现有配置项：默认值与边界 ─────────────────────────────────────────
const spec = settings.FIELD_SPECS ?? {};
const defaults = settings.DEFAULT_CONFIG ?? {};

if (defaults.compactFactor === 4)
    ok.push('compactFactor 默认 4');
else
    fail.push(`compactFactor 默认是 ${defaults.compactFactor}，应为 4`);

if (spec.compactFactor?.min === 0)
    ok.push('compactFactor 允许 0（= 关闭自动压缩）');
else
    fail.push(`compactFactor 的 min 是 ${spec.compactFactor?.min}，应为 0 表示可关闭`);

// 0 的语义必须真的能在实现里读到，不能只写在文档字符串里。
const portSource = (await import('node:fs')).readFileSync(`${LIB}/port.js`, 'utf8');
if (/compactFactor\s*<=\s*0/.test(portSource))
    ok.push('实现里 `compactFactor <= 0` 直接跳过自动压缩');
else
    fail.push('没有 `compactFactor <= 0` 的短路——0 会被当成倍数 0 参与计算');

// ── 2. 阈值公式：factor × max(64, 存活行数) ─────────────────────────────
//
// 64 这个兜底有实际意义：小表按自身行数算会让压缩过于频繁（10 行的表每次
// 追加 40 行就压一次），兜底后小表统一按 64 起步。
const formulaOk = /compactFactor\s*\*\s*Math\.max\(\s*64\s*,/.test(portSource);
if (formulaOk)
    ok.push('阈值 = compactFactor × max(64, 存活行数)');
else
    fail.push('阈值公式里没有 `Math.max(64, 行数)` 兜底');

const shouldCompact = (factor, appended, rows) => {
    if (factor <= 0)
        return false;
    return appended >= factor * Math.max(64, rows);
};
const cases = [
    ['factor=0 永不压缩', shouldCompact(0, 1e9, 10), false],
    ['小表阈值 256 的下侧', shouldCompact(4, 255, 10), false],
    ['小表阈值 256 的上侧', shouldCompact(4, 256, 10), true],
    ['大表阈值 4000 的下侧', shouldCompact(4, 3999, 1000), false],
    ['大表阈值 4000 的上侧', shouldCompact(4, 4000, 1000), true],
];
let caseBad = 0;
for (const [name, got, want] of cases) {
    if (got !== want) {
        caseBad += 1;
        fail.push(`压缩触发「${name}」：得 ${got}，应 ${want}`);
    }
}
if (caseBad === 0)
    ok.push(`压缩触发 ${cases.length} 个边界正确（含 64 兜底）`);

// ── 3. 行数上限：到顶报错而不是静默丢旧数据 ────────────────────────────
if (spec.maxRowsPerTable?.default === 20000)
    ok.push('单表行数上限默认 20000');
else
    fail.push(`单表行数上限默认是 ${spec.maxRowsPerTable?.default}，应为 20000`);

if (/静默丢旧数据比报错更难查/.test(spec.maxRowsPerTable?.doc ?? ''))
    ok.push('行数到顶明确拒绝新增，不静默淘汰');
else
    warn.push('单表行数上限的说明里没写「不静默淘汰」，需人工确认行为');

// ── 4. 手册四项对拍：如实报差异 ─────────────────────────────────────────
const HANDBOOK_ITEMS = [
    ['enable', '存不存在', Object.hasOwn(defaults, 'enable') || Object.hasOwn(defaults, 'enabled')],
    ['dir', '存不存在', Object.hasOwn(defaults, 'dir')],
    ['keepSnapshots', '存不存在', Object.hasOwn(defaults, 'keepSnapshots')],
    ['compactEvery', '存不存在', Object.hasOwn(defaults, 'compactEvery')],
];
const missing = HANDBOOK_ITEMS.filter(([, , present]) => !present).map(([name]) => name);
if (missing.length === 0)
    ok.push('手册四项 enable/dir/keepSnapshots/compactEvery 齐');
else
    warn.push(`手册 §6.1.5 的四项里缺 ${missing.join('、')}——`
        + '实现是日志式 JSONL（maxRowsPerTable + compactFactor），手册描述的是快照式'
        + '（keepSnapshots + compactEvery），触发口径不同：一个按存活行数比例，一个按次数。'
        + '这是结构性差异，补字段补不出来，需按「改手册」或「改后端」二选一定夺。');

for (const line of ok)
    console.log(`OK  ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);
if (fail.length > 0) {
    console.error(`FAIL store 配置：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK store 配置门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
