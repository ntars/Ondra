#!/usr/bin/env node
/**
 * §6.5 第 6 条门禁：长期负漂移不物理清零 —— 「重置 + 休眠痕迹」。
 *
 * > `dormant_traces` 可关键词复活，强度 `×0.6^(天数)`，第 3 次后归档。
 *
 * 这一条最容易写成「看起来对」：衰减公式照抄、表照建，但**归档边界差一次**
 * 或者**把衰减预乘进数据库**，效果都是「痕迹再也回不来」或者「怎么重置都
 * 记得一样清楚」。两种错都不会报错，只会让她表现得像换了一个人。
 *
 * 用法：node tool/check_emotion_dormant.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const LIB = `${ONDRA}/cordis-plugin-ondra-emotion-core/lib`;

const fail = [];
const ok = [];
const warn = [];

const dormant = await import(`${LIB}/dormant.js`);
const store = await import(`${LIB}/store.js`);

// ── 1. 衰减系数与归档次数是手册写死的数 ──────────────────────────────────
if (dormant.DORMANT_DECAY_PER_DAY === 0.6)
    ok.push('衰减系数 = 0.6');
else
    fail.push(`衰减系数是 ${dormant.DORMANT_DECAY_PER_DAY}，手册是 0.6`);
if (dormant.DORMANT_ARCHIVE_AFTER === 3)
    ok.push('归档阈值 = 3');
else
    fail.push(`归档阈值是 ${dormant.DORMANT_ARCHIVE_AFTER}，手册是 3`);

// ── 2. 强度：×0.6^天数 ──────────────────────────────────────────────────
const near = (a, b) => Math.abs(a - b) < 1e-9;
const cases = [
    ['0 天原样', dormant.dormantStrength(1, 0), 1],
    ['1 天', dormant.dormantStrength(1, 1), 0.6],
    ['2 天', dormant.dormantStrength(1, 2), 0.36],
    ['3 天', dormant.dormantStrength(1, 3), 0.216],
    // 不足一天按一天算：连续衰减会让「今晚提」与「明早提」差出一个量级。
    ['0.1 天按 1 天', dormant.dormantStrength(1, 0.1), 0.6],
    ['1.1 天按 2 天', dormant.dormantStrength(1, 1.1), 0.36],
    // 非法输入不猜。
    ['base=0', dormant.dormantStrength(0, 1), 0],
    ['base 负', dormant.dormantStrength(-1, 1), 0],
    ['base NaN', dormant.dormantStrength(Number.NaN, 1), 0],
    ['days 负', dormant.dormantStrength(1, -5), 1],
];
let strengthBad = 0;
for (const [name, got, want] of cases) {
    if (!near(got, want) && got !== want) {
        strengthBad += 1;
        fail.push(`强度「${name}」：得 ${got}，应 ${want}`);
    }
}
if (strengthBad === 0)
    ok.push(`强度 ${cases.length} 项边界正确`);

// ── 3. 归档边界：第 3 次仍复活，之后不许 ────────────────────────────────
const r1 = dormant.nextRevival(0, 1000);
const r2 = dormant.nextRevival(1, 2000);
const r3 = dormant.nextRevival(2, 3000);
if (r1.revived === 1 && r1.archived === false)
    ok.push('第 1 次复活，未归档');
else
    fail.push(`第 1 次复活异常：revived=${r1.revived} archived=${r1.archived}`);
if (r2.archived === false)
    ok.push('第 2 次复活，未归档');
else
    fail.push('第 2 次就被归档——少给了一次');
// 「第 3 次后归档」：第 3 次这一次本身仍然要能复活。
if (r3.revived === 3 && r3.archived === true)
    ok.push('第 3 次复活完成并置归档（此后不再复活）');
else
    fail.push(`第 3 次复活异常：revived=${r3.revived} archived=${r3.archived}`);

// ── 4. 表结构：五列且 strength 存原值不预乘 ─────────────────────────────
if (store.TABLE_DORMANT === 'emotion_dormant')
    ok.push('休眠痕迹表名 = emotion_dormant');
else
    fail.push(`表名是 ${store.TABLE_DORMANT}`);

const source = await import('node:fs').then(fs => fs.readFileSync(`${LIB}/store.js`, 'utf8'));
for (const col of ['keyword', 'strength', 'revived', 'archived', 'at']) {
    if (!new RegExp(`\\b${col}\\b`).test(source))
        fail.push(`建表 SQL 缺列 ${col}`);
}
if (fail.length === 0)
    ok.push('建表 SQL 五列齐');
// 预乘是这一条最隐蔽的错法：写进去就已经是衰减后的值，改系数再也算不回来。
if (/strength[^\n]*\*\s*DORMANT|dormantStrength\s*\(/.test(source.replace(/\/\*[\s\S]*?\*\//g, '')))
    fail.push('store.js 里出现了预乘衰减——strength 必须存休眠时的原值');
else
    ok.push('strength 存原值，衰减留在读取侧');

// ── 5. 方法齐全 ────────────────────────────────────────────────────────
for (const method of ['sleep', 'wakeable', 'markRevived']) {
    if (!new RegExp(`^\\s{4}${method}\\(`, 'm').test(source))
        fail.push(`StateStore 缺方法 ${method}()`);
}
if (fail.length === 0)
    ok.push('sleep / wakeable / markRevived 三方法齐');

// ── 6. §6.5.1 tension 每 tick ×0.97 ─────────────────────────────────────
//
// 手册：`tension` 自然回落「每 tick `tension *= 0.97`」，tick = 5 分钟。
// 实现存的是半衰期，所以要验**换算后的行为**而不是那个数字本身——
// 数字对不对看公式，行为对不对看一个 tick 之后是不是 0.97。
const pad = await import(`${LIB}/pad.js`);
const TENSION_HL = pad.AXIS_HALF_LIFE.tension;
const afterOneTick = pad.regressTowards(1, 0, TENSION_HL, 5);
if (Math.abs(afterOneTick - 0.97) < 0.001)
    ok.push(`tension 单 tick（5 分钟）后 = ${afterOneTick.toFixed(4)}，与手册 ×0.97 一致`);
else
    fail.push(`tension 单 tick 后是 ${afterOneTick.toFixed(4)}，手册要求 0.97（半衰期 ${TENSION_HL}）`);

const afterHalf = pad.regressTowards(1, 0, TENSION_HL, TENSION_HL);
if (Math.abs(afterHalf - 0.5) < 1e-9)
    ok.push('tension 过一个半衰期正好减半');
else
    fail.push(`tension 过一个半衰期是 ${afterHalf}，不是 0.5`);

// 炸毛判据是 `tension > 0.5`（§6.5.5）。从 1 起两小时后应已退出炸毛，
// 否则「一口气」会挂一整天——那正是把 1440 当半衰期时的症状。
const after120 = pad.regressTowards(1, 0, TENSION_HL, 120);
if (after120 < 0.5)
    ok.push(`tension 120 分钟后降到 ${after120.toFixed(4)}，已退出炸毛（§6.5.5 判据 >0.5）`);
else
    fail.push(`tension 120 分钟后仍是 ${after120.toFixed(4)}，炸毛会挂一整天——半衰期写大了`);

// ── 7. §6.5.2 标签半衰期 45 分钟 + 「视为已散 <0.02 → 归零」 ────────────
const labelsMod = await import(`${LIB}/labels.js`);
const typesMod = await import(`${LIB}/types.js`);
const TEMPER = Object.freeze({ resilience: 1 });

if (typesMod.LABEL_HALF_LIFE_MINUTES === 45)
    ok.push('标签半衰期 = 45 分钟');
else
    fail.push(`标签半衰期是 ${typesMod.LABEL_HALF_LIFE_MINUTES}，手册是 45`);
if (typesMod.LABEL_MAX === 0.6)
    ok.push('单标签上限 = 0.6');
else
    fail.push(`单标签上限是 ${typesMod.LABEL_MAX}，手册是 0.6`);
if (typesMod.LABEL_FADE_FLOOR === 0.02)
    ok.push('视为已散阈值 = 0.02');
else
    fail.push(`视为已散阈值是 ${typesMod.LABEL_FADE_FLOOR}，手册是 0.02`);

// 半衰期本身要真的减半。
const half = labelsMod.settleLabels({ joy: 0.5 }, 45, TEMPER).joy;
if (Math.abs(half - 0.25) < 1e-9)
    ok.push('标签过 45 分钟正好减半');
else
    fail.push(`标签过 45 分钟是 ${half}，不是 0.25`);

// 归零的**两侧**都要验：只验一侧会漏掉「一直不归零」或「一有值就归零」。
const belowFloor = labelsMod.settleLabels({ joy: 0.0199 }, 0.001, TEMPER).joy;
const aboveFloor = labelsMod.settleLabels({ joy: 0.0201 }, 0.001, TEMPER).joy;
if (belowFloor === 0)
    ok.push('衰减后低于 0.02 归零');
else
    fail.push(`低于阈值仍保留 ${belowFloor}——「视为已散」不生效`);
if (aboveFloor > 0)
    ok.push('衰减后高于 0.02 保留');
else
    fail.push('刚好高于阈值也被归零——阈值切高了');
// 长衰减必须收敛到 0，而不是留一个散不掉的极小值。
const longDecay = labelsMod.settleLabels({ joy: 0.6 }, 225, TEMPER).joy;
if (longDecay === 0)
    ok.push('长衰减后收敛到 0（不留噪声残留）');
else
    fail.push(`5 个半衰期后仍是 ${longDecay}，会永远亮着一个标签`);

// ── 8. §6.5.5 阈值发作三分支 + 概率 ────────────────────────────────────
//
// 手册的概率是写死的（0.7/0.3、0.5/0.5）。这三个数一旦被「调优」，行为上
// 看不出来——只是她变得不太求助或者太常炸——所以必须钉在门禁里。
const arb = await import(`${LIB}/arbitration.js`);

// 分支一：高唤醒低效价 → 攻击 0.7 / 求助 0.3
const attackCase = arb.thresholdAction({ a: 0.8, v: 0.2 });
const attackP = Object.fromEntries((attackCase.options ?? []).map(o => [o.action, o.p]));
if (attackCase.action === 'attack' && attackP.attack === 0.7 && attackP['seek-help'] === 0.3)
    ok.push('分支一 a>0.6 且 v<0.5 → 攻击 0.7 / 求助 0.3');
else
    fail.push(`分支一异常：action=${attackCase.action} 选项=${JSON.stringify(attackP)}`);

// 分支二：低唤醒低效价 → 沉默 0.5 / 求助 0.5
const silenceCase = arb.thresholdAction({ a: 0.2, v: 0.2 });
const silenceP = Object.fromEntries((silenceCase.options ?? []).map(o => [o.action, o.p]));
if (silenceCase.action === 'silence' && silenceP.silence === 0.5 && silenceP['seek-help'] === 0.5)
    ok.push('分支二 a<0.3 且 v<0.35 → 沉默 0.5 / 求助 0.5');
else
    fail.push(`分支二异常：action=${silenceCase.action} 选项=${JSON.stringify(silenceP)}`);

// 分支三：高效价 → 主动搭话
const proactiveCase = arb.thresholdAction({ a: 0.9, v: 0.9 });
if (proactiveCase.action === 'proactive')
    ok.push('分支三 v>0.65 → 主动搭话');
else
    fail.push(`分支三异常：action=${proactiveCase.action}`);

/*
 * 分支互斥性。
 *
 * 原来这里写的是「顺序不能换，否则高兴会被当成生气」，并拿 a=0.9 v=0.8 去验。
 * 那个断言**测不出任何东西**：把主动搭话分支挪到最后，它照样通过——因为
 * 攻击分支要求 `v<0.5`，v=0.8 本来就进不去。三条分支在条件上互斥，顺序无关。
 *
 * 换成真正有意义的检查：三个分支的判据两两不相交，且空白区不发作。
 */
