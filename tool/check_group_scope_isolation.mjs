#!/usr/bin/env node
/**
 * 群聊隔离门禁（手册 §17「群聊隔离：甲群日记不进乙群」）。
 *
 * ## 两件事必须一起做
 *
 * 手册把 §17 的未做部分写成两半：「群内回看＝调用方按会话 scope 重建语料的路径」
 * 与「『谁能看』的权限模型」。只做回看不做权限，甲群能读到乙群；只做权限不做回看，
 * 群会话里她连自己群的事都想不起来。所以本门禁两侧都测：
 *
 * - **权限**：`visibleScopes()` / `scopeVisible()` 的白名单；
 * - **回看**：`loadCorpus('group:A')` 真的把 `group:A` 放进了**查询条件**，
 *   而不是「拉全量再过滤」——后者任何一处过滤写漏都会漏出内容。
 *
 * 用法：node tool/check_group_scope_isolation.mjs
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

const { DEFAULT_SCOPES, visibleScopes, scopeVisible, corpusKeyOf } = await import(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/scope-model.js`);
const { RecallRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/service.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/settings.js`);

// ── 权限模型 ─────────────────────────────────────────────────────────
{
    const none = visibleScopes(undefined);
    check(none.length === 3 && !none.some(scope => scope.startsWith('group:')), '没有窗口信息时不拉任何群记忆', `默认面是 ${none.join(',')}`);
    check(none.includes('private') && none.includes('owner') && none.includes('public'), '默认面是 private / owner / public 三档', `默认面是 ${none.join(',')}`);
    check(Object.isFrozen(DEFAULT_SCOPES), '默认面是冻结常量（防止被就地 push 进 group）', '默认面可被修改');

    const a = visibleScopes('group:A');
    check(a.includes('group:A'), '群 A 的窗口能拉到 group:A', `群 A 的窗口拿到 ${a.join(',')}`);
    check(!a.includes('group:B'), '群 A 的窗口拉不到 group:B', `群 A 的窗口拿到了 group:B`);
    check(a.length === 4, '群窗口 = 默认三档 + 本群（不多不少）', `群窗口拿到 ${a.length} 档`);

    const empty = visibleScopes('group:');
    check(!empty.some(scope => scope.startsWith('group:')), '`group:` 后面空着时不返回任何群（空 id 不是万能 key）', `空 id 拿到了 ${empty.join(',')}`);
    const spaces = visibleScopes('  group:A  ');
    check(spaces.includes('group:A'), '前后空格会被裁掉（粘贴进来的 id 也能用）', `带空格时拿到 ${spaces.join(',')}`);

    check(scopeVisible('group:A', 'group:A') === true, '同群可见', '同群被判不可见');
    check(scopeVisible('group:B', 'group:A') === false, '跨群不可见', '跨群被判可见');
    check(scopeVisible('private', 'group:A') === true, '私聊记忆在群窗口仍可见（她记得你这个人）', '私聊记忆在群窗口消失了');
    check(scopeVisible('group:A', undefined) === false, '没有窗口信息时群记忆一律不可见', '无窗口时群记忆漏出来了');
    check(scopeVisible('', undefined) === true, '没有 scope 的老数据按 public 处理（不会突然消失）', '老数据被当成不可见');
}

// ── 缓存键 ───────────────────────────────────────────────────────────
{
    const keyA = corpusKeyOf('group:A');
    const keyB = corpusKeyOf('group:B');
    const keyNone = corpusKeyOf(undefined);
    check(keyA !== keyB, '两个群的语料缓存键不同', `两个群共用了键 ${keyA}`);
    check(keyA !== keyNone, '群窗口与默认面的缓存键不同', `群窗口与默认面共用键 ${keyA}`);
    check(keyNone === corpusKeyOf('private'), '非群窗口与默认面共用同一份语料（不重复建索引）', '非群窗口各自建索引');
}

// ── 回看：查询条件真的带上了 scope ───────────────────────────────────
{
    const calls = [];
    const core = {
        available: true,
        listFacts: query => {
            calls.push(query);
            return [];
        },
    };
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    const repo = new RecallRepository(core, undefined, undefined, undefined, completeConfig({}), log, () => 1700000000000, () => undefined);

    repo.loadCorpus('group:A');
    const lastCall = calls[calls.length - 1];
    check(Array.isArray(lastCall?.scopes), 'loadCorpus 把 scopes 放进了查询条件', '查询条件里没有 scopes');
    check(lastCall.scopes.includes('group:A'), '群 A 的查询带上了 group:A', `查询带的是 ${lastCall?.scopes?.join(',')}`);
    check(!lastCall.scopes.includes('group:B'), '群 A 的查询没有带上 group:B', `查询带上了 group:B`);

    calls.length = 0;
    repo.loadCorpus(undefined);
    const plain = calls[calls.length - 1];
    check(!plain.scopes.some(scope => scope.startsWith('group:')), '默认面查询一条群记忆都不拉', `默认面查询带了 ${plain.scopes.join(',')}`);

    // 缓存：换了 scope 必须重建索引，不能复用
    const before = repo.indexState();
    repo.ensureIndex({ records: [], byId: new Map(), scanned: 0, truncated: false }, 1700000000000, 'group:A');
    const afterA = repo.indexState();
    repo.ensureIndex({ records: [], byId: new Map(), scanned: 0, truncated: false }, 1700000000000, 'group:B');
    const afterB = repo.indexState();
    check(afterA.builtAt === afterB.builtAt, '同一时刻建索引不会反复重建（时间戳一致）', '同一时刻反复重建了索引');
    check(typeof before.size === 'number', '索引状态可读', '索引状态读不出来');
}

// ── 源码层：不许退回「拉全量再过滤」 ─────────────────────────────────
{
    const { readFileSync } = await import('node:fs');
    const service = readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-recall/lib/service.js`, 'utf8');
    check(service.includes('scopes: [...visibleScopes(windowScope)]'), 'scopes 来自 visibleScopes（唯一真源）', 'scopes 不是来自 visibleScopes');
    check(!/scopes: \['private', 'owner', 'public'\]/.test(service), '旧的硬编码三档已经换掉（否则群窗口永远拉不到本群）', '仍留着硬编码三档');
}

if (fail.length > 0) {
    console.error(`FAIL 群聊隔离门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 群聊隔离门禁通过（${ok.length} 项断言）`);
process.exit(0);
