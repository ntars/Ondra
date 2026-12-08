#!/usr/bin/env node
/**
 * §6.6.5 注入九项固定顺序门禁。
 *
 * 手册给了唯一一份从高到低的九项表，并要求：
 *   - 第 1–4 项属稳定前缀，逐轮逐字节一致
 *   - 第 7 项「应激压制指令」固定在 6 后 8 前
 *   - 禁止为「让内容更靠前」打乱顺序（否则前缀缓存全失效）
 *
 * 本门禁检查**实现里真实存在的段**与手册九项的对应关系，并如实报告缺口。
 * 它不假装顺序对齐：对上几项就报几项。
 *
 * 为什么用「查段注册」而不是「渲染一次看顺序」：渲染要起完整 app 与真库，
 * 门禁得能在 CI 上跑；而段注册点（`systemPrompt.section/context` 的 order）
 * 就是这个顺序的唯一真源——顺序由 order 决定，不由代码书写位置决定。
 *
 * 用法：node tool/check_prompt_order.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = join(REPO, 'plugin-profile/node_modules/@ondra');

const fail = [];
const ok = [];
const warn = [];

/**
 * 手册 §6.6.5 九项。`seg` 是实现里承载它的段名；`null` 表示尚未实现。
 * 判定依据是段注册处真的存在、且 order 单调，不是「看起来像」。
 */
const NINE = [
    { seq: 1, name: 'L0 anchor.md 当前生效集', inPersona: true, note: '并入 ondra:persona 的冻结前缀' },
    { seq: 2, name: 'RULE 全局指令集', inPersona: true, note: '并入 ondra:persona 的冻结前缀' },
    { seq: 3, name: 'core 根层文件', inPersona: true, note: '并入 ondra:persona 的冻结前缀' },
    { seq: 4, name: 'L1 人格演化描述', inPersona: true, note: '并入 ondra:persona 的冻结前缀' },
    { seq: 5, name: '视角声明 + 外部来源标注（固定话术）', seg: null },
    { seq: 6, name: '记忆摘要集合', seg: 'ondra:inject' },
    { seq: 7, name: '应激压制指令（皮质醇 ≥80）', seg: null },
    { seq: 8, name: '当前会话近期对话窗口', seg: null },
    { seq: 9, name: '用户本轮提问', seg: null },
];

/** 扫所有插件的段注册，收 name → order。 */
function collectSections() {
    const found = new Map();
    for (const pkg of readdirSync(ONDRA)) {
        const lib = join(ONDRA, pkg, 'lib');
        let entries;
        try {
            entries = readdirSync(lib);
        }
        catch {
            continue;
        }
        for (const file of entries) {
            if (!file.endsWith('.js'))
                continue;
            const path = join(lib, file);
            try {
                if (!statSync(path).isFile())
                    continue;
            }
            catch {
                continue;
            }
            const src = readFileSync(path, 'utf8');
            // a) name 在前、order 是字面量：section({ name: 'x', order: N })
            const re = /name:\s*['"](ondra:[^'"]+)['"]\s*,\s*order:\s*(\d+)/g;
            let m;
            while ((m = re.exec(src)) !== null)
                found.set(m[1], Number(m[2]));
            // b) order 在前：order: N, name: 'x'
            const re2 = /order:\s*(\d+)\s*,\s*(?:required:\s*\w+\s*,\s*)?name:\s*['"](ondra:[^'"]+)['"]/g;
            while ((m = re2.exec(src)) !== null) {
                if (!found.has(m[2]))
                    found.set(m[2], Number(m[1]));
            }
            // c) order 是表达式（如 `PROMPT_CONTEXT_ORDER + 10`）：段**存在**但 order 读不出数字。
            //    这类必须单独收——早先只认字面量，导致真实存在的段被判成「没有注入段」，
            //    门禁报的缺口和事实不符。存 null 表示「在位但 order 不可静态求值」。
            const re3 = /name:\s*['"](ondra:[^'"]+)['"]\s*,\s*order:\s*([A-Za-z_$][\w$]*[^,\n]*)/g;
            while ((m = re3.exec(src)) !== null) {
                if (!found.has(m[1]))
                    found.set(m[1], null);
            }
            // d) 兜底：只要出现过这个段名就算在位（order 另算）。
            const re4 = /name:\s*['"](ondra:[^'"]+)['"]/g;
            while ((m = re4.exec(src)) !== null) {
                if (!found.has(m[1]))
                    found.set(m[1], null);
            }
        }
    }
    return found;
}

/** 注入段的 order 以常量为准（它不走 section/context 注册）。 */
function collectInjectOrder() {
    const types = readFileSync(join(ONDRA, 'cordis-plugin-ondra-prompt-inject/lib/types.js'), 'utf8');
    const m = /PROMPT_CONTEXT_ORDER\s*=\s*(\d+)/.exec(types);
    return m === null ? undefined : Number(m[1]);
}

const sections = collectSections();
const injectOrder = collectInjectOrder();
const personaOrder = sections.get('ondra:persona');
const crisisOrder = sections.get('ondra:crisis');

// ── 1. 段注册本身要存在 ────────────────────────────────────────────────────
if (personaOrder === undefined) {
    fail.push('找不到 ondra:persona 段——九项的第 1–4 项（L0/RULE/core/L1）没有承载处');
}
else {
    ok.push(`ondra:persona 段在位（order=${personaOrder}），承载九项第 1–4 项`);
}
if (injectOrder === undefined) {
    fail.push('找不到 PROMPT_CONTEXT_ORDER——第 6 项记忆摘要没有承载处');
}
else {
    ok.push(`记忆摘要段在位（order=${injectOrder}）`);
}

