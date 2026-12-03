#!/usr/bin/env node
/**
 * 存储三级降级链门禁（手册 §6.2）。
 *
 * > `ondra-store-sqlite` ?? `ondra-store-memory` ?? `ondra-store-json`
 * > 取不到上一级就往下一级找，**不返回半残对象**。体检时先确认当前在哪一级：
 * > 一级都没有 → 所有写入丢失且不报错。
 *
 * ## 为什么要有这条门禁
 *
 * 三个 store 的服务键在实现里都注册了，但**没有任何一处按这个顺序挑过**——
 * 每个消费者自己写「拿不到 sqlite 就用别的」或者干脆不降级。缺一条的地方
 * 不会报错：插件注册成「不可用」，日志看起来像「存储没装」，实际是挑的时候
 * 拿到了一个缺方法的对象。
 *
 * 本门禁盯三件事：
 * 1. 顺序是 sqlite → memory → json，不能换（换了就等于把内存当主存）；
 * 2. **半残对象必须被跳过**，而不是返回给调用方去炸在 `insert` 里；
 * 3. 「一级都没有」要能被调用方看见——`store` 是 `null` 而不是 `undefined`，
 *    日志级别是 error。手册原话是「所有写入丢失**且不报错**」，这种状态最怕静默。
 *
 * 用法：node tool/check_store_chain.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const { selectStore, missingMethods, describeSelection, STORE_CHAIN } =
    await import(`${ONDRA}/cordis-plugin-ondra-boot-settle/lib/select.js`);

const fail = [];
const ok = [];

/** 一个完整端口：六个共性方法都在。 */
const complete = () => ({
    insert() {}, upsert() {}, update() {}, get() {}, select() {}, count() {},
});
/** 半残：只有两个方法。 */
const crippled = () => ({ insert() {}, get() {} });

// ── 1. 降级链顺序 ───────────────────────────────────────────────────────
const EXPECTED = ['ondra-store-sqlite', 'ondra-store-memory', 'ondra-store-json'];
if (Array.isArray(STORE_CHAIN) && STORE_CHAIN.join(',') === EXPECTED.join(','))
    ok.push(`降级链顺序：${STORE_CHAIN.join(' ?? ')}`);
else
    fail.push(`降级链顺序不对：${JSON.stringify(STORE_CHAIN)}，应为 ${EXPECTED.join(' ?? ')}`);

// ── 2. 命中：上一级完整就用上一级 ───────────────────────────────────────
if (selectStore(n => (n === 'ondra-store-sqlite' ? complete() : undefined)).level === 'sqlite')
    ok.push('sqlite 可用时命中 sqlite（不无故降级）');
else
    fail.push('sqlite 完整可用却没有命中 sqlite');

// ── 3. 半残必须跳过，而不是返回 ─────────────────────────────────────────
//
// 这是本门禁的核心。返回半残对象的后果不是立刻报错，而是几十行之后在某个
// `insert` 里抛 "not a function"，错误位置离根因很远。
const halfCase = selectStore(n => (n === 'ondra-store-sqlite' ? crippled() : n === 'ondra-store-memory' ? complete() : undefined));
if (halfCase.level === 'memory')
    ok.push('sqlite 半残 → 降到 memory');
else
    fail.push(`sqlite 半残时落到 ${halfCase.level}，应降到 memory`);

const halfReason = (halfCase.skipped.find(item => item.name === 'ondra-store-sqlite')?.reason ?? '');
if (/半残/.test(halfReason) && /upsert/.test(halfReason))
    ok.push(`跳过半残时说明缺了哪些方法：${halfReason}`);
else
    fail.push(`跳过半残的理由不清楚：${JSON.stringify(halfCase.skipped)}`);

// 缺一个方法也算半残——不能因为「大部分都在」就放过去。
const oneMissing = { ...complete() };
delete oneMissing.count;
if (missingMethods(oneMissing).join(',') === 'count')
    ok.push('缺一个方法就判半残（不因「大部分都在」放过）');
else
    fail.push(`缺 count 时 missingMethods 返回 ${JSON.stringify(missingMethods(oneMissing))}`);

// ── 4. 全都没有：null + error，不能静默 ──────────────────────────────────
const noneCase = selectStore(() => undefined);
if (noneCase.level === 'none' && noneCase.store === null)
    ok.push('一级都没有时 level=none 且 store 是 null（不是 undefined）');
else
    fail.push(`全无时返回 ${noneCase.level} / store=${String(noneCase.store)}`);

const described = describeSelection(noneCase);
if (described.level === 'error' && /丢失/.test(described.text))
    ok.push('一级都没有时日志级别是 error 且写明「写入会丢失」');
else
    fail.push(`全无时的日志是 ${described.level} / ${described.text}`);

// ── 5. 取服务本身抛错不能把启动带崩 ─────────────────────────────────────
//
// 降级链存在的意义就是「上一级不健康时还能活」。如果 getter 抛错就往外冒，
// 那这条链在最需要它的时候恰好不工作。
let threw = false;
let throwCase;
try {
    throwCase = selectStore(n => {
        if (n === 'ondra-store-sqlite')
            throw new Error('boom');
        return n === 'ondra-store-json' ? complete() : undefined;
    });
}
catch {
    threw = true;
}
if (!threw && throwCase.level === 'json')
    ok.push('上一级 getter 抛错时降级到下一级，未把启动带崩');
else
    fail.push(`getter 抛错时${threw ? '异常外冒' : `落到 ${throwCase?.level}`}`);

// ── 6. 非法输入：给 none 而不是抛错 ─────────────────────────────────────
let junkThrew = false;
try {
    selectStore(undefined);
}
catch {
    junkThrew = true;
}
if (!junkThrew && selectStore(undefined).level === 'none')
    ok.push('取服务函数不合法时给 none，不抛错');
else
    fail.push('取服务函数不合法时抛错或未给 none');

// ── 7. 降级本身要能被看见 ───────────────────────────────────────────────
//
// 落在 memory 上跑得好好的，日志里如果只有一行 info，没人会注意到
// 「这台机器其实没有持久化」。
const downCase = selectStore(n => (n === 'ondra-store-memory' ? complete() : undefined));
const downDescribed = describeSelection(downCase);
if (downDescribed.level === 'warn')
    ok.push('降级到 memory/json 时日志是 warn 而不是 info');
else
    fail.push(`降级时日志级别是 ${downDescribed.level}，应为 warn`);

if (describeSelection(selectStore(n => (n === 'ondra-store-sqlite' ? complete() : undefined))).level === 'info')
    ok.push('命中 sqlite 时日志是 info（不制造噪声）');
else
    fail.push('命中 sqlite 时日志不是 info');

// ── 8. 真的接进启动路径 ─────────────────────────────────────────────────
//
// 选择器写得再对，没人调用就等于没有。这一条查的是「有没有消费者」。
const { readFileSync } = await import('node:fs');
const bootSource = readFileSync(`${ONDRA}/cordis-plugin-ondra-boot-settle/lib/index.js`, 'utf8');
if (/selectStore\(name => ctx\.get\(name\)\)/.test(bootSource))
    ok.push('boot-settle 在启动路径上真的调用了 selectStore');
else
    fail.push('boot-settle 没有调用 selectStore——降级链无人使用');

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 存储降级链：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 存储降级链门禁通过（${ok.length} 项断言）`);
process.exit(0);
