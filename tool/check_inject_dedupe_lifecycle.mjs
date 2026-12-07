#!/usr/bin/env node
/**
 * 注入去重生命周期门禁（手册 §9「消失就允许再给、点名跳过冷却」）。
 *
 * ## 这条门禁要证明的三件事
 *
 * 1. **说一次就够**：同一条记忆在同一会话第二轮 `begin()` 必须是 `nothing-new`，
 *    且正文必须为空串——「只推增量」不是「推一个只有标题的空段」。
 * 2. **消失就允许再给**：压缩之后账本作废，下一次 `begin()` 必须重新给出同一批记忆。
 *    这一条松了的坏法很隐蔽：压缩把它挤出上下文，账本却还说「已经给过了」，
 *    于是那条记忆从此永远不再进入上下文——不是忘了，是**再也想不起来**。
 * 3. **点名跳过冷却**：`resurface(ids)` 之后被点名的 id 必须能再次给出。
 *
 * 三条都用内存桩跑，不依赖宿主、不依赖模型、不落盘。
 *
 * 用法：node tool/check_inject_dedupe_lifecycle.mjs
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

const { Dedupe } = await import(`${ONDRA}/cordis-plugin-ondra-inject-dedupe/lib/service.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-inject-dedupe/lib/settings.js`);

/** 一批「记忆」，由桩决定这一轮还剩哪些没给过。 */
const POOL = [
    { id: 'mem:1', text: '她家在汕头金平区' },
    { id: 'mem:2', text: '她怕黑' },
];

let clock = Date.UTC(2026, 11, 7, 9, 0, 0);
let compactions = 0;
// `completeConfig()` 返回冻结对象；这里要能改 `enable` 验证旁路，所以拷一份可写的。
const settings = { ...completeConfig({}) };

const deps = {
    settings,
    now: () => clock,
    log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
    sources: {
        // O-036 装箱端口的桩：按 `seen` 过滤，把剩余的记忆拼成一段正文。
        inject: () => ({
            available: true,
            render: ({ seen }) => {
                const fresh = POOL.filter(item => !seen.has(item.id));
                return {
                    text: fresh.map(item => item.text).join('\n'),
                    plan: {
                        ids: fresh.map(item => item.id),
                        suppressed: [],
                        dropped: [],
                    },
                };
            },
        }),
        // O-033 对话统计的桩：只给 `compactions` 与 `conversations`。
        dialogue: () => ({
            stats: () => ({ compactions, conversations: 1 }),
        }),
    },
};

const dedupe = new Dedupe(deps);

// ── 1. 说一次就够 ──────────────────────────────────────────────────────
const round1 = dedupe.begin({ conversationId: 'c1', at: clock });
check(round1.state === 'fresh', '首轮 fresh（两条都该给）', `首轮 state=${round1.state}`);
check(round1.ids.length === 2, `首轮给出 2 条（实际 ${round1.ids.length}）`, `首轮只给了 ${round1.ids.length} 条`);
check(round1.text.includes('汕头'), '首轮正文带上记忆内容', '首轮正文是空的');
dedupe.commit(round1.batchId);

clock += 60_000;
const round2 = dedupe.begin({ conversationId: 'c1', at: clock });
check(round2.state === 'nothing-new', '第二轮 nothing-new（同一条不再给）', `第二轮 state=${round2.state}`);
check(round2.text === '', 'nothing-new 时正文是空串（不发只有标题的空段）', `nothing-new 时正文有 ${round2.text.length} 字`);
check(round2.ids.length === 0, 'nothing-new 时 ids 为空', `nothing-new 时给了 ${round2.ids.length} 个 id`);

// ── 2. 消失就允许再给 ──────────────────────────────────────────────────
compactions += 1;
clock += 60_000;
const round3 = dedupe.begin({ conversationId: 'c1', at: clock });
check(round3.state === 'fresh', '压缩之后重新 fresh（消失就该再给）', `压缩之后 state=${round3.state}`);
check(round3.ids.length === 2, '压缩之后两条都能再给', `压缩之后只给了 ${round3.ids.length} 条`);
check(round3.released === 'compaction', '本轮标出释放原因 compaction', `released=${round3.released}`);
dedupe.commit(round3.batchId);

clock += 60_000;
const round4 = dedupe.begin({ conversationId: 'c1', at: clock });
check(round4.state === 'nothing-new', '再下一轮又回到 nothing-new', `第四轮 state=${round4.state}`);

// ── 3. 点名跳过冷却 ────────────────────────────────────────────────────
const removed = dedupe.resurface(['mem:2'], 'c1');
check(removed === 1, `点名摘掉 1 条（实际 ${removed}）`, `点名摘掉 ${removed} 条`);
clock += 60_000;
const round5 = dedupe.begin({ conversationId: 'c1', at: clock });
check(round5.state === 'fresh', '点名之后 fresh', `点名之后 state=${round5.state}`);
check(round5.ids.length === 1 && round5.ids[0] === 'mem:2', '只给被点名的那条（其余仍去重）', `点名之后给的是 ${JSON.stringify(round5.ids)}`);

// ── 4. 未决批次不记账 ──────────────────────────────────────────────────
//
// 只 begin 不 commit = 那一轮没发出去（被取消、被沉默门拦住）。若这时就记账，
// 下一次 begin 会以为「已经说过」——而用户从未看到那句话。
clock += 60_000;
const discarded = dedupe.begin({ conversationId: 'c1', at: clock });
dedupe.discard(discarded.batchId);
clock += 60_000;
const again = dedupe.begin({ conversationId: 'c1', at: clock });
check(again.state === 'fresh', '作废的批次不记账（没发出去就不算说过）', `作废之后 state=${again.state}`);

// ── 5. 换会话等于换账本 ────────────────────────────────────────────────
const other = dedupe.begin({ conversationId: 'c2', at: clock });
check(other.state === 'fresh', '换会话重新给（账本按会话分开）', `新会话 state=${other.state}`);

// ── 6. 关掉开关就彻底放行 ──────────────────────────────────────────────
settings.enable = false;
const bypassed = dedupe.begin({ conversationId: 'c1', at: clock });
check(bypassed.state === 'bypassed', '关掉开关走 bypassed（调用方自己整块拼）', `关掉开关后 state=${bypassed.state}`);

if (fail.length > 0) {
    console.error(`FAIL 注入去重生命周期：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 注入去重生命周期门禁通过（${ok.length} 项断言）`);
process.exit(0);
