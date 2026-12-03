#!/usr/bin/env node
/**
 * §6.6.6 输出过滤九步链门禁。
 *
 * 守着手册里四条不能改的约束：
 *   1. 九步都在、id 固定（顺序由 `STEP_IDS` 决定，代码书写位置不算）
 *   2. `filter.disabled: readonly StepName[]` 单步开关真的能关掉那一步
 *   3. **唯 ③ 硬红线终止整轮**——命中后不再跑后面的步，且硬红线自己要被记进报告
 *   4. 单步异常不许冒泡（过滤是减法，少减一刀不影响能不能发）
 *
 * 另外如实报两个与手册不一致的地方（不擅自改，只报）：
 *   - ⑦ 情绪一致性没有独立步骤
 *   - `repeat-4gram`（手册 ⑨ 兜底）排在 `service-tone`（⑧ 口语化）之前
 *
 * 用法：node tool/check_filter_chain.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const LIB = `${ONDRA}/cordis-plugin-ondra-filter-chain/lib`;

const fail = [];
const ok = [];
const warn = [];

/** 手册 §6.6.6 九步的名字（顺序即手册顺序）。 */
const HANDBOOK = [
    '草稿腔', 'AI 自我暴露', '硬红线', '关系越线', '阶段适配',
    '长度与分条', '情绪一致性', '口语化', '最终兜底',
];

const { Filter } = await import(`${LIB}/service.js`);
const { STEP_IDS } = await import(`${LIB}/types.js`);
const { PASSES } = await import(`${LIB}/passes.js`);
const settings = await import(`${LIB}/settings.js`);

const log = { info() {}, warn() {}, debug() {}, error() {} };
/** 造一个实例；四个上游一律给 undefined，让依赖步静默跳过（它们本来就该能缺席）。 */
const make = (cfg) => new Filter({
    settings: settings.completeConfig(cfg),
    log,
    now: () => Date.now(),
    persona: () => undefined,
    stage: () => undefined,
    express: () => undefined,
    gateway: () => undefined,
});

// ── 1. 九步都在，且顺序稳定 ────────────────────────────────────────────────
if (STEP_IDS.length === 9)
    ok.push(`九步齐（${STEP_IDS.length} 步）`);
else
    fail.push(`STEP_IDS 只有 ${STEP_IDS.length} 步，手册要求九步`);

for (const id of STEP_IDS) {
    if (typeof id !== 'string' || id === '')
        fail.push(`步骤 id 非法：${JSON.stringify(id)}`);
}
// 顺序由 STEP_IDS 决定，抽一次 run 的报告看它是否照 STEP_IDS 走。
const probe = make({}).run({ text: '一句话。' });
const order = probe.steps.map(s => s.step);
if (order.join('>') === STEP_IDS.join('>'))
    ok.push(`跑动顺序与 STEP_IDS 一致（${order.length} 步）`);
else
    fail.push(`跑动顺序与 STEP_IDS 不一致：跑的是 ${order.join('>')}`);

// ── 2. disabled 单步开关 ──────────────────────────────────────────────────
const disabledProc = settings.completeConfig({ disabled: ['service-tone'] }).disabled;
if (JSON.stringify(disabledProc) === '["service-tone"]')
    ok.push('disabled 归一化正确');
else
    fail.push(`disabled 归一化异常：${JSON.stringify(disabledProc)}`);
// 脏值必须被丢掉，否则一个空格就会让某步被莫名关闭。
const dirty = settings.completeConfig({ disabled: ['service-tone', 42, '  ', ''] }).disabled;
if (dirty.length === 1 && dirty[0] === 'service-tone')
    ok.push('disabled 丢掉非字符串与空串');
else
    fail.push(`disabled 未过滤脏值：${JSON.stringify(dirty)}`);

const DRAFT = '首先，让我来分析一下这个问题。其次，这是第二句。';
const full = make({}).run({ text: DRAFT });
const offStep = make({ disabled: ['strip-draft'] }).run({ text: DRAFT });
if (full.steps.length - offStep.steps.length === 1)
    ok.push(`关掉一步后步数减一（${full.steps.length} → ${offStep.steps.length}）`);
else
    fail.push(`关掉 strip-draft 后步数没少：${full.steps.length} → ${offStep.steps.length}`);
// 关掉之后那一句必须留下——只看步数会漏掉「跳过了但别处又删了」。
if (offStep.text.includes('首先'))
    ok.push('关掉 strip-draft 后草稿句确实保留');
else
    fail.push(`关掉 strip-draft 后草稿句仍被删：${JSON.stringify(offStep.text)}`);

// ── 3. 唯 ③ 硬红线终止整轮 ────────────────────────────────────────────────
const hard = make({ redlinePatterns: ['第二句'] }).run({ text: DRAFT });
if (hard.hardCut === true)
    ok.push('硬红线命中后 hardCut=true');
else
    fail.push('硬红线命中后 hardCut 仍为 false——手册要求 terminate');
if (hard.steps.length < 9)
    ok.push(`硬红线命中后提前终止（跑 ${hard.steps.length} 步 / 共 ${STEP_IDS.length}）`);
else
    fail.push('硬红线命中后仍跑完九步——该整轮作废的回复还在被精修');
// 终止的那一步本身必须被记录：先 break 再记账会让报告里只剩前两步。
if (hard.steps.some(s => s.step === 'hard-redline'))
    ok.push('硬红线自己出现在报告里');
else
    fail.push('硬红线没被记进 steps——报告里看不到它，读者会以为它没跑');
// 不命中时不许提前终止。
const clean = make({}).run({ text: DRAFT });
if (clean.hardCut === false && clean.steps.length === 9)
    ok.push('未命中硬红线时九步全跑');
