#!/usr/bin/env node
/**
 * `read_history`（G 窗口模型侧入口）门禁（手册 §10「3+1」的 +1 / §6.7.1）。
 *
 * ## 这条门禁防两件事
 *
 * 1. **写了但永远跑不到**：`RecallRepository.readHistory()` 早已写好五把锁，
 *    但此前注释称「本仓没有工具注册通道」——于是它没有调用者。本门禁查
 *    「index.js 真的把 read_history 工具注册给宿主、且工具真的转调 readHistory」。
 * 2. **挂工具时把锁绕过去了**：最容易犯的错是工具里直接 `core.listFacts` 翻库，
 *    五把锁（主锁/频率/范围/脱敏/审计）就全废了。本门禁断言工具**只调**
 *    `service.readHistory`，不出现 `listFacts` 之类直连。
 *
 * 用法：node tool/check_read_history_tool.mjs
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
const ONDRA = fileURLToPath(new URL('../plugin-profile/node_modules/@ondra', import.meta.url));
const fs = await import('node:fs');

const fail = [];
const ok = [];
const check = (label, cond, detail) => {
    if (cond) ok.push(label);
    else fail.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const RECALL = `${ONDRA}/cordis-plugin-ondra-memory-recall/lib`;
const toolMod = await import(pathToFileURL(`${RECALL}/history_tool.js`));
const { READ_HISTORY_TOOL, describeHistory, registerRecallHistoryTool } = toolMod;
const toolSource = fs.readFileSync(`${RECALL}/history_tool.js`, 'utf8');
const serviceSource = fs.readFileSync(`${RECALL}/service.js`, 'utf8');
const windowSource = fs.readFileSync(`${RECALL}/history-window.js`, 'utf8');
const indexSource = fs.readFileSync(`${RECALL}/index.js`, 'utf8');

// ── 1. readHistory 与五把锁都在 ─────────────────────────────────────────
check('RecallRepository.readHistory(request) 存在', /^\s+readHistory\(request\) \{/m.test(serviceSource));
check('createHistoryWindow 存在', /export function createHistoryWindow/.test(windowSource));
check('范围白名单只认 last / current', /SCOPES\s*=\s*Object\.freeze\(\['last',\s*'current'\]\)/.test(windowSource));
check('频率上限 3/小时、12/天', /HOURLY_CAP\s*=\s*3/.test(windowSource) && /DAILY_CAP\s*=\s*12/.test(windowSource));
check('脱敏函数在（先脱敏再截断）', /export function redactSensitive/.test(windowSource));
check('被拒也写审计', /function audit\(/.test(windowSource));

// ── 2. 工具绝不绕过锁：只转调 readHistory ─────────────────────────────
check('history_tool 调 service.readHistory', /service\.readHistory\(/.test(toolSource));
check('history_tool 不直连 core.listFacts（不绕锁）', !/\.listFacts\s*\(/.test(toolSource));
check('history_tool 不自己开窗口/改 enabled（不绕主锁）', !/createHistoryWindow|enabled\s*=/.test(toolSource));

// ── 3. 生产入口：index.js 注册了它 ─────────────────────────────────────
check('index.js 引用 history_tool.js', /from '\.\/history_tool\.js'/.test(indexSource));
check('index.js 在 apply 里调用 registerRecallHistoryTool', /registerRecallHistoryTool\(ctx, service, log\)/.test(indexSource));

// ── 4. 真跑一遍注册（假 ctx） ─────────────────────────────────────────
let captured = null;
const fakeCtx = {
    inject: (_deps, fn) => fn({ tools: { register: (def) => { captured = def; return () => undefined; } } }),
    get: () => undefined,
    effect: (fn) => fn(),
};
const fakeLog = { warn: () => undefined, info: () => undefined };
const registered = registerRecallHistoryTool(fakeCtx, { readHistory: () => ({ ok: false, reason: 'closed', scope: 'last', text: '这个窗口现在是关的', items: [], chars: 0 }) }, fakeLog);
check(`工具真的注册到宿主（名字 ${READ_HISTORY_TOOL}）`, registered === true && captured?.name === READ_HISTORY_TOOL, `registered=${registered} name=${captured?.name}`);
check('缺少 tools 服务时静默跳过（不抛）', (() => {
    try {
        return registerRecallHistoryTool({ inject: (_d, fn) => fn({ tools: undefined }), get: () => undefined, effect: (fn) => fn() }, {}, fakeLog) === false;
    }
    catch {
        return false;
    }
})());

// ── 5. 工具定义完整 ───────────────────────────────────────────────────
check('参数 scope 必填且枚举 last/current', captured?.parameters?.required?.includes('scope')
    && JSON.stringify(captured?.parameters?.properties?.scope?.enum) === JSON.stringify(['last', 'current']));
const outProps = Object.keys(captured?.output?.schema?.properties ?? {});
check(`输出含 ok/summary/text/itemCount/chars（实际 ${outProps.join(',')}）`,
    ['ok', 'summary', 'text', 'itemCount', 'chars'].every((k) => outProps.includes(k)));
check('output.render 是函数（宿主必填）', typeof captured?.output?.render === 'function');
check('工具描述写明用途（翻旧记录/之前说到哪）', typeof captured?.description === 'string' && /翻|之前|记录/.test(captured.description));

// ── 6. 行为：坏范围拒、关着的窗口逐字回、正常翻到条数 ─────────────────
const badScope = await captured.execute({ scope: 'everything' });
check('坏范围 → ok=false / bad-scope', badScope.ok === false && badScope.reason === 'bad-scope', JSON.stringify(badScope));

// 关着的窗口（默认）必须逐字回那一句，且 render 不重复正文
const closedTool = { ...captured };
{
    // 用真实 register 的 execute，但 service 换成一个「关着」的假服务：重新注册取回 def
    let def2 = null;
    registerRecallHistoryTool({ inject: (_d, fn) => fn({ tools: { register: (x) => { def2 = x; return () => undefined; } } }), get: () => undefined, effect: (fn) => fn() },
        { readHistory: () => ({ ok: false, reason: 'closed', scope: 'last', text: '这个窗口现在是关的', items: [], chars: 0 }) }, fakeLog);
    const r = await def2.execute({ scope: 'last' });
    check('主锁关着 → ok=false / closed', r.ok === false && r.reason === 'closed', JSON.stringify(r));
    check('关着时 summary 逐字是「这个窗口现在是关的」', r.summary === '这个窗口现在是关的', r.summary);
    const rendered = def2.output.render({ scope: 'last' }, r);
    check('关着时 render 不重复正文', rendered?.length === 1 && rendered[0]?.type === 'text' && rendered[0].text === '这个窗口现在是关的', rendered);
}

// 正常翻到 2 条
{
    let def3 = null;
    registerRecallHistoryTool({ inject: (_d, fn) => fn({ tools: { register: (x) => { def3 = x; return () => undefined; } } }), get: () => undefined, effect: (fn) => fn() },
        { readHistory: () => ({ ok: true, reason: null, scope: 'last', text: 'user：甲\nmodel：乙', items: [{ role: 'user', text: '甲' }, { role: 'model', text: '乙' }], chars: 12 }) }, fakeLog);
    const r = await def3.execute({ scope: 'last', limit: 20 });
    check('正常 → ok=true / itemCount=2 / summary 含条数', r.ok === true && r.itemCount === 2 && /翻到 2 条/.test(r.summary), JSON.stringify(r));
    check('readHistory 收到的是枚举化 scope', (() => {
        let seen = null;
        registerRecallHistoryTool({ inject: (_d, fn) => fn({ tools: { register: (x) => { x.execute({ scope: 'current' }); } } }), get: () => undefined, effect: (fn) => fn() },
            { readHistory: (req) => { seen = req; return { ok: true, items: [], chars: 0 }; } }, fakeLog);
        return seen?.scope === 'current';
    })());
}

// describeHistory 直接单测
check('describeHistory 关着 → 那句话', describeHistory({ ok: false, reason: 'closed' }) === '这个窗口现在是关的');
check('describeHistory 空段 → 没有记录', describeHistory({ ok: true, items: [], chars: 0 }) === '那一段没有记录');

if (fail.length > 0) {
    console.error(`FAIL read_history 工具门禁（${fail.length} 项不合规 / ${ok.length} 项通过）`);
    for (const line of fail) console.error(`  · ${line}`);
    process.exit(1);
}
console.log(`OK read_history 工具门禁通过（${ok.length} 项断言：注册到宿主、只转调 readHistory 不绕五把锁、关着逐字回、正常翻到条数）`);
