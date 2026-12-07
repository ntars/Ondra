#!/usr/bin/env node
/**
 * 阈值不漂移门禁（手册 §13「人格演化：阈值不按聊天次数漂移」）。
 *
 * ## 原来的公式错在哪
 *
 * ```text
 * 生效阈值 = 基线 × (1 + 0.6 × min(1, 聊天次数 / 5000))
 * ```
 *
 * 本意是「越熟越难被取悦」，实际体感是**冷暴力**：同一个人、同一句话，
 * 处得越久她越不领情，最多难 60%。而界面上的数字是对的（基线没变），
 * 用户拿不到任何证据说明「这是关系变好了还是她变了心」。
 *
 * ## 现在的口径
 *
 * 出厂 `threshold-drift: false` → 生效阈值**恒等于基线**，聊天次数不参与。
 * 漂移公式保留在一处，只为一键对拍旧行为。
 *
 * 用法：node tool/check_threshold_no_drift.mjs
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

const { effectiveThreshold, explainThreshold, driftProgress } = await import(`${ONDRA}/cordis-plugin-ondra-persona-evolve/lib/drift.js`);
const { completeConfig, DEFAULT_CONFIG } = await import(`${ONDRA}/cordis-plugin-ondra-persona-evolve/lib/settings.js`);
const { EvolveRepository } = await import(`${ONDRA}/cordis-plugin-ondra-persona-evolve/lib/service.js`);

const BASE = 100;

// ── 1. 纯公式：默认不漂移 ────────────────────────────────────────────
for (const n of [0, 1, 100, 4999, 5000, 20000, 1e6]) {
    check(
        effectiveThreshold(BASE, n, false) === BASE,
        `聊 ${n} 次后阈值仍是 ${BASE}`,
        `聊 ${n} 次后阈值变成 ${effectiveThreshold(BASE, n, false)}`,
    );
}
check(effectiveThreshold(BASE, NaN, false) === BASE, '次数是 NaN 时仍按基线', `次数 NaN 时得到 ${effectiveThreshold(BASE, NaN, false)}`);
check(effectiveThreshold(BASE, -50, false) === BASE, '次数是负数时仍按基线', '负数次数把阈值带跑了');
check(effectiveThreshold(NaN, 5000, false) === 0, '基线非数字时返回 0（不返回 NaN）', `基线非数字时返回 ${effectiveThreshold(NaN, 5000, false)}`);

// ── 2. 显式打开时旧行为仍可复现（对拍用，不是默认路径）────────────────
check(effectiveThreshold(BASE, 0, true) === BASE, '打开漂移：0 次时仍是基线', `打开后 0 次是 ${effectiveThreshold(BASE, 0, true)}`);
check(Math.abs(effectiveThreshold(BASE, 5000, true) - BASE * 1.6) < 1e-9, '打开漂移：5000 次时 +60%', `打开后 5000 次是 ${effectiveThreshold(BASE, 5000, true)}`);
check(
    Math.abs(effectiveThreshold(BASE, 1e6, true) - BASE * 1.6) < 1e-9,
    '打开漂移：饱和封顶 +60%（不无限涨）',
    `打开后 1e6 次是 ${effectiveThreshold(BASE, 1e6, true)}`,
);
check(Math.abs(driftProgress(5000).factor - 1.6) < 1e-9, '漂移系数公式本身没被改坏', `漂移系数 ${driftProgress(5000).factor}`);

// ── 3. 解释文案要与行为一致 ──────────────────────────────────────────
const quiet = explainThreshold('亲密', BASE, 5000, false);
check(quiet.factor === 1, '不漂移时解释里的系数是 1', `解释里系数是 ${quiet.factor}`);
check(quiet.rise === 0, '不漂移时解释里的上浮量是 0', `解释里上浮 ${quiet.rise}`);
check(quiet.sentence.includes('不随聊天次数'), '解释明说「不随聊天次数」', `解释文案没说清：${quiet.sentence}`);
const loud = explainThreshold('亲密', BASE, 5000, true);
check(Math.abs(loud.factor - 1.6) < 1e-9, '打开漂移时解释仍给出 1.6', `打开后解释系数 ${loud.factor}`);

// ── 4. 配置层：默认关，且能被段字段打开 ──────────────────────────────
check(DEFAULT_CONFIG.thresholdDrift === false, '出厂配置是 false', `出厂配置是 ${DEFAULT_CONFIG.thresholdDrift}`);
check(completeConfig({}).thresholdDrift === false, 'completeConfig 默认 false', 'completeConfig 默认不是 false');
check(completeConfig({ thresholdDrift: true }).thresholdDrift === true, '配 true 能打开', '配 true 没打开');
check(completeConfig({ thresholdDrift: 'yes' }).thresholdDrift === false, '非法值回退 false（不猜）', '非法值没回退');

// ── 5. 服务层：记了 5000 次互动，阈值一个数都不动 ─────────────────────
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const service = new EvolveRepository(completeConfig({}), log, () => 1700000000000, undefined);
const before = service.thresholdOf('亲密', BASE);
service.noteInteraction(5000, 1700000000000);
const after = service.thresholdOf('亲密', BASE);
const interactions = service.interactions();
check(interactions === 5000, '服务确实记下了 5000 次互动', `服务只记下 ${interactions} 次`);
check(after === before && after === BASE, `记满 5000 次后阈值仍是 ${BASE}（不漂移）`, `记满 5000 次后阈值变成 ${after}`);
const view = service.explainThreshold('亲密', BASE);
check(view.factor === 1 && view.rise === 0, '服务给出的解释也不漂移', `服务解释 factor=${view.factor} rise=${view.rise}`);

// 打开开关后同一个服务实例立刻按旧行为走（证明开关真的接在路径上）
const drifting = new EvolveRepository(completeConfig({ thresholdDrift: true }), log, () => 1700000000000, undefined);
drifting.noteInteraction(5000, 1700000000000);
check(
    Math.abs(drifting.thresholdOf('亲密', BASE) - BASE * 1.6) < 1e-9,
    '打开 threshold-drift 后阈值变成 1.6 倍（开关真的接了）',
    `打开后阈值是 ${drifting.thresholdOf('亲密', BASE)}`,
);

if (fail.length > 0) {
    console.error(`FAIL 阈值漂移门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 阈值不漂移门禁通过（${ok.length} 项断言）`);
process.exit(0);
