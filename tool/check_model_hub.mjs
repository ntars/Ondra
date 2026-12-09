#!/usr/bin/env node
/**
 * Magpie 总入口门禁（手册 §17.5.2 / §17.10 P2 第一步）。
 *
 * ## 必须先说清的真实冲突：手册接口 ≠ 源码接口
 *
 * 手册写「对外契约与旧网关同名，保证 7 个消费者零逻辑改动」，列的是
 * `resolve / complete(req,onDelta) / probe / stats / providersOf / statOf`。
 * 但源码事实（`plugin-profile/node_modules/@ondra/cordis-plugin-ondra-llm-gateway/lib/service.js`
 * 第 60–145 行）是：7 个消费者实际调 `stream(request, trace)`（async generator，
 * chunk 为 `type:'text-delta'|'reasoning-delta'|'usage'|'finish'`）和
 * `complete(request)`（返回 `{text, reasoning, usage, sourceId, attempts, finishKind}`）。
 * 两边同名不同形。所以新服务**同时**提供两套：手册字段与旧网关字段都返回，
 * `resolve()` 的分支对象保留旧 `sourceId` 语义。下面有专门断言锁住这件事。
 *
 * 本门禁全部用假分支 + 假 fetch + 假 picker + 假时钟，不联网、不碰真实端口。
 * 用法：node tool/check_model_hub.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';
const BASE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-magpie/', import.meta.url);
const { apply, MagpieService, SERVICE_KEY, ENDPOINT_STATE_KEY, completeConfig } = await import(new URL('lib/index.js', BASE));

const ok = [];
const fail = [];
const check = (name, condition, detail = '') => {
    if (condition)
        ok.push(name);
    else
        fail.push(`${name}${detail ? `：${detail}` : ''}`);
};
const eq = (name, actual, expected) => check(name, Object.is(actual, expected), `实测 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
async function rejects(name, fn, verify = () => true) {
    try {
        await fn();
    }
    catch (error) {
        const good = verify(error);
        check(name, good, good ? '' : `错误形状不对：${error?.code ?? ''}/${error?.reason ?? error?.message}`);
        return;
    }
    check(name, false, '期望抛错，实际成功');
}
const silent = { info() { }, warn() { }, error() { } };
const REQ = { messages: [{ role: 'user', content: '你好' }] };

/** 假分支：可配置可用性、probe 延迟、失败次数与用量。 */
function branch(key, options = {}) {
    let calls = 0;
    let probes = 0;
    const impl = {
        key,
        available: options.available ?? true,
        capabilities: options.capabilities ?? ['chat'],
        failRemaining: options.failRemaining ?? 0,
        async probe() {
            probes += 1;
            return {
                ok: impl.available,
                ms: options.ms ?? 1,
                models: options.models ?? [`${key}-model`],
                reason: impl.available ? undefined : `${key}-down`,
            };
        },
        async complete(request, onDelta) {
            calls += 1;
            if (impl.failRemaining > 0) {
                impl.failRemaining -= 1;
                throw new Error(`${key}-boom`);
            }
            const text = options.text ?? `${key}-ok`;
            onDelta?.(text);
            return {
                text,
                reasoning: options.reasoning ?? '',
                usage: { inputTokens: options.tokensIn ?? 3, outputTokens: options.tokensOut ?? 5 },
                model: options.model ?? `${key}-model`,
                ms: 1,
            };
        },
        get calls() { return calls; },
        get probes() { return probes; },
    };
    return impl;
}
/** 假 ctx：Cordis 的 get/provide/set/effect/logger 四件套。 */
function makeCtx(services = {}, logs = []) {
    const map = new Map(Object.entries(services));
    let picks = 0;
    return {
        map,
        logs,
        get picks() { return picks; },
        get(key) { return map.get(key); },
        provide(key, value) { map.set(key, value); return () => map.delete(key); },
        set(key, value) { map.set(key, value); },
        effect(fn) { return fn(); },
        logger(label) {
            const emit = level => (...args) => logs.push({ level, label, text: format(...args) });
            return { info: emit('info'), warn: emit('warn'), error: emit('error') };
        },
        markPick() { picks += 1; },
    };
}
/** 直接造服务（跳过 apply），用于选路/统计/兼容 asserted 的纯逻辑用例。 */
function newService(config = {}, services = {}, extra = {}) {
    let clock = 1000;
    const nowFn = extra.now ?? (() => clock);
    return {
        svc: new MagpieService({
            settings: completeConfig(config).config,
            log: extra.log ?? silent,
            now: nowFn,
            getBranch: key => services[key] ?? services[`magpie-${key}`],
            portPicker: () => extra.picker,
            fetchImpl: extra.fetchImpl,
            apiKeyOf: extra.apiKeyOf ?? (() => 'ondra-local'),
        }),
        advance(ms) { clock += ms; },
    };
}
function fakeFetch(handler) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url, init });
        return handler(url, init);
    };
    fn.calls = calls;
    return fn;
}
function jsonResponse(data, status = 200) {
    return {
        ok: status < 400,
        status,
        json: async () => data,
        text: async () => JSON.stringify(data),
    };
}