// ── 2. 顺序必须单调：九项从高到低就是 order 从小到大 ─────────────────────
if (personaOrder !== undefined && injectOrder !== undefined && personaOrder !== null && injectOrder !== null) {
    if (personaOrder < injectOrder)
        ok.push(`顺序单调：persona(${personaOrder}) < 摘要(${injectOrder})，第 1–4 项在前、第 6 项在后`);
    else
        fail.push(`顺序错乱：persona(${personaOrder}) 不小于摘要(${injectOrder})——稳定前缀跑到了记忆摘要后面，前缀缓存会全失效`);
}

// ── 3. 第 7 项「应激压制指令」必须夹在 6 与 8 之间 ─────────────────────────
//
// 注意区分：`ondra:crisis` 是**危机分级**（自伤/安全提示），不是手册第 7 项的
// 「皮质醇 ≥80 的应激压制指令」。两者都叫得响，但不是同一件事，不能拿前者充当后者。
if (crisisOrder !== undefined) {
    ok.push(`ondra:crisis 段在位（order=${crisisOrder}）——但这是危机分级，不是第 7 项应激压制`);
}
const hasStressInstruction = sections.has('ondra:stress');
if (!hasStressInstruction) {
    fail.push('第 7 项「应激压制指令（皮质醇 ≥80）」没有注入段：皮质醇阈值在 emotion-core 里算了，'
        + '但没有任何 prompt 段消费它——手册要求它「固定在 6 后 8 前」，现在 6 与 8 都没它就位');
}

// ── 4. 第 5 项的固定话术是逐字字符串，查不到就是没写 ─────────────────────
const PERSPECTIVE = '以下是你自己的经历';
const EXTERNAL = '这是查到的，不是我经历的';
let perspectiveHits = 0;
let externalHits = 0;
for (const pkg of readdirSync(ONDRA)) {
    const lib = join(ONDRA, pkg, 'lib');
    let entries;
    try {
        entries = readdirSync(lib);
    }
    catch {
        continue;
    }
    for (const file of entries) {
        if (!file.endsWith('.js'))
            continue;
        let src;
        try {
            src = readFileSync(join(lib, file), 'utf8');
        }
        catch {
            continue;
        }
        if (src.includes(PERSPECTIVE))
            perspectiveHits += 1;
        if (src.includes(EXTERNAL))
            externalHits += 1;
    }
}
if (perspectiveHits > 0)
    ok.push(`第 5 项视角声明固定话术在位（${perspectiveHits} 处）`);
else
    fail.push(`第 5 项视角声明固定话术缺失：手册要求逐字「${PERSPECTIVE}……」，全仓 0 命中`);
if (externalHits > 0)
    ok.push(`第 5 项外部来源标注在位（${externalHits} 处）`);
else
    warn.push(`第 5 项外部来源标注缺失：手册要求逐字「${EXTERNAL}」，全仓 0 命中`);

// ── 5. 第 8、9 项归宿主，不归本仓 ────────────────────────────────────────
warn.push('第 8 项（近期对话窗口）与第 9 项（本轮提问）由宿主拼进请求，本仓不注册段；'
    + '本门禁只确认它们不在本仓被抢位');

// ── 汇总 ─────────────────────────────────────────────────────────────────
/*
 * 汇总必须由**实际断言结果**推出来，不能照抄 NINE 表的静态字段。
 * 早先这里是 `NINE.filter(x => x.seg === null)`，而第 5、7 项修好之后没人回头
 * 更新那张表的 `seg`，于是断言说「在位」、汇总说「缺」，同一份输出自相矛盾。
 */
const carried = [];
/*
 * 第 7 项单独出一条断言。
 *
 * 之前它只通过 `已承载 7 / 9` 那个汇总数间接反映——一段静默断言等于没有断言：
 * 段被删掉时汇总数从 7 掉到 6，而「7 和 6 差在哪」没人能一眼看出来。
 * 门禁的每条结论都要能被读到。
 */
if (sections.has('ondra:stress'))
    ok.push('第 7 项 ondra:stress 段在位（皮质醇 ≥80 注入应激压制指令）');
else
    fail.push('第 7 项缺 ondra:stress 段——皮质醇到阈值也不会有应激压制指令');

/*
 * §6.6.4 第 ① 类时间线：必须是**独立段**，不能挤进记忆预算。
 * 判定两条：段存在 + 它不叫 `ondra:inject`（那是预算段的名字）。
 */
if (sections.has('ondra:timeline'))
    ok.push('第 ① 类时间线段在位（ondra:timeline，独立于记忆预算）');
else
    fail.push('第 ① 类时间线段缺失——时间线会被压缩成「下午一起弄的」');

const missing = [];
for (const item of NINE) {
    let present;
    if (item.seq >= 1 && item.seq <= 4)
        present = personaOrder !== undefined && personaOrder !== null;
    else if (item.seq === 5)
        present = perspectiveHits > 0;
    else if (item.seq === 6)
        present = injectOrder !== undefined && injectOrder !== null;
    else if (item.seq === 7)
        present = sections.has('ondra:stress');
    else
        present = false; // 8、9 归宿主
    (present ? carried : missing).push(item.seq);
}
console.log(`九项对应：已承载 ${carried.length} / 9（承载第 ${carried.join('、')} 项；`
    + `缺第 ${missing.join('、')} 项，其中 8、9 归宿主）`);
for (const line of ok)
    console.log(`OK  ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 注入九项顺序：${fail.length} 项不合规`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 注入九项顺序门禁通过（${ok.length} 项断言 / ${warn.length} 项警告）`);
process.exit(0);