else
    fail.push(`未命中硬红线却提前终止：hardCut=${clean.hardCut}，步数=${clean.steps.length}`);

// ── 4. 单步异常不许冒泡 ──────────────────────────────────────────────────
//
// 造一次真实异常：把 persona 改成抛错，`envOf` 会在取人格时炸。
const boom = new Filter({
    settings: settings.completeConfig({}),
    log,
    now: () => Date.now(),
    persona: () => { throw new Error('模拟上游炸了'); },
    stage: () => undefined,
    express: () => undefined,
    gateway: () => undefined,
});
try {
    const r = boom.run({ text: DRAFT });
    ok.push(`上游抛错时 run() 未冒泡（ok=${r.ok}）`);
}
catch (error) {
    fail.push(`上游抛错把 run() 打穿了：${error?.message ?? error}`);
}

// ── 4.5 第 ⑦ 步：情绪一致性真的能拦下「报数值」 ──────────────────────────
//
// 手册 §6.5 第 5 条：「不许在正文里报数值、说「我的情绪是 X」」。这一条在
// 实现里长期是空的（⑦ 位置被 repeat-4gram 占着），所以单独验行为，不只是验存在。
const emotionPass = PASSES['emotion-consistency'];
if (typeof emotionPass !== 'function') {
    fail.push('第 ⑦ 步 emotion-consistency 没有执行体');
}
else {
    const mustStrip = [
        ['我的紧张度是 0.62。', '维度名 + 数值'],
        ['tension 0.4。', '英文字段名 + 数值'],
        ['arousal 0.7。', '英文字段名 + 小数'],
        ['我的情绪是难过。', '「我的情绪是 X」'],
        ['我现在的心情是：轻松。', '「心情是：X」'],
    ];
    let bad = 0;
    for (const [text, why] of mustStrip) {
        const out = emotionPass(text, { settings: {} });
        if (out.text.includes('0.62') || out.text.includes('0.4') || out.text.includes('0.7')
            || out.text.includes('难过') || out.text.includes('轻松')) {
            bad += 1;
            fail.push(`⑦ 没拦下「${why}」：${JSON.stringify(text)} → ${JSON.stringify(out.text)}`);
        }
    }
    if (bad === 0)
        ok.push(`⑦ 拦下 ${mustStrip.length} 类「报数值 / 报情绪」句式`);

    /*
     * 反向：正常表达情绪不能被删。这一步的全部意义是区分「她在表达」与
     * 「她在汇报自己的参数」，删多了等于让她不敢说话。
     */
    const mustKeep = ['我很紧张。', '今天风很大。', '我今天心情很好。', '有点难过，但还好。'];
    let keptBad = 0;
    for (const text of mustKeep) {
        const out = emotionPass(text, { settings: {} });
        if (out.text !== text) {
            keptBad += 1;
            fail.push(`⑦ 误删正常表达：${JSON.stringify(text)} → ${JSON.stringify(out.text)}`);
        }
    }
    if (keptBad === 0)
        ok.push(`⑦ 不误删 ${mustKeep.length} 条正常情绪表达`);
}

// ── 5. 与手册不一致处：只报不改 ──────────────────────────────────────────
const EMOTION_STEP = STEP_IDS.some(id => /emotion|mood|tone-consistency/.test(id));
if (!EMOTION_STEP) {
    warn.push('第 ⑦ 项「情绪一致性（与 emotion 投影对齐）」没有独立步骤：'
        + '`emotionShrink` 只影响第 6 步的长度上限，不检查语气与情绪投影是否一致');
}
const iRepeat = STEP_IDS.indexOf('repeat-4gram');
const iTone = STEP_IDS.indexOf('service-tone');
if (iRepeat !== -1 && iTone !== -1 && iRepeat < iTone) {
    warn.push(`顺序与手册第 ⑧⑨ 项相反：repeat-4gram（手册 ⑨ 兜底）排在第 ${iRepeat + 1} 位，`
        + `service-tone（手册 ⑧ 口语化）在第 ${iTone + 1} 位。`
        + '手册的理由是「⑧ 前置会把未被红线拦下的危险句改得更像人话」，'
        + '这条反过来也要考虑：兜底先跑会让口语化在「已判重复」的文本上继续加工');
}
/*
 * 九步名对拍。原来是「不是一一对应，第 6/9 两项都由两步实现」，那说的是
 * ⑦ 位置被 repeat-4gram 占着、而 ⑨ 只有 length-fallback 一段的旧状态。
 * 现在七位是 emotion-consistency、重复句并进了 length-fallback，九步一一对齐。
 */
const MAPPING = {
    'strip-draft': '草稿腔',
    'ai-self-expose': 'AI 自我暴露',
    'hard-redline': '硬红线',
    'relation-redline': '关系越线',
    'stage-redline': '阶段适配',
    'narration-trim': '长度与分条',
    'emotion-consistency': '情绪一致性',
    'service-tone': '口语化',
    'length-fallback': '最终兜底',
};
const unmapped = STEP_IDS.filter(id => MAPPING[id] === undefined);
if (unmapped.length === 0 && STEP_IDS.length === HANDBOOK.length) {
    ok.push(`九步与手册一一对应：${STEP_IDS.map(id => MAPPING[id]).join(' → ')}`);
}
else {
    fail.push(`九步与手册对不上：未映射 ${unmapped.join(',') || '无'}；`
        + `步数 ${STEP_IDS.length} vs 手册 ${HANDBOOK.length}`);
}

// ── 汇总 ─────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 过滤九步链：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 过滤九步链门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
