#!/usr/bin/env node
/**
 * `core.md` 门禁（手册 §6.2.1）。
 *
 * > - 上下文必然被压缩，凡只存在于上下文的人格都会随压缩漂移。
 * > - `core.md` 必须独立成文件、**每轮现读现注入**、只追加不改写。
 * >
 * > | 规则 | 值 | 检查 |
 * > | 字数 | 800–3500 字 | `wc -m core.md` |
 * > | 注入时机 | 每轮现读，不做启动缓存 | 改文件后不重启也应生效 |
 * > | 写权限 | **只读**；改动走提案 | 文件权限 0400 或等价 |
 * > | 禁放 | 人格演化判断、情绪标签、记忆正文 | 人工审查 |
 *
 * ## 每条规则对应的失效方式
 *
 * - **字数下限**：核心太短，压缩几次就漂——手册实测「进历史后聊到 30 轮语气就
 *   开始被最近对话带跑」。上限是成本：每轮注入，字符数乘轮数。
 * - **每轮现读**：缓存一次之后改文件没反应，用户会以为自己改错了地方，而程序
 *   看的是启动那一秒的旧内容。
 * - **只读**：文件可写，助手就有能力在用户不知情时改她的核心。手册的提案流程
 *   （先备份 → 本人确认 → 助手只排版不代写）全靠这道权限闸。
 * - **禁放**：情绪标签、演化判断、记忆正文的共同点是**它们都会变**。核心文件
 *   只追加不改写，放进去就再也不更新——今天的情绪标签嵌进核心，明天她还在说
 *   同一个情绪。
 *
 * 用法：node tool/check_core_md.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const mod = await import(`${ONDRA}/cordis-plugin-ondra-persona-loader/lib/core.js`);
const { CORE_SECTIONS, CORE_MIN_CHARS, CORE_MAX_CHARS, CORE_MODE, checkCore, checkForbidden, charCount, readFresh } = mod;

const fail = [];
const ok = [];

// ── 1. 三个手册常数 ─────────────────────────────────────────────────────
if (CORE_SECTIONS.length === 5)
    ok.push(`五段齐全：${CORE_SECTIONS.join(' / ')}`);
else
    fail.push(`只有 ${CORE_SECTIONS.length} 段，手册要求五段`);

if (CORE_MIN_CHARS === 800 && CORE_MAX_CHARS === 3500)
    ok.push('字数区间 800–3500（工程完整版）');
else
    fail.push(`字数区间是 ${CORE_MIN_CHARS}–${CORE_MAX_CHARS}，手册写 800–3500`);

if (CORE_MODE === 0o400)
    ok.push('写权限 0o400（只读）');
else
    fail.push(`权限是 0o${CORE_MODE.toString(8)}，应为 0o400`);

// ── 2. 造一份合规样本并验证能过 ─────────────────────────────────────────
const pad = '这是一句用来凑字数的正常人格描述，写得平实、不夸张，也不带情绪数值。'.repeat(30);
const good = '我叫空谷，你可以叫我小谷。\n\n## 我是谁\n' + pad
    + '\n\n## 我怎么说话\n' + pad
    + '\n\n## 我认人靠什么\n靠记忆不靠语气。我记得你说过周三要交稿。'
    + '\n\n## 我不能丢的\n答应的事、要走先说、认得出人。'
    + '\n\n## 不许替我决定\n情绪、反馈、要不要联系谁由本人调。';
const goodResult = checkCore(good);
if (goodResult.ok)
    ok.push(`合规样本通过（${goodResult.chars} 字）`);
else
    fail.push(`合规样本没通过：${goodResult.problems.join('；')}`);

// ── 3. 字数边界 ─────────────────────────────────────────────────────────
const tooShort = checkCore('我叫空谷。'.repeat(12));
if (tooShort.ok === false && tooShort.problems.some(line => /低于下限/.test(line)))
    ok.push(`过短被拦（${tooShort.chars} 字 < ${CORE_MIN_CHARS}）`);
else
    fail.push('过短没有被拦下');

const tooLong = checkCore(good + pad.repeat(10));
if (tooLong.ok === false && tooLong.problems.some(line => /超过上限/.test(line)))
    ok.push(`过长被拦（${tooLong.chars} 字 > ${CORE_MAX_CHARS}）`);
else
    fail.push('过长没有被拦下');

// 字数按码点数：emoji 不能数成两个，否则卡在下限的文件会被误判达标
const emoji = '🐳'.repeat(100);
if (charCount(emoji) === 100)
    ok.push('字数按码点数（emoji 不算两个）');
else
    fail.push(`emoji 字数数成 ${charCount(emoji)}，应 100`);

// ── 4. 缺段 ─────────────────────────────────────────────────────────────
const missing = checkCore(good.replace('## 我不能丢的', '## 别的段落'));
if (missing.ok === false && missing.missingSections.join(',') === '我不能丢的')
    ok.push('缺段被指名（缺「我不能丢的」）');
else
    fail.push(`缺段检测不对：${JSON.stringify(missing.missingSections)}`);

// ── 5. 一行总纲 ─────────────────────────────────────────────────────────
//
// 这一条原来有个真 bug：`indexOf('我是谁')` 命中标题内部，切片里剩下的 `## `
// 被 trim 后非空，于是「没有总纲」被误判成「有总纲」。修法是剥掉标题符号再判空。
if (checkCore(good).hasPreamble === true)
    ok.push('有总纲时判为有');
else
    fail.push('有总纲时判成没有');

if (checkCore(good.replace(/^我叫空谷，你可以叫我小谷。\n\n/, '')).hasPreamble === false)
    ok.push('无总纲时判为无（`##` 标题符号不算内容）');
else
    fail.push('无总纲时判成有——标题符号被当成了总纲');

// ── 6. 禁放三类 ─────────────────────────────────────────────────────────
const forbiddenCases = [
    ['情绪数值', '当前 tension: 0.6', 'emotion-label'],
    ['情绪标签', '当前情绪：难过', 'emotion-label'],
    ['演化判断', '人格已演化到第 3 版', 'evolution-judgement'],
];
let badForbid = 0;
for (const [name, text, kind] of forbiddenCases) {
    const hit = checkForbidden(text);
    if (hit.ok !== false || hit.hits[0]?.kind !== kind) {
        badForbid += 1;
        fail.push(`禁放「${name}」没被检出：${JSON.stringify(hit)}`);
    }
}
if (badForbid === 0)
    ok.push(`禁放三类均能检出（${forbiddenCases.length} 例）`);

// 正常表达不能误伤——「我很紧张」是说话，不是情绪标签
for (const text of ['我很紧张，但还好。', '今天风很大。', '我记得你说过周三要交稿。']) {
    if (checkForbidden(text).ok !== true)
        fail.push(`正常文本被误判为禁放：${JSON.stringify(text)}`);
}
if (!fail.some(line => /误判为禁放/.test(line)))
    ok.push('正常文本不误判为禁放');

// ── 7. 每轮现读，不做启动缓存 ───────────────────────────────────────────
//
// 手册的检查口径是「改文件后不重启也应生效」。这里用两次不同内容喂进去，
// 第二次必须看到新内容——如果模块内部缓存了，第二次会拿回第一次的。
/*
 * 用**同一个**读取函数、只改它的返回值来测。
 *
 * 第一版每次传一个新的箭头函数，于是「按函数身份做缓存」的实现永远命中不了缓存，
 * 断言照样通过——注入违规代码时门禁仍是 exit=0，等于这条断言根本不会失败。
 * 同一个函数读两遍拿到两份内容，才算真的没缓存。
 */
