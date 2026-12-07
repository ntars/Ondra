#!/usr/bin/env node
/**
 * 体力消耗门禁（手册 §16「体力消耗：聊二十轮扣几次」/ §6.8.3 的行为—消耗表）。
 *
 * ## 这条要回答的是「实测」，不是「设计上大概」
 *
 * §0★.2 第 16 条的原话是「方案自述『还没有证据说明按每轮 0.6 扣』，需先实测」。
 * 手册 §6.8.3 给的表是满值口径：聊一轮 `0.006`、上网 `0.008`、读书 `0.004`、
 * 画图 `0.012`，并且明写「20 轮 ≈ 0.12」。面板上的体力是 `0–100` 点，
 * 所以 `0.12` 满值 = **12 点**，每轮 0.6 点——两套数字说的是同一件事，
 * 只是差一个 ×100。这条门禁把三种口径钉在同一条算式上，谁改了都能立刻发现。
 *
 * 用法：node tool/check_stamina_spend.mjs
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
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

const { spendEnergy, clampEnergy, emptyEnergy } = await import(`${ONDRA}/cordis-plugin-ondra-life-rhythm/lib/energy.js`);
const { SPEND_COST } = await import(`${ONDRA}/cordis-plugin-ondra-life-rhythm/lib/types.js`);
const { readFileSync } = await import('node:fs');

// ── 1. 三种口径必须指同一个数 ─────────────────────────────────────────
check(near(SPEND_COST.chat * 20, 12), '聊 20 轮的满值消耗是 0.12（=12 点）', `20 轮算出 ${SPEND_COST.chat * 20} 点`);
check(near(SPEND_COST.chat / 100, 0.006), '每轮 0.6 点 = 手册的 0.006 满值（同一件事，差 ×100）', `换算得 ${SPEND_COST.chat / 100}`);
check(near(SPEND_COST.browse / 100, 0.008), '上网 0.008 满值', `上网 ${SPEND_COST.browse / 100}`);
check(near(SPEND_COST.read / 100, 0.004), '读书 0.004 满值', `读书 ${SPEND_COST.read / 100}`);
check(near(SPEND_COST.draw / 100, 0.012), '画图 0.012 满值', `画图 ${SPEND_COST.draw / 100}`);

// ── 2. 实测二十轮 ────────────────────────────────────────────────────
const start = emptyEnergy(1700000000000).energy;
check(start === 80, '出厂体力 80 点（等于空盘的 initial）', `出厂体力 ${start}`);
let energy = start;
for (let i = 0; i < 20; i += 1)
    energy = spendEnergy(energy, 'chat');
check(
    near(energy, start - 12),
    `从 80 点聊 20 轮剩 68 点（扣 12 点）`,
    `从 80 点聊 20 轮剩 ${energy}（应扣 12）`,
);

// ── 3. 边界：夹紧、未知、非数字 ──────────────────────────────────────
check(spendEnergy(0.6, 'chat') === 0, '体力只剩 0.6 点时聊一轮落到 0（不出现负数）', `得到 ${spendEnergy(0.6, 'chat')}`);
check(spendEnergy(0, 'chat') === 0, '体力 0 时仍是 0', `得到 ${spendEnergy(0, 'chat')}`);
check(spendEnergy(100, 'nonexistent') === 100, '未知消耗名目不扣（不猜）', `未知名目扣到了 ${spendEnergy(100, 'nonexistent')}`);
check(spendEnergy(NaN, 'chat') === 0, '体力是 NaN 时按 0 处理（不产出 NaN）', `得到 ${spendEnergy(NaN, 'chat')}`);
check(near(spendEnergy(50.005, 'read'), 49.61), '两位小数落盘（0.4 点不会被浮点误差拉成 49.604999）', `得到 ${spendEnergy(50.005, 'read')}`);

// ── 4. 扣减真的接在「整轮提交」上 ────────────────────────────────────
/*
 * 只测纯函数是不够的：本仓出过一次「公式写好了但零调用方」。
 * 这里读源码确认两件事——`spend('chat')` 出现在 dialogue 的提交分支里，
 * 且它在 `compactHistory`（提交动作）之前——而不是在流式开始之前。
 */
const dialogueSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-dialogue/lib/service.js`, 'utf8');
const spendAt = dialogueSource.indexOf("spend?.('chat')");
const commitAt = dialogueSource.indexOf('compactHistory(conversation.history');
check(spendAt > 0, '对话插件里真的调了 spend(\'chat\')（不是零调用方）', '对话插件里找不到 spend 调用');
check(commitAt > 0, '找到整轮提交的位置', '找不到整轮提交的位置');
check(spendAt > 0 && commitAt > 0 && spendAt < commitAt, '扣体力发生在整轮提交分支内（不是每轮都扣，也不是流式开始前扣）', '扣体力的位置不在提交分支内');
const lifeIndex = readFileSync(`${ONDRA}/cordis-plugin-ondra-dialogue/lib/index.js`, 'utf8');
check(lifeIndex.includes('ondra-life-rhythm'), '装配时按服务键取体力（键名与提供方一致）', '装配里没有按服务键取体力');

// ── 5. 关掉能量系统就不记账 ──────────────────────────────────────────
const lifeSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-life-rhythm/lib/service.js`, 'utf8');
check(lifeSource.includes('if (!this.deps.settings.enableEnergy)'), '能量关掉时不记账（面板不会显示会动的数字）', '能量关掉时仍记账');

if (fail.length > 0) {
    console.error(`FAIL 体力消耗门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 体力消耗门禁通过（${ok.length} 项断言）`);
process.exit(0);