const branchOf = (a, v) => arb.thresholdAction({ a, v }).action;
if (branchOf(0.9, 0.8) === 'proactive' && branchOf(0.9, 0.2) === 'attack' && branchOf(0.2, 0.2) === 'silence')
    ok.push('三条分支各自命中，判据两两不相交');
else
    fail.push(`分支命中异常：高高兴兴=${branchOf(0.9, 0.8)} 高怒=${branchOf(0.9, 0.2)} 低低=${branchOf(0.2, 0.2)}`);

// 空白区：a 高而 v 在 0.5–0.65 之间，三条分支都不落。手册没定义，
// 实现按「不发作」处理——这是取舍，不是遗漏，所以固定住防止日后被「顺手补一个分支」。
const gap = arb.thresholdAction({ a: 0.8, v: 0.55 });
if (gap.fired === false && gap.reason !== undefined)
    ok.push('三分支空白区（a=0.8 v=0.55）不发作且带 reason');
else
    fail.push(`空白区落到 ${gap.action}，手册未定义该动作`);

// 弱情绪不发作：这条是「阈值化」的全部意义。
const weak = arb.thresholdAction({ a: 0.52, v: 0.52 });
if (weak.fired === false)
    ok.push('弱情绪不发作（阈值以下）');
else
    fail.push(`a=0.52 v=0.52 仍然发作，阈值没起作用`);

// ── 9. 手册其余条款：只报不擅自实现 ────────────────────────────────────
warn.push('§6.5 第 8 条「不做 mood 分数，只记原因；固定 25% 概率什么都不做」'
    + '与情绪标签的 0–1 量化并存，属设计层面的取舍，本门禁不判对错');

for (const line of ok)
    console.log(`OK  ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 休眠痕迹：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 休眠痕迹门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
