#!/usr/bin/env node
/**
 * 判重验收样例集（手册 §21「记忆判重：同义/异义的验收方法」）。
 *
 * ## 为什么不是「直接问她」
 *
 * §0★.2 第 21 条给的验收办法是「直接问空谷」——问她「你还记得我养了什么吗」。
 * 这个办法测的是**她的表达**，不是判重的**裁决**：同样一条记忆被误合并，
 * 她可能照样答得对（因为合并后的主条里还留着关键词），也可能答错（因为召回不到）。
 * 更要命的是它**不可回归**：每次都要人机对话一遍，改一行阈值没人会重跑。
 *
 * 所以这里的验收方法定为：**成对样例集 + 期望动作**。每一对是
 * 「旧条 / 新条 / 应该怎么处理」，判定走真实代码（`containmentOf` + `judge`），
 * 不经过模型、不写库、可逐条复算。
 *
 * 用法：node tool/check_dedupe_pairs.mjs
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

const { bigramsOf, containmentOf, noveltyOf, freshCountOf, normalizeForCompare } = await import(`${ONDRA}/cordis-plugin-ondra-memory-dedupe/lib/similarity.js`);
const { judge, isSlotReplacement } = await import(`${ONDRA}/cordis-plugin-ondra-memory-dedupe/lib/judge.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-memory-dedupe/lib/settings.js`);

const settings = completeConfig({});

/**
 * 把「旧条 / 新条」喂给真实判定链：算包含度、新颖度、再交给 judge。
 * @param oldText 旧条正文。
 * @param newText 新条正文。
 * @param slotMatch 是否命中槽位替换（这一条要由 slotDiff 判定，样例里显式给）。
 */
function decide(oldText, newText, slotOverride = undefined) {
    // 三个函数收的都是**二元组集合**，不是字符串（传字符串会得到 `large.has is not a function`）。
    const oldGrams = bigramsOf(normalizeForCompare(oldText));
    const newGrams = bigramsOf(normalizeForCompare(newText));
    const containment = containmentOf(oldGrams, newGrams);
    /*
     * 槽位命中要**真的算**，不能靠样例手写。手写的话，样例集验证的是
     * 「我以为的规则」，而不是代码里的规则——这正是 §21 要修的东西。
     */
    const slotMatch = slotOverride ?? isSlotReplacement(
        normalizeForCompare(oldText),
        normalizeForCompare(newText),
        settings.slotCoverage,
        settings.maxSlotChars,
    );
    const candidate = {
        id: 'm-old',
        text: oldText,
        containment,
        novelty: noveltyOf(newGrams, oldGrams),
        freshGrams: freshCountOf(newGrams, oldGrams),
        slotMatch,
    };
    const verdict = judge({
        request: { text: newText },
        candidates: containment >= settings.mergeThreshold ? [candidate] : [],
        tombstoned: false,
        chars: Array.from(normalizeForCompare(newText)).length,
        settings,
    });
    return { verdict, containment, action: verdict.action };
}

/* ------------------------------------------------------------------ *
 * 样例集。每一条都写清「为什么是这个答案」，改阈值时能一眼看出伤了谁。
 * ------------------------------------------------------------------ */
const PAIRS = [
    {
        name: '同义复述（只差一个量词）',
        old: '我养了一只猫',
        next: '我养了只猫',
        want: ['append', 'drop'],
        why: '同一件事说第二遍，两个动作都表示「只记一次」，不能新建',
    },
    {
        name: '同义补充（新条多了真信息）',
        old: '我养了一只猫',
        next: '我养了一只三岁的橘猫，叫豆豆',
        want: ['merge'],
        why: '主体相同但确有新内容，并进主条而不是新建',
    },
    {
        name: '异义（同一对象、相反态度）',
        old: '我喜欢猫',
        next: '我讨厌猫',
        want: ['add', 'conflict'],
        why: '极性相反绝不能合并，否则她会同时相信两件事',
    },
    {
        name: '异义（同一类、不同对象）',
        old: '我养了一只猫',
        next: '我养了一只狗',
        want: ['add', 'conflict'],
        why: '换了对象就是另一件事',
    },
    {
        name: '取值替换（年龄变了）',
        old: '我今年 28 岁',
        next: '我今年 30 岁',
        want: ['conflict'],
        why: '取值不同要报冲突，不能静默取其一',
    },
    {
        name: '无关（两个话题）',
        old: '我养了一只猫',
        next: '明天要去体检',
        want: ['add'],
        why: '包含度低，直接新建',
    },
    {
        name: '太短不判重',
        old: '好的',
        next: '好的呀',
        want: ['add'],
        why: '短于判重下限，合并等于丢语气',
    },
    {
        name: '空正文',
        old: '我养了一只猫',
        next: '   ，。  ',
        want: ['drop'],
        why: '没有内容不写库，也不占配额',
    },
];

for (const pair of PAIRS) {
    const { action, containment } = decide(pair.old, pair.next, pair.slotMatch);
    check(
        pair.want.includes(action),
        `${pair.name} → ${action}（包含度 ${containment.toFixed(2)}）`,
        `${pair.name}：期望 ${pair.want.join('/')}，实际 ${action}（包含度 ${containment.toFixed(2)}）——${pair.why}`,
    );
}

// ── 两条口径断言：包含度必须对称、同一对必须可复算 ───────────────────
const gramA = bigramsOf(normalizeForCompare('我养了一只猫'));
const gramB = bigramsOf(normalizeForCompare('我养了一只三岁的橘猫'));
check(
    containmentOf(gramA, gramB) === containmentOf(gramB, gramA),
    '包含度对称（同一对正着算与反着算一致）',
    `包含度不对称：${containmentOf(gramA, gramB)} / ${containmentOf(gramB, gramA)}`,
);
check(
    containmentOf(bigramsOf(''), gramA) === 0,
    '空集合参与计算返回 0（「没可比的东西」不等于「完全一样」）',
    '空集合被算成了非 0',
);
const twice = decide('我喜欢猫', '我讨厌猫').action;
const again = decide('我喜欢猫', '我讨厌猫').action;
check(twice === again, '同一对重复判定得到同一个结论（可回归）', `同一对两次判定不同：${twice} / ${again}`);

if (fail.length > 0) {
    console.error(`FAIL 判重样例集：${fail.length} 对不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 判重样例集门禁通过（${ok.length} 项断言，${PAIRS.length} 对样例）`);
process.exit(0);
