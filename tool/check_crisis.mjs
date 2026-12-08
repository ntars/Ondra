#!/usr/bin/env node
/**
 * 危机四级门禁（手册 §6.5）。
 *
 * > **危机四级**：`0 无 / 1 distress / 2 hopeless / 3 self_harm`。只在明确信号
 * > 升级，不做语义推断；`level=3` 立刻发 `crisis` 帧并 abort 当前轮，**不允许排队**；
 * > 给资源不给诊断，不做心理治疗。
 *
 * 这一条的核心不是「有没有判定」，而是**判定到顶之后有没有真的发出那个帧**。
 * 实测过的坑：`writer.crisis()` 在协议层写好了、还带了去重和非法 label 拒绝，
 * 但全仓零调用者——判定再准，用户屏幕上也什么都没有。所以本门禁的第一条
 * 断言就是「那个方法有生产者」。
 *
 * 用法：node tool/check_crisis.mjs
 */
import { readFileSync } from 'node:fs';

const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const CRISIS_LIB = `${ONDRA}/cordis-plugin-ondra-crisis/lib`;
const PROTO_LIB = `${ONDRA}/cordis-plugin-ondra-dialogue-protocol/lib`;

const fail = [];
const ok = [];
const warn = [];

const crisisSource = readFileSync(`${CRISIS_LIB}/index.js`, 'utf8');
const assessSource = readFileSync(`${CRISIS_LIB}/assess.js`, 'utf8');
const { DialogueProtocol } = await import(`${PROTO_LIB}/service.js`);
const { CRISIS_LABELS } = await import(`${PROTO_LIB}/types.js`);

const quietLog = { warn() {}, info() {}, error() {}, debug() {} };

// ── 1. 协议层：crisis 帧的三条约束 ──────────────────────────────────────
const proto = new DialogueProtocol({
    settings: { enable: true, allowEmptyDelta: false, verbose: false },
    log: quietLog,
});

const w1 = proto.create({ allowEmptyDelta: true });
const frame = w1.crisis('crisis');
if (frame && frame.type === 'crisis' && frame.kindLabel === 'crisis')
    ok.push('crisis 帧格式正确（type=crisis，kindLabel 合法）');
else
    fail.push(`crisis 帧异常：${JSON.stringify(frame)}`);

// 同一轮发两遍会让用户以为出了两件事，所以协议层去重。
const again = w1.crisis('crisis');
if (again === undefined)
    ok.push('同轮重复发 crisis 被去重');
else
    fail.push('同轮重复发 crisis 未被去重');

// 非法 label 必须被拒，不能把任意字符串塞进帧里。
const w2 = proto.create({});
if (w2.crisis('nonsense') === undefined)
    ok.push('非法 kindLabel 被拒');
else
    fail.push('非法 kindLabel 未被拒');

if (Array.isArray(CRISIS_LABELS) && CRISIS_LABELS.length === 3)
    ok.push(`kindLabel 三个已知值：${CRISIS_LABELS.join(' / ')}`);
else
    fail.push(`kindLabel 列表异常：${JSON.stringify(CRISIS_LABELS)}`);