// ── 1. 静态与配置默认值 ─────────────────────────────────────────────────
const pkg = JSON.parse(fs.readFileSync(new URL('package.json', BASE), 'utf8'));
eq('插件包名与目录一致', pkg.name, '@ondra/cordis-plugin-ondra-magpie');
eq('服务键唯一定义 magpie', SERVICE_KEY, 'magpie');
eq('只读端点状态键 magpieendpoint', ENDPOINT_STATE_KEY, 'magpieendpoint');
const gateSource = fs.readFileSync(new URL(import.meta.url), 'utf8');
check('文件头记录了手册与源码接口冲突', gateSource.includes('stream(request, trace)')
    && gateSource.includes("type:'text-delta'") && gateSource.includes('sourceId')
    && gateSource.includes('7 个消费者'));
const files = [];
(function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = new URL(`${entry.name}${entry.isDirectory() ? '/' : ''}`, dir);
        if (entry.isDirectory())
            walk(full);
        else
            files.push(full);
    }
})(new URL('lib/', BASE));
check('B1：不建 ui / locale / dart', !files.some(file => /\/(ui|locale)\//.test(file.pathname) || file.pathname.endsWith('.dart')));
check('B3：不 import 其它插件内部模块', !files.some(file => /from\s+['"][^'"]*cordis-plugin-/.test(fs.readFileSync(file, 'utf8'))));

const defaults = completeConfig(undefined).config;
check('配置默认值（mode/mode 相关超时/优先级/默认端口 3425）',
    defaults.mode === 'auto' && defaults.externalBaseUrl === 'http://127.0.0.1:3425/v1'
    // 默认端口 = 装配值 3425（不是手册写的 0）：见 settings.js DEFAULT_LISTEN_PORT 的注释。
    && defaults.listenPort === 3425 && defaults.apiKeyEnv === 'MAGPIE_API_KEY'
    && defaults.firstTokenTimeoutMs === 120000 && defaults.idleTimeoutMs === 30000
    && defaults.maxAttempts === 2 && defaults.allowFallback === true
    && defaults.cooldownMs === 60000
    && defaults.priority.llamacpp === 30 && defaults.priority.ofm === 20 && defaults.priority.external === 10,
    JSON.stringify(defaults));
const badConfig = completeConfig({
    mode: 'wat', listenPort: -1, apiKeyEnv: '1bad', maxAttempts: 99,
    firstTokenTimeoutMs: 0, priority: { llamacpp: 'x', ofm: 5 },
});
eq('非法值逐字段回退并报条数', badConfig.fallbackCount, 6);
check('回退后仍是可用的完整配置', badConfig.config.mode === 'auto'
    && badConfig.config.maxAttempts === 2 && badConfig.config.priority.llamacpp === 30
    && badConfig.config.priority.ofm === 5, JSON.stringify(badConfig.config));

// ── 2. apply：占位密钥 / 日志 / 端口状态 / auto 跳过 external ────────────
const env = {};
const logs = [];
const freeCalls = [];
const picker = {
    pick() { return { ok: true, picked: { port: 41837 } }; },
    async isFree(port) { freeCalls.push(port); return true; },
};
const llm = branch('llamacpp', { ms: 1 });
const ofm = branch('ofm', { ms: 2 });
const noNet = fakeFetch(async () => { throw new Error('不应该联网'); });
const ctx = makeCtx({
    'ondra-port-picker': picker,
    'magpie-llamacpp': llm,
    'magpie-ofm': ofm,
}, logs);
// 默认 `listenPort` 是 3425（与 Dart 侧 `llm-magpie` 的静态 baseURL 一致）；
// 要走 port-picker 必须显式写 `listenPort: 0`。这一条以前默认 0，改默认为 3425 后
// 「陷阱二」的两个断言全红——那正好说明默认值确实变了。
const DEFAULT_PORT_CASE = apply(makeCtx({ 'ondra-port-picker': picker }, []), {}, { env: {}, fetchImpl: noNet });
eq('默认监听端口就是装配值 3425', DEFAULT_PORT_CASE.endpoint, 'http://127.0.0.1:3425/v1');
const applied = apply(ctx, { listenPort: 0 }, { env, portPicker: picker, fetchImpl: noNet });
eq('陷阱一：apiKeyEnv 占位值已注入', env.MAGPIE_API_KEY, 'ondra-local');
check('陷阱一：启动日志有 WARN magpie: 已注入占位密钥',
    logs.some(line => `${line.level.toUpperCase()} ${line.text}` === 'WARN magpie: 已注入占位密钥'),
    JSON.stringify(logs));
check('服务键只 provide 一次且可读', ctx.get('magpie') === applied);
eq('陷阱二：magpieendpoint 用 picker 的端口', ctx.get('magpieendpoint'), 'http://127.0.0.1:41837/v1');
eq('服务自身也暴露同一个端点', applied.endpoint, 'http://127.0.0.1:41837/v1');
check('陷阱二：没写死 3425', ctx.get('magpieendpoint') !== 'http://127.0.0.1:3425/v1');
const autoReport = await applied.probe();
check('auto 端口空闲只问 isFree(3425)，不做 TCP / fetch', freeCalls.includes(3425) && noNet.calls.length === 0,
    `isFree=${JSON.stringify(freeCalls)} fetch=${noNet.calls.length}`);
const autoExternal = autoReport.branches.find(item => item.branch === 'external');
eq('auto 跳过 external 的探测原因', autoExternal.reason, 'auto-skip:3425-free');
eq('probe 逐分支三行', autoReport.branches.length, 3);
check('providersOf 在 auto 空闲端口下不列 external', !applied.providersOf().includes('external'),
    JSON.stringify(applied.providersOf()));
const logs2 = [];
const env2 = { MAGPIE_API_KEY: 'user-key' };
apply(makeCtx({}, logs2), {}, { env: env2, fetchImpl: noNet });
eq('密钥已存在时不覆盖', env2.MAGPIE_API_KEY, 'user-key');
check('密钥已存在时不打注入日志', !logs2.some(line => line.text.includes('已注入占位密钥')));
const env3 = {};
apply(makeCtx({}, []), { apiKeyEnv: 'CUSTOM_MAGPIE_KEY' }, { env: env3, fetchImpl: noNet });
eq('apiKeyEnv 可配置', env3.CUSTOM_MAGPIE_KEY, 'ondra-local');
const noPickerCtx = makeCtx({}, []);
const noPicker = apply(noPickerCtx, { listenPort: 0 }, { env: {}, fetchImpl: noNet });
check('listenPort=0 且 picker 缺席时自动随机端口且不撞 3425',
    /^http:\/\/127\.0\.0\.1:(\d+)\/v1$/.test(noPicker.endpoint) && !noPicker.endpoint.includes(':3425/'),
    noPicker.endpoint);

// ── 2.5 端点落盘：Dart 侧据此生成覆盖 patch ─────────────────────────────
{
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-magpie-endpoint-'));
    const file = path.join(dir, 'magpie-endpoint.json');
    // ① 默认端口：不落文件（静态装配值已经是对的，落文件只会让 Dart 白读一次）。
    apply(makeCtx({ 'ondra-port-picker': picker }, []), {}, { env: {}, fetchImpl: noNet, endpointFile: file });
    eq('默认 3425 时不落端点文件', fs.existsSync(file), false);

    // ② `listenPort:0` + picker 给 41837：落文件，内容可被 Dart 直接读。
    apply(makeCtx({ 'ondra-port-picker': picker }, []), { listenPort: 0 },
        { env: {}, fetchImpl: noNet, endpointFile: file });
    eq('端口不是 3425 时落盘', fs.existsSync(file), true);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    eq('落盘端口是 picker 给的', parsed.port, 41837);
    eq('落盘 baseURL 可直接当 llm-magpie 的 baseURL', parsed.baseURL, 'http://127.0.0.1:41837/v1');
    check('落盘带时间戳（排障要知道什么时候切的）', typeof parsed.at === 'number' && parsed.at > 0);
    if (process.platform !== 'win32') eq('文件权限 0600（只有本用户可读）', (fs.statSync(file).mode & 0o777).toString(8), '600');
    eq('没有留下 .tmp 残片', fs.readdirSync(dir).filter(name => name.endsWith('.tmp')).length, 0);

    // ③ 端口回到 3425：文件必须删掉，否则 Dart 会继续用旧端点。
    apply(makeCtx({ 'ondra-port-picker': picker }, []), {}, { env: {}, fetchImpl: noNet, endpointFile: file });
    eq('回到默认端口时删掉旧端点文件', fs.existsSync(file), false);
    fs.rmSync(dir, { recursive: true, force: true });
}

// ── 3. 规则一：显式 prefer 不换源 ───────────────────────────────────────
{
    const ll = branch('llamacpp');
    const off = branch('ofm', { available: false });
    const fetchCalls = fakeFetch(async () => { throw new Error('不应该走 external'); });
    const { svc } = newService({ maxAttempts: 1 }, { 'magpie-llamacpp': ll, 'magpie-ofm': off }, { fetchImpl: fetchCalls });
    eq('显式 prefer 不可用：resolve 返回 undefined', svc.resolve({ prefer: 'free' }), undefined);
    await rejects('显式 prefer 不可用：complete 直接失败并回原因',
        () => svc.complete({ ...REQ, prefer: 'free' }),
        error => error.code === 'prefer-unavailable' && /不可用/.test(error.reason));
    eq('显式 prefer 失败时不碰其它分支', ll.calls + off.calls, 0);
    eq('显式 prefer 失败时不碰 external', fetchCalls.calls.length, 0);
    const good = await svc.complete({ ...REQ, prefer: 'local' });
    eq('显式 prefer 可用时只走该分支', good.branch, 'llamacpp');
    eq('显式 prefer 可用时另一分支零调用', off.calls, 0);
    ll.failRemaining = 1;
    await rejects('显式 prefer 分支失败也不静默换源', () => svc.complete({ ...REQ, prefer: 'local' }));
    eq('失败后其它分支仍零调用', off.calls, 0);
    eq('失败后 external 仍零调用', fetchCalls.calls.length, 0);
}

// ── 4. 规则二：无 prefer 按 priority 降序 ───────────────────────────────
{
    const ll = branch('llamacpp', { ms: 30 });
    const off = branch('ofm', { ms: 1 });
    const { svc } = newService({}, { 'magpie-llamacpp': ll, 'magpie-ofm': off });
    eq('默认 priority 30 > 20，低延迟分支不抢', svc.resolve().branch, 'llamacpp');
    const result = await svc.complete(REQ);
    eq('complete 也按 priority 首选', result.branch, 'llamacpp');
    const { svc: svc2 } = newService({ priority: { llamacpp: 5, ofm: 40 } },
        { 'magpie-llamacpp': branch('llamacpp'), 'magpie-ofm': branch('ofm') });
    eq('priority 配置生效', svc2.resolve().branch, 'ofm');
}

// ── 5. 规则三：同优先级按 probe 延迟升序 ────────────────────────────────
{
    const ll = branch('llamacpp', { ms: 80 });
    const off = branch('ofm', { ms: 5 });
    const { svc } = newService({ priority: { llamacpp: 30, ofm: 30 } },
        { 'magpie-llamacpp': ll, 'magpie-ofm': off });
    const report = await svc.probe();
    const latencies = Object.fromEntries(report.branches.map(item => [item.branch, item.ms]));
    check('probe 报告带逐分支延迟', latencies.llamacpp === 80 && latencies.ofm === 5, JSON.stringify(latencies));
    eq('同优先级走最近一次 probe 延迟更短的分支', svc.resolve().branch, 'ofm');
    const result = await svc.complete(REQ);
    eq('同优先级的 complete 也走低延迟分支', result.branch, 'ofm');
}

// ── 6. 规则四：三次失败进冷却、冷却跳过、到期复活 ───────────────────────
{
    let clock = 1000;
    const ll = branch('llamacpp', { failRemaining: 3 });
    const off = branch('ofm');
    const warned = [];
    const { svc } = newService({ maxAttempts: 1, allowFallback: false },
        { 'magpie-llamacpp': ll, 'magpie-ofm': off },
        { now: () => clock, log: { info() { }, warn: (...args) => warned.push(format(...args)), error() { } } });
    for (let i = 0; i < 3; i += 1)
        await rejects(`第 ${i + 1} 次失败仍抛错`, () => svc.complete(REQ));
    eq('连续 3 次失败后 fails 累加', svc.statOf('llamacpp').fails, 3);
    check('进冷却时打了一条 WARN', warned.some(line => line.includes('冷却')), JSON.stringify(warned));
    eq('allowFallback=false 时冷却期首选不可见', svc.resolve(), undefined);
    eq('冷却期跳过该分支（不再调用）', ll.calls, 3);
    clock += 60001;
    check('冷却到期自动复活（不永久禁用）', svc.resolve()?.branch === 'llamacpp', JSON.stringify(svc.resolve()));
    const revived = await svc.complete(REQ);
    eq('复活后调用成功', revived.branch, 'llamacpp');
    eq('复活后 fails 不清零（仍可读历史）', svc.statOf('llamacpp').fails, 3);
    // 有备用分支时，冷却分支被跳过，直接走备用。
    let clock2 = 1000;
    const a = branch('llamacpp', { failRemaining: 3 });
    const b = branch('ofm');
    const { svc: svc2 } = newService({ maxAttempts: 1, allowFallback: true },
        { 'magpie-llamacpp': a, 'magpie-ofm': b }, { now: () => clock2 });
    for (let i = 0; i < 3; i += 1)
        await svc2.complete(REQ); // 首选失败 → 降级到 ofm，但 llamacpp 自己的失败仍累计
    eq('降级场景下首选累计 3 次失败', svc2.statOf('llamacpp').fails, 3);
    const after = await svc2.complete(REQ);
    eq('冷却期跳过首选，降级分支接住', after.branch, 'ofm');
    eq('冷却分支调用次数未增加', a.calls, 3);
    clock2 += 60001;
    check('降级场景冷却到期也复活', svc2.resolve()?.branch === 'llamacpp');
}

// ── 7. stats 按分支累加 ─────────────────────────────────────────────────
{
    const ll = branch('llamacpp', { tokensIn: 7, tokensOut: 11 });
    const { svc } = newService({ maxAttempts: 1 }, { 'magpie-llamacpp': ll });
    const s0 = svc.statOf('llamacpp');
    await svc.complete(REQ);
    ll.failRemaining = 1;
    await rejects('统计用例里的一次失败', () => svc.complete(REQ));
    ll.failRemaining = 0;
    await svc.complete(REQ);
    const stat = svc.stats().byBranch.llamacpp;
    eq('stats.calls 累加', stat.calls, 3);
    eq('stats.tokensIn 累加', stat.tokensIn, 14);
    eq('stats.tokensOut 累加', stat.tokensOut, 22);
    eq('stats.fails 累加', stat.fails, 1);
    check('stats.lastAt 有时间戳', typeof stat.lastAt === 'number' && stat.lastAt > 0, JSON.stringify(stat));
    check('statOf 返回同一个可变格子', svc.statOf('llamacpp') === s0);
    eq('stats 覆盖三条分支', Object.keys(svc.stats().byBranch).join(','), 'llamacpp,ofm,external');
}

// ── 8. allowFallback=false 只试首选 ─────────────────────────────────────
{
    const ll = branch('llamacpp', { failRemaining: 1 });
    const off = branch('ofm');
    const { svc } = newService({ maxAttempts: 1, allowFallback: false },
        { 'magpie-llamacpp': ll, 'magpie-ofm': off });
    await rejects('allowFallback=false 首选失败即结束', () => svc.complete(REQ));
    eq('allowFallback=false 第二分支零调用', off.calls, 0);
    const { svc: svc2 } = newService({ maxAttempts: 1, allowFallback: true },
        { 'magpie-llamacpp': branch('llamacpp', { failRemaining: 1 }), 'magpie-ofm': off });
    const result = await svc2.complete(REQ);
    eq('allowFallback=true 会降级到第二分支', result.branch, 'ofm');
}

// ── 9. external 分支：mode=external 与 auto 端口被占 ────────────────────
{
    const calls = fakeFetch(async (url) => {
        if (url.endsWith('/models'))
            return jsonResponse({ data: [{ id: 'ext-1' }, { id: 'ext-2' }] });
        return jsonResponse({
            choices: [{ message: { content: 'external-ok' } }],
            model: 'ext-1',
            usage: { prompt_tokens: 9, completion_tokens: 4 },
        });
    });
    const { svc } = newService({ mode: 'external' }, {}, { fetchImpl: calls, apiKeyOf: () => 'fixture-key' });
    const report = await svc.probe();
    const ext = report.branches.find(item => item.branch === 'external');
    check('external probe 读 /v1/models 并列出模型', ext.ok && ext.models.join(',') === 'ext-1,ext-2', JSON.stringify(ext));
    check('external 请求打到 3425/v1/models', calls.calls.some(item => item.url === 'http://127.0.0.1:3425/v1/models'));
    check('external 请求带占位密钥头', calls.calls.every(item => item.init?.headers?.Authorization === 'Bearer fixture-key'));
    check('providersOf 在 external 模式可读', svc.providersOf().includes('external'), JSON.stringify(svc.providersOf()));
    const result = await svc.complete(REQ);
    eq('external complete 返回文本', result.text, 'external-ok');
    eq('external complete 的 branch', result.branch, 'external');
    check('external complete 打到 chat/completions', calls.calls.some(item => item.url.endsWith('/v1/chat/completions')));
    eq('external usage 归一 inputTokens', result.usage.inputTokens, 9);
    eq('external usage 归一 outputTokens', result.usage.outputTokens, 4);
    eq('external stat 可读', svc.statOf('external').tokensIn, 9);
}
{
    const calls = fakeFetch(async url => url.endsWith('/models')
        ? jsonResponse({ data: [{ id: 'ext-1' }] }) : jsonResponse({ choices: [{ message: { content: 'x' } }] }));
    const picker = { isFree: async () => false };
    const { svc } = newService({ mode: 'auto' }, {}, { fetchImpl: calls, picker });
    const report = await svc.probe();
    check('auto 端口被占时才探测 external', report.branches.find(item => item.branch === 'external').ok === true);
    check('auto 端口被占时确实发了 fetch', calls.calls.length >= 1);
    check('auto 端口被占时 providersOf 含 external', svc.providersOf().includes('external'));
}

// ── 10. 旧网关接口形状：stream(request, trace) 与 complete(request) ──────
{
    let calls = 0;
    const legacy = {
        key: 'llamacpp',
        available: true,
        capabilities: ['chat'],
        async probe() { return { ok: true, ms: 1, models: [] }; },
        async *stream(request, trace) {
            calls += 1;
            trace.sourceId = 'llamacpp';
            trace.model = 'm1';
            yield { type: 'text-delta', text: '你' };
            yield { type: 'reasoning-delta', text: '想' };
            yield { type: 'usage', usage: { inputTokens: 2, outputTokens: 3 } };
            yield { type: 'finish', reason: { kind: 'stop' } };
        },
    };
    const { svc } = newService({}, { 'magpie-llamacpp': legacy });
    const trace = {};
    const chunks = [];
    for await (const chunk of svc.stream(REQ, trace))
        chunks.push(chunk);
    eq('stream chunk 类型序列与旧网关一致', chunks.map(item => item.type).join(','),
        'text-delta,reasoning-delta,usage,finish');
    eq('stream 回填 trace.sourceId', trace.sourceId, 'llamacpp');
    const deltas = [];
    const result = await svc.complete(REQ, text => deltas.push(text));
    eq('complete：手册字段 text', result.text, '你');
    eq('complete：手册字段 branch', result.branch, 'llamacpp');
    eq('complete：手册字段 model', result.model, 'm1');
    check('complete：手册字段 ms 是数字', typeof result.ms === 'number');
    eq('complete：旧字段 reasoning', result.reasoning, '想');
    eq('complete：旧字段 sourceId', result.sourceId, 'llamacpp');
    eq('complete：旧字段 attempts', result.attempts, 1);
    eq('complete：旧字段 finishKind', result.finishKind, 'stop');
    eq('complete：旧字段 usage.inputTokens', result.usage.inputTokens, 2);
    eq('onDelta 收到文本增量', deltas.join(','), '你');
}

// ── 11. 首块前重试 / 首块后不重试 ───────────────────────────────────────
{
    let calls = 0;
    const ll = {
        key: 'llamacpp', available: true, capabilities: ['chat'],
        async probe() { return { ok: true, ms: 1, models: [] }; },
        async complete(request, onDelta) {
            calls += 1;
            if (calls === 1)
                throw new Error('first-token-timeout');
            onDelta?.('第二段');
            return { text: '第二段', usage: {}, model: 'm' };
        },
    };
    const { svc } = newService({ maxAttempts: 2 }, { 'magpie-llamacpp': ll });
    const result = await svc.complete(REQ);
    eq('首块前失败按 maxAttempts 重试', calls, 2);
    eq('重试后文本正确', result.text, '第二段');
    eq('重试后 attempts 累计', result.attempts, 2);
}
{
    let calls = 0;
    const ll = {
        key: 'llamacpp', available: true, capabilities: ['chat'],
        async probe() { return { ok: true, ms: 1, models: [] }; },
        async complete(request, onDelta) {
            calls += 1;
            onDelta?.('半句');
            throw new Error('stream-broke');
        },
    };
    const off = branch('ofm');
    const { svc } = newService({ maxAttempts: 2, allowFallback: true },
        { 'magpie-llamacpp': ll, 'magpie-ofm': off });
    await rejects('首块后失败立即抛出', () => svc.complete(REQ));
    eq('首块后不重试', calls, 1);
    eq('首块后不换源', off.calls, 0);
    eq('首块后失败仍记账', svc.statOf('llamacpp').fails, 1);
}

// A configured API participates in Magpie selection and retry accounting.
{
    const local = branch('llamacpp');
    const custom = branch('user-api', { failRemaining: 1 });
    custom.desktopStream = true;
    const { svc } = newService({ mode: 'builtin', maxAttempts: 1 }, { 'user-api': custom, llamacpp: local });
    eq('优先选择用户 API', svc.resolve(REQ)?.key, 'user-api');
    eq('文字请求在上游失败后由 Magpie 选用本地分支', (await svc.complete(REQ)).sourceId, 'llamacpp');
    eq('用户 API 的失败记在网关统计里', svc.statOf('user-api').fails, 1);
    eq('工具消息只走支持原生流的来源', (await svc.complete({ ...REQ, requiresNativeStream: true })).sourceId, 'user-api');
}
{
    let calls = 0;
    const source = {
        desktopStream: true, available: true,
        async *stream() {
            calls++;
            yield { type: 'tool-call-delta', index: 0, name: 'read' };
            throw Error('partial response');
        },
    };
    const { svc } = newService({ mode: 'builtin' }, { 'user-api': source });
    await rejects('工具调用已经开始时不重放', () => svc.complete(REQ), e => e.partial === true);
    eq('只发起一次工具请求', calls, 1);
}

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL Magpie 总入口门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK Magpie 总入口门禁通过（${ok.length} 项断言）`);
process.exit(0);
