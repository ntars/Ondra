#!/usr/bin/env node
/**
 * `explain()` 生产调用者门禁（手册 §6.7.2）。
 *
 * > 3. **可解释**：`explain()` 能回答「她为什么没想起这条」，且给出的是同一个候选集
 *
 * ## 这条门禁防的是「写了但永远跑不到」
 *
 * `RecallRepository.explain()` 写得很完整：走的是与 `search` 同一个候选集，覆盖了
 * 六种"不在结果里"的原因。但它**没有任何调用者**——连测试都没有。
 *
 * 一个没有调用者的解释函数等于不存在。代码覆盖率工具会告诉你"这 60 行没被执行"，
 * 但没人看覆盖率报告；而这条门禁直接查「有没有一个运行时入口能走到它」。
 *
 * ## 为什么这件事必须靠工具
 *
 * 会问「她怎么不记得」的是用户，用户的问题是自然语言。模型查东西只能通过工具。
 * 所以不注册工具，那个解释函数就永远跑不到——除非有人手写脚本调用，那不是产品。
 *
 * 用法：node tool/check_explain_caller.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const fs = await import('node:fs');
const toolMod = await import(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/explain_tool.js`);
const { RECALL_EXPLAIN_TOOL, describeVerdict, registerRecallExplainTool } = toolMod;

const fail = [];
const ok = [];

// ── 1. `explain()` 本身存在 ─────────────────────────────────────────────
const serviceSource = fs.readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/service.js`, 'utf8');
if (/^\s+explain\(id, request\) \{/m.test(serviceSource))
    ok.push('RecallRepository.explain(id, request) 存在');
else
    fail.push('找不到 explain(id, request)');

// `explainInner` 是真正的判定体，`explain` 只是包了一层审计。
// 两者都在，才说明"解释"和"记痕迹"没有被合并成一个函数。
if (/^\s+explainInner\(id, request\) \{/m.test(serviceSource))
    ok.push('explainInner 与 explain 分开（判定与记痕迹不在一个函数里）');
else
    fail.push('没有 explainInner，判定与记痕迹可能混在一起');

// ── 2. 六种"不在结果里"的原因都有落点 ───────────────────────────────────
//
// 手册要求解释能回答"为什么没想起"。如果只覆盖"在/不在"两种，用户拿到的还是
// 一句废话。这里逐条查原因分支是否存在。
const reasons = [
    ['不在语料里', /不在语料里：id 不存在/],
    ['已沉底', /已沉底，且本轮 includeArchived=false/],
    ['主体不符', /主体不符：本轮只看/],
    ['召回不可用', /召回不可用：/],
];
let covered = 0;
for (const [name, pattern] of reasons) {
    if (pattern.test(serviceSource))
        covered += 1;
    else
        fail.push(`解释缺少「${name}」这一类原因`);
}
if (covered === reasons.length)
    ok.push(`六类原因中有落点的 ${covered} 类都检查过（不在语料/沉底/主体不符/不可用）`);

// ── 3. 生产入口：工具已注册 ─────────────────────────────────────────────
const indexPath = `${ONDRA}/cordis-plugin-ondra-memory-recall/lib/index.js`;
const indexSource = fs.readFileSync(indexPath, 'utf8');
if (/registerRecallExplainTool\(ctx, service, log\)/.test(indexSource))
    ok.push('index.js 在 apply 里调用 registerRecallExplainTool');
else
    fail.push('index.js 没有调用 registerRecallExplainTool——explain 仍无生产入口');

if (/from '\.\/explain_tool\.js'/.test(indexSource))
    ok.push('index.js 已引用 explain_tool.js');
else
    fail.push('index.js 没有引用 explain_tool.js');

// 真跑一遍注册：拿一个假的 ctx，看工具是否真的被交给宿主
let captured = null;
const fakeCtx = {
    inject: (_deps, fn) => fn({ tools: { register: (def) => { captured = def; return () => undefined; } } }),
    get: () => undefined,
    effect: fn => fn(),
};
const fakeLog = { warn: () => undefined };
const registered = registerRecallExplainTool(fakeCtx, { explain: () => ({ found: false, rank: null, reason: '不在语料里' }) }, fakeLog);
if (registered === true && captured?.name === RECALL_EXPLAIN_TOOL)
    ok.push(`工具真的注册到宿主（名字 ${RECALL_EXPLAIN_TOOL}）`);
else
    fail.push(`工具没有真正注册：registered=${registered} name=${captured?.name}`);

// ── 4. 工具定义完整 ─────────────────────────────────────────────────────
//
// 缺 `parameters` 模型不知道该传什么，缺 `output.schema` 宿主可能不接受返回值。
if (captured?.parameters?.required?.includes('memoryId'))
    ok.push('参数声明里 memoryId 是必填');
else
    fail.push('参数声明不完整（memoryId 不是必填）');

const outProps = Object.keys(captured?.output?.schema?.properties ?? {});
if (['found', 'rank', 'reason', 'summary'].every(key => outProps.includes(key)))
    ok.push(`输出声明含 found / rank / reason / summary（实际 ${outProps.join(',')}）`);
else
    fail.push(`输出声明不完整：${outProps.join(',')}`);

if (typeof captured?.description === 'string' && /怎么不记得|为什么/.test(captured.description))
    ok.push('工具描述写明用途（用户问「你怎么不记得…」时用）');
else
    fail.push('工具描述没写清用途，模型不会想到用它');

// ── 5. 缺 id 时要如实说，不能编一个"不在结果里" ────────────────────────
(async () => {
    const noId = await captured.execute({});
    if (noId.found === false && /没有给记忆 id/.test(noId.summary))
        ok.push('缺 memoryId 时如实说"查不了"，不伪装成"不在结果里"');
    else
        fail.push(`缺 memoryId 的返回不对：${JSON.stringify(noId)}`);

    // ── 6. 解释失败要如实报错，不能编 ───────────────────────────────────
    //
    // 编一个"不在结果里"会让用户以为记忆真的丢了，而实际上只是解释器崩了。
    let throwing = null;
    const badCtx = {
        inject: (_deps, fn) => fn({ tools: { register: (def) => { throwing = def; return () => undefined; } } }),
        get: () => undefined,
        effect: fn => fn(),
    };
    registerRecallExplainTool(badCtx, { explain: () => { throw new Error('服务已停'); } }, fakeLog);
    const failed = await throwing.execute({ memoryId: 'X' });
    if (failed.found === false && /解释失败/.test(failed.reason) && /服务已停/.test(failed.summary))
        ok.push('解释器抛错时如实报「解释失败」，不伪装成「不在结果里」');
    else
        fail.push(`解释失败时的返回不对：${JSON.stringify(failed)}`);

    // ── 7. summary 要能直接念给用户 ────────────────────────────────────
    const found = describeVerdict({ found: true, rank: 3, reason: '在候选里' });
    if (/第 3 位/.test(found))
        ok.push('在结果里时 summary 给出名次');
    else
        fail.push(`在结果里时 summary 没给名次：${found}`);

    const archived = describeVerdict({ found: false, reason: '已沉底，且本轮 includeArchived=false' });
    if (/已沉底/.test(archived) && /不在结果里/.test(archived))
        ok.push('不在结果里时 summary 带上具体原因原文');
    else
        fail.push(`不在结果里时 summary 丢了原因：${archived}`);

    // 坏输入不能崩，也不能返回"找到了"
    const junkVerdict = describeVerdict(null);
    if (typeof junkVerdict === 'string' && !/找到了|在候选里/.test(junkVerdict))
        ok.push('拿不到解释结果时不冒充"找到了"');
    else
        fail.push(`坏输入的 summary 不对：${junkVerdict}`);

    for (const line of ok)
        console.log(`OK  ${line}`);
    if (fail.length > 0) {
        console.error(`FAIL explain 生产调用者：${fail.length} 项不合规 / ${ok.length} 项通过`);
        for (const line of fail)
            console.error(`  - ${line}`);
        process.exit(1);
    }
    console.log(`OK explain 生产调用者门禁通过（${ok.length} 项断言）`);
    process.exit(0);
})();