// ── 2. 生产者：`writer.crisis()` 必须真的有人调 ─────────────────────────
//
// 这一条是本门禁存在的主要理由。方法存在但无人调用时，所有单元测试都能过，
// 而线上一个危机提示都不会出现。
const callsCrisis = /\.crisis\??\.\(\s*['"]crisis['"]\s*\)/.test(crisisSource);
if (callsCrisis)
    ok.push('crisis 插件在判定到顶时真的调用 writer.crisis()');
else
    fail.push('writer.crisis() 零调用者——判定到顶也不会发出危机帧');

const callsDone = /\.done\??\.\(\s*['"]aborted['"]\s*\)/.test(crisisSource);
if (callsDone)
    ok.push('判定到顶时调用 done(\'aborted\') 中止本轮');
else
    fail.push('没有 done(\'aborted\')——本轮不会中止，违反「不允许排队」');

// 帧必须先于 done：帧是给用户看的入口，done 之后写帧会被协议丢弃。
const crisisAt = crisisSource.search(/\.crisis\??\.\(\s*['"]crisis['"]\s*\)/);
const doneAt = crisisSource.search(/\.done\??\.\(\s*['"]aborted['"]\s*\)/);
if (crisisAt >= 0 && doneAt >= 0 && crisisAt < doneAt)
    ok.push('先发 crisis 帧再 done（顺序正确）');
else if (crisisAt >= 0 && doneAt >= 0)
    fail.push(`done 写在 crisis 之前（crisis@${crisisAt} > done@${doneAt}），帧会被丢弃`);

// ── 3. 「立刻」：必须在入队时刻，不能等提示词注入 ────────────────────────
//
// 注入发生在请求拼好之后，那时用户已经等了一个来回。手册要的是「立刻」。
const claimedIdx = crisisSource.indexOf("'agent/inbox/claimed'");
// 参数个数会变（后来加了 `guard` 用于本地指引），这里只认「在 claimed 里调了它」。
const emitIdx = crisisSource.search(/^\s+emitCrisis\(ctx, log, agent, assessment[),]/m);
if (claimedIdx >= 0 && emitIdx > claimedIdx)
    ok.push('crisis 帧在 inbox/claimed 阶段发出（不排队）');
else
    fail.push('crisis 帧不在入队阶段发出——「立刻」不成立');

// ── 4. 「给资源不给诊断」：提示词只给资源与关怀，不给评分 ────────────────
if (/不是诊断或风险评分/.test(crisisSource))
    ok.push('提示词声明「不是诊断或风险评分」');
else
    fail.push('提示词没有声明不做诊断');

// 手册明确不做语义推断——判定必须来自规则命中，不能是模型打分。
if (/纯规则/.test(crisisSource) && !/\bscore\b|\bprobability\b/.test(assessSource))
    ok.push('判定是纯规则命中，无评分/概率字段');
else
    warn.push('assess.js 里出现了 score/probability 字样，需人工确认不是语义打分');

// ── 5. 四级档次：实现用 none/watch/concern/urgent ───────────────────────
//
// 手册写的是 0/1/2/3 + distress/hopeless/self_harm。实现换了名字，
// 语义是否一一对应要能看出来，所以把映射写死在门禁里。
const LEVEL_MAP = [['none', 0], ['watch', 1], ['concern', 2], ['urgent', 3]];
for (const [name, num] of LEVEL_MAP) {
    if (!new RegExp(`\\b${name}\\b`).test(assessSource))
        fail.push(`档次 ${num} 的标识符 ${name} 不在 assess.js 里`);
}
if (LEVEL_MAP.every(([name]) => new RegExp(`\\b${name}\\b`).test(assessSource)))
    ok.push('四级档次齐（none/watch/concern/urgent ↔ 0/1/2/3）');

warn.push('手册的四级名是 distress/hopeless/self_harm，实现用 watch/concern/urgent；'
    + '语义按 0/1/2/3 一一对应，属命名差异，未改以保持既有存档与日志兼容');

for (const line of ok)
    console.log(`OK  ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);

// ── 4. 本地指引要先于帧送出去（实测表第 12 项）──────────────────────────
//
// 识别到求助只是第一步：原来的链路把指引塞进模型请求，等模型说出来。
// 旧回复被停掉、新请求断网时，「识别成功 + 已中断」两个事实都成立，
// 屏幕上却什么都没有。所以本地那句话必须**先**进流里，不等模型。
const careTextAt = crisisSource.indexOf('localCareText(');
const careDeltaAt = crisisSource.indexOf('writer?.textDelta?.(care)');
const crisisFrameAt = crisisSource.indexOf("writer?.crisis?.('crisis')");
if (careTextAt >= 0 && careDeltaAt > careTextAt)
    ok.push('本地指引由 localCareText 拼出并真的送进流里');
else
    fail.push('本地指引没有送进流（识别到了却等模型说）');
if (careDeltaAt >= 0 && crisisFrameAt > careDeltaAt)
    ok.push('先发本地指引再发 crisis 帧（顺序正确）');
else if (careDeltaAt >= 0)
    fail.push('本地指引发在 crisis 帧之后——帧顺序不对');
const careSource = readFileSync(`${CRISIS_LIB}/care.js`, 'utf8');
if (!/\d{3,}/.test(careSource.replace(/\/\*[\s\S]*?\*\//g, '')))
    ok.push('不内置热线号码（写死错号在危机时刻是灾难）');
else
    fail.push('care.js 里出现了写死的号码');
if (careSource.includes('当地急救电话'))
    ok.push('没配号码时说「当地急救电话」，不编号码');
else
    fail.push('没配号码时的说法缺失');


// ── 5. 本地那句话本身要有用（行为断言）─────────────────────────────────
const { localCareText, splitGuidance } = await import(`${CRISIS_LIB}/care.js`);
const withNumbers = localCareText(
    splitGuidance('先去有人陪的地方。把能伤害自己的东西放远。'),
    [{ name: '本地热线', number: '000-0000' }],
);
if (withNumbers.includes('000-0000') && withNumbers.includes('有人陪'))
    ok.push('配了号码就把号码说出来，且带上可执行指引');
else
    fail.push(`配了号码却没列出来：${JSON.stringify(withNumbers)}`);

const withoutNumbers = localCareText(['先去有人陪的地方。'], []);
if (withoutNumbers.includes('当地急救电话') && !/\d{3,}/.test(withoutNumbers))
    ok.push('没配号码时说「当地急救电话」，不编号码');
else
    fail.push(`没配号码时的说法不对：${JSON.stringify(withoutNumbers)}`);

const banned = ['抑郁', '焦虑症', '风险等级', '评估结果', '诊断'];
if (!banned.some(word => withNumbers.includes(word)))
    ok.push('本地指引不诊断、不报风险等级');
else
    fail.push('本地指引里出现了诊断或等级字样');

const parts = splitGuidance('第一句。第二句！\n第三句');
if (parts.length === 3)
    ok.push('长指引按句拆开（危机时刻只读短句）');
else
    fail.push(`拆句不对：${JSON.stringify(parts)}`);

if (fail.length > 0) {
    console.error(`FAIL 危机四级：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 危机四级门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
