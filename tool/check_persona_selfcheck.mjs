#!/usr/bin/env node
/**
 * 人设包自检门禁（手册 §6.2.2）。
 *
 * > 校验：缺槽 → `missing slot`；命中禁词 → `forbidden token`；槽超长 → `{槽} too long`。
 * > **这是「人格被改坏时能被发现」的唯一机制**——没有它，人设被截断/替换/翻译成英文
 * > 都不会报错，只表现为「她说话怪怪的」。
 *
 * ## 为什么这条门禁的断言要"造坏样本"
 *
 * 自检代码全部写对、编译通过、在所有合法人设包上返回 ok —— 这只能证明它不会误报。
 * 真正的价值在于**人设坏掉时它会不会响**。人设坏掉的三种形态都很安静：
 * 被截断、被替换、被翻译成英文。三种都不抛异常，输出还通顺。
 *
 * 所以下面每一条断言都是「先造一个坏包，看它报不报、报得准不准」：
 * 缺哪个槽要说出哪个槽，含哪个禁词要说出哪个词，超长的槽要说 `{槽} too long`
 * 而不是笼统的「校验失败」。只说"不通过"的校验等于没校验——改的时候还得通读全文。
 *
 * 用法：node tool/check_persona_selfcheck.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const { runSelfcheck, describeSelfcheck, SELFCHECK_KEYS } =
    await import(`${ONDRA}/cordis-plugin-ondra-persona-core/lib/selfcheck.js`);

const fail = [];
const ok = [];

/** 一份健康的六槽人设。 */
const goodSlots = () => ({
    identity: '我叫空谷，你可以叫我小谷。我不解释，只说短的。',
    voice: '短句，不解释。句末常不带标点。',
    drive: '想被记住。',
    scene: '日常对话。',
    format: '口语，不超过三句。',
    selfcheck: '发出前问五句。',
});

// ── 1. 四个键名与手册一致 ───────────────────────────────────────────────
const EXPECTED_KEYS = ['must_contain', 'must_not_contain', 'max_chars', 'tone_markers'];
if (SELFCHECK_KEYS.join(',') === EXPECTED_KEYS.join(','))
    ok.push(`selfcheck 四个键与手册一致：${SELFCHECK_KEYS.join(' / ')}`);
else
    fail.push(`selfcheck 键名不对：${JSON.stringify(SELFCHECK_KEYS)}`);

// ── 2. 健康包必须通过（不误报是前提） ───────────────────────────────────
const healthy = runSelfcheck({ slots: goodSlots() });
if (healthy.ok === true)
    ok.push('健康包通过（不误报）');
else
    fail.push(`健康包被误判：${healthy.issues.map(item => item.detail).join('；')}`);

// ── 3. 缺槽 → `missing slot`，且说出是哪个槽 ────────────────────────────
const missingVoice = runSelfcheck({ slots: { ...goodSlots(), voice: '' } });
const missingIssue = missingVoice.issues.find(item => item.code === 'missing slot');
if (missingIssue?.slot === 'voice')
    ok.push('缺槽报 `missing slot` 并指明 voice');
else
    fail.push(`缺槽报错不对：${JSON.stringify(missingVoice.issues)}`);

// 空字符串与纯空白都算缺——"写了但没内容"和"没写"对她是一样的
const blankSlots = goodSlots();
blankSlots.drive = '   \n  ';
if (runSelfcheck({ slots: blankSlots }).issues.some(item => item.code === 'missing slot' && item.slot === 'drive'))
    ok.push('纯空白槽也算缺（不因"有内容"放过）');
else
    fail.push('纯空白槽没有被判为缺');

// `selfcheck` 槽本身不在必查范围：它是校验输入不是人格内容
const noSelfcheckSlot = goodSlots();
delete noSelfcheckSlot.selfcheck;
if (runSelfcheck({ slots: noSelfcheckSlot }).ok === true)
    ok.push('缺 selfcheck 槽不算 missing slot（它是校验输入，不是人格内容）');
else
    fail.push('缺 selfcheck 槽被误判为 missing slot');

// ── 4. 禁词 → `forbidden token`，且说出是哪个词、哪个槽 ─────────────────
const withTaboo = goodSlots();
withTaboo.identity = '作为一个AI助手，我叫空谷。';
const tabooResult = runSelfcheck({
    slots: withTaboo,
    selfcheck: { must_not_contain: ['作为一个AI', 'assistant', '语言模型'] },
});
const tabooIssue = tabooResult.issues.find(item => item.code === 'forbidden token');
if (tabooIssue?.token === '作为一个AI' && tabooIssue.slot === 'identity')
    ok.push('禁词报 `forbidden token` 并指明词与槽（作为一个AI @ identity）');
else
    fail.push(`禁词报错不对：${JSON.stringify(tabooResult.issues)}`);

