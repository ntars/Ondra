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
const emitIdx = crisisSource.search(/^\s+emitCrisis\(ctx, log, agent, assessment\);$/m);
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
if (fail.length > 0) {
    console.error(`FAIL 危机四级：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 危机四级门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
