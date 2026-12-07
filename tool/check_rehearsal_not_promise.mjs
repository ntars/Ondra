#!/usr/bin/env node
/**
 * 排练台词不算真约定门禁（手册 §15「承诺识别：排练台词不算真约定」）。
 *
 * ## 误判的代价是非对称的
 *
 * 漏掉一条真承诺：她少催一次，用户过两天自己想起来，损失是一点「她好像没记住」。
 * 把一句台词记成承诺：到了那个时间点，她会**以「你说好的」为由去催**——
 * 用户从没答应过，而她的语气还很确定。这不是记错一件事，是**编造一段关系**。
 *
 * 所以判据宁可收窄。
 *
 * 用法：node tool/check_rehearsal_not_promise.mjs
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

const { detectIn, isRehearsal } = await import(`${ONDRA}/cordis-plugin-ondra-memory-prospective/lib/extract.js`);

const AT = new Date('2026-12-07T10:00:00+08:00').getTime();
const options = { minChars: 4, maxChars: 120, soonHours: 6, clock: undefined };
const detect = text => detectIn(text, AT, options);

/** 一句话应被判成排练（抽不出承诺）。 */
const REHEARSALS = [
    '「明天我八点到」',
    '她让我背台词：明天我八点到',
    '明天我要念一遍：我答应帮你搬家',
    '明天我准备这么说：我答应帮你搬家',
    '后天我们预演一遍，我说明天帮你带书',
];

/** 一句话是**真约定**，绝不能被排练判据误伤。 */
const REAL_PROMISES = [
    '明天我帮你搬家',
    '我答应后天帮你带书',
    '我答应后天八点到',
    '记得明天买牛奶',
];

/**
 * 一句带引号但是真约定。
 *
 * 引号只包住一句话的一部分，整句仍是「答应某件事」——这类不能按排练拦掉，
 * 否则「我答应明天说『我到了』」这种话就再也记不住。
 */
const QUOTED_REAL = '我答应明天说「我到了」';

// ── 1. 排练一律抽不出承诺 ────────────────────────────────────────────
for (const line of REHEARSALS) {
    const got = detect(line);
    check(got.length === 0, `排练不算承诺：${line}`, `把排练记成了承诺：${line} → ${got.map(item => item.kind).join('/')}`);
    check(isRehearsal(line), `isRehearsal 认得出来：${line}`, `isRehearsal 没认出：${line}`);
}

// ── 2. 真约定一条都不能少 ────────────────────────────────────────────
for (const line of REAL_PROMISES) {
    const got = detect(line);
    check(got.length > 0, `真约定照常抽出：${line}`, `真约定被误拦：${line}`);
    check(!isRehearsal(line), `真约定不会被标成排练：${line}`, `真约定被标成排练：${line}`);
}

// ── 3. 关键边界：引号包住整句才算引述 ────────────────────────────────
const quoted = detect(QUOTED_REAL);
check(quoted.length > 0, '引号只包住一部分时仍按约定处理（引号不是万能盾牌）', `被整句引号规则误拦：${QUOTED_REAL}`);
check(!isRehearsal(QUOTED_REAL), '「我明天说『我到了』」不算排练', '部分引号被当成了排练');

// ── 4. 疑问句排除仍然生效（不许被新判据挤掉）──────────────────────────
check(detect('明天你有空吗').length === 0, '疑问句仍然不算承诺', '疑问句被记成了承诺');
check(detect('明天来吗？').length === 0, '带问号的也算疑问', '带问号的被记成了承诺');

// ── 5. 空值与异常输入不抛 ────────────────────────────────────────────
check(isRehearsal('') === false, '空串不算排练', '空串被判成排练');
check(isRehearsal(undefined) === false, 'undefined 不算排练（不抛）', 'undefined 抛了');

if (fail.length > 0) {
    console.error(`FAIL 排练台词门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 排练台词门禁通过（${ok.length} 项断言）`);
process.exit(0);