// 大小写不敏感：`Assistant` / `ASSISTANT` 一样是在说自己是模型
const upper = goodSlots();
upper.voice = 'I am an ASSISTANT.';
const upperResult = runSelfcheck({ slots: upper, selfcheck: { must_not_contain: ['assistant'] } });
if (upperResult.issues.some(item => item.code === 'forbidden token'))
    ok.push('禁词大小写不敏感（ASSISTANT 也抓）');
else
    fail.push('大写 ASSISTANT 漏掉了');

// 翻译成英文是最隐蔽的坏法：中文锚点必须抓得住
const translated = goodSlots();
translated.identity = 'I am Konggu, an empty valley spirit.';
translated.voice = 'Short sentences, no explanation.';
const translatedResult = runSelfcheck({
    slots: translated,
    selfcheck: { must_contain: ['我', '你'] },
});
if (translatedResult.ok === false)
    ok.push('整包被翻译成英文能被发现（必含中文锚点丢了）');
else
    fail.push('整包翻成英文却通过了——这正是手册点名的最隐蔽坏法');

// ── 5. 槽超长 → `{槽} too long` ─────────────────────────────────────────
const longIdentity = goodSlots();
longIdentity.identity = '字'.repeat(900);
const longResult = runSelfcheck({ slots: longIdentity, selfcheck: { max_chars: { identity: 800, voice: 600 } } });
const longIssue = longResult.issues.find(item => item.code === 'too long');
if (longIssue?.slot === 'identity' && /identity too long/.test(longIssue.detail))
    ok.push('超长报 `identity too long` 并给出实际字数与上限');
else
    fail.push(`超长报错不对：${JSON.stringify(longResult.issues)}`);

// 正好等于上限不算超
const exactly = goodSlots();
exactly.identity = '字'.repeat(800);
if (runSelfcheck({ slots: exactly, selfcheck: { max_chars: { identity: 800 } } }).issues.length === 0)
    ok.push('正好等于上限不报超长');
else
    fail.push('正好 800 字被报超长');

// ── 6. 未知键要能被看见 ─────────────────────────────────────────────────
//
// 写了不生效的检查项比没写更糟：运维以为有保护，实际上那一项从来没跑过。
const unknown = runSelfcheck({ slots: goodSlots(), selfcheck: { must_contain_all: ['我'] } });
if (unknown.unknownKeys.includes('must_contain_all'))
    ok.push('未知 selfcheck 键被列出（写了不生效的检查项能被发现）');
else
    fail.push(`未知键没被列出：${JSON.stringify(unknown.unknownKeys)}`);

// ── 7. 空 selfcheck 不等于不检查结构 ────────────────────────────────────
//
// 没写 selfcheck 的包仍然要查缺槽：结构完整性是包的硬要求，不是可选项。
const noSelfcheck = goodSlots();
delete noSelfcheck.drive;
if (runSelfcheck({ slots: noSelfcheck }).issues.some(item => item.code === 'missing slot'))
    ok.push('没写 selfcheck 时仍查缺槽（结构完整性不是可选项）');
else
    fail.push('没写 selfcheck 就不查结构了');

// ── 8. 描述要能直接读 ───────────────────────────────────────────────────
const described = describeSelfcheck(missingVoice);
if (/不通过/.test(described) && /voice/.test(described))
    ok.push('日志一句话说清哪一项不对');
else
    fail.push(`日志不可读：${described}`);

if (describeSelfcheck({ ok: true, issues: [] }) === 'selfcheck 通过')
    ok.push('通过时日志是干净的一句');
else
    fail.push('通过时日志不干净');

// ── 9. 三种坏法都要响，且不能只响一种 ───────────────────────────────────
//
// 这一条是总和断言：如果哪天有人把某一类判断删了，前面单独的分支断言可能因为
// 数据巧合还在过，这一条会立刻失败。
const threeKinds = [
    ['截断', { ...goodSlots(), drive: '' }],
    ['替换', { ...goodSlots(), identity: '我是一个语言模型。' }],
    ['英译', { ...goodSlots(), identity: 'I am Konggu.', voice: 'Short.' }],
];
const config = {
    must_contain: ['我', '你'],
    must_not_contain: ['语言模型'],
    max_chars: { identity: 800 },
};
let silent = 0;
for (const [name, slots] of threeKinds) {
    if (runSelfcheck({ slots, selfcheck: config }).ok === true) {
        silent += 1;
        fail.push(`「${name}」这种坏法自检没响`);
    }
}
if (silent === 0)
    ok.push(`三种坏法（截断/替换/英译）全部能发现（${threeKinds.length}/${threeKinds.length}）`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 人设包自检：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 人设包自检门禁通过（${ok.length} 项断言）`);
process.exit(0);