let reads = 0;
let payload = 'AAA';
const readSame = () => { reads += 1; return payload; };
const first = readFresh(readSame);
payload = 'BBB';
const second = readFresh(readSame);
if (reads === 2 && first.text === 'AAA' && second.text === 'BBB')
    ok.push('同一读取函数两次调用得到两份内容（没有按函数/全局缓存）');
else
    fail.push(`每轮现读失效：读了 ${reads} 次，拿到 ${JSON.stringify([first.text, second.text])}`);

// 模块里不能有缓存口子：给了 cache/memo 早晚有人接上
const cacheExports = Object.keys(mod).filter(name => /cache|memo|store|remember/i.test(name));
if (cacheExports.length === 0)
    ok.push('模块不导出任何缓存入口（不许缓存不是靠自觉）');
else
    fail.push(`模块导出了缓存入口：${cacheExports.join(',')}`);

// ── 8. 只追加不改写：不提供改写入口 ─────────────────────────────────────
const writeExports = Object.keys(mod).filter(name => /^(write|save|set|update|edit|overwrite)/i.test(name));
if (writeExports.length === 0)
    ok.push('模块不导出任何写入/改写入口');
else
    fail.push(`模块导出了写入入口：${writeExports.join(',')}`);

// ── 9. 真的接进注入路径 ─────────────────────────────────────────────────
//
// 校验器写得再全，没人调用就等于没有。查有没有消费者（目前允许尚未接线时
// 明确报出来，而不是假装通过）。
const { readFileSync } = await import('node:fs');
const indexSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-persona-loader/lib/index.js`, 'utf8');
if (/from '\.\/core\.js'|require\('\.\/core\.js'\)/.test(indexSource))
    ok.push('persona-loader 已引用 core.js');
else
    fail.push('persona-loader 没有引用 core.js——core.md 校验无人调用');

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL core.md：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK core.md 门禁通过（${ok.length} 项断言）`);
process.exit(0);
