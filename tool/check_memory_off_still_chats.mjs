#!/usr/bin/env node
/**
 * 「关掉记忆仍能聊」门禁（手册 §20「插件开关：关掉记忆仍能聊」）。
 *
 * ## 这条测什么、不测什么
 *
 * 不测模型会不会回话（那要真机），测的是**注入侧不该发生的事**：
 *
 * 1. 记忆插件全不在时，注入器不能抛错——一抛，整轮对话就断在组装提示词这一步，
 *    而用户看到的只是「她一个字都不回」。
 * 2. **不能凭空写出记忆段**。没有记忆却出现「我还记得…」这类字样，等于让她撒谎，
 *    而用户无法分辨这是编的还是真的。
 * 3. 视角声明与外部来源标注是**口径**，不是记忆——它们必须留下。少了它们，
 *    她照样有记忆，但不再说明「这不是我亲历的」。
 *
 * 用法：node tool/check_memory_off_still_chats.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const { Injection } = await import(`${ONDRA}/cordis-plugin-ondra-prompt-inject/lib/service.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-prompt-inject/lib/settings.js`);

const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const now = () => 1700000000000;
const settings = completeConfig({});

/** 所有上游都拿不到（等价于记忆四件套全关）。 */
const noSources = new Proxy({}, { get: () => () => undefined });

/** 所有上游都在，但一条记忆都没有（新库 / 全部被撤回）。 */
const emptyCore = {
    available: true,
    recentTimeline: () => [],
    getFact: () => undefined,
    selectFacts: () => [],
    countFacts: () => 0,
};
const emptySources = new Proxy({}, { get: () => () => emptyCore });

// ── 1. 记忆全关：不抛、不编、口径留着 ────────────────────────────────
let text = '';
let threw = undefined;
try {
    text = new Injection({ settings, log, sources: noSources, now }).render({ query: '今天好累' }).text;
}
catch (error) {
    threw = error;
}
check(threw === undefined, '记忆插件全关时注入器照常返回（不抛错）', `记忆全关时抛了：${threw?.message}`);
check(typeof text === 'string' && text.length > 0, '注入器仍产出正文（不是空字符串）', '记忆全关时产出空正文');
check(!/另有\s*\d+\s*条未展开/.test(text), '没有「另有 N 条未展开」这种凭空的条数', `出现了凭空的条数：${text.slice(0, 80)}`);
check(!/我还记得|我记得|我们之前聊过|上次你说/.test(text), '不会凭空声称「记得」（没有记忆却说自己记得）', `出现了记忆承诺：${text.slice(0, 120)}`);
check(text.trim().length < 400, '没有记忆时段落很短（不靠记忆撑满提示词）', `没有记忆时仍有 ${text.trim().length} 字`);

// ── 2. 有记忆插件但库里空：同样不编 ─────────────────────────────────
let emptyText = '';
let emptyThrew = undefined;
try {
    emptyText = new Injection({ settings, log, sources: emptySources, now }).render({ query: '今天好累' }).text;
}
catch (error) {
    emptyThrew = error;
}
check(emptyThrew === undefined, '库是空的时候也不抛错', `库空时抛了：${emptyThrew?.message}`);
check(!/另有\s*\d+\s*条未展开/.test(emptyText), '库空时不写「另有 N 条」', `库空时出现了条数：${emptyText.slice(0, 80)}`);
check(!/我还记得|我记得|我们之前聊过/.test(emptyText), '库空时不声称记得', `库空时出现了记忆承诺：${emptyText.slice(0, 120)}`);

// ── 3. 关掉「注入装箱」开关：服务仍在，正文为空但不是崩 ───────────────
const offInjection = new Injection({ settings: completeConfig({ enable: false }), log, sources: noSources, now });
let offText = '';
let offThrew = undefined;
try {
    offText = offInjection.render({ query: '今天好累' }).text;
}
catch (error) {
    offThrew = error;
}
check(offThrew === undefined, '注入装箱关闭时渲染不抛错', `关闭时抛了：${offThrew?.message}`);
check(typeof offText === 'string', '注入装箱关闭时返回字符串（下游不必判类型）', `关闭时返回 ${typeof offText}`);

// ── 4. 口径声明不能跟着记忆一起消失 ─────────────────────────────────
/*
 * 这两行是**解读口径**，不是记忆内容：少掉它们，她照样能聊，但用户再也分不清
 * 「她亲历的」与「从别处看来的」。所以即使记忆全关，也必须留下。
 */
/*
 * 逐字照抄 `format.js` 的两条：
 *   PERSPECTIVE_DISCLAIMER  = 「以下是你自己的经历和从经历中长出来的看法，不是查到的资料。」
 *   EXTERNAL_SOURCE_DISCLAIMER = 「这是查到的，不是我经历的。」
 * 这里不断言完整句子，只断言**它们的关键部分**在：句子可以微调，
 * 但「不是查到的资料 / 不是我经历的」这层意思不能没。
 */
check(
    text.includes('不是查到的资料') && text.includes('不是我经历的'),
    '两条口径声明仍在（没有记忆也要说明怎么读这些内容）',
    `口径声明跟着记忆一起没了：${JSON.stringify(text.slice(0, 120))}`,
);

if (fail.length > 0) {
    console.error(`FAIL 关掉记忆门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 关掉记忆仍能聊门禁通过（${ok.length} 项断言）`);
process.exit(0);
