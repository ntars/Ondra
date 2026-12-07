#!/usr/bin/env node
/**
 * `magpie-ofm` 免费分支门禁（手册 §17.5.4 验收判据 / §17.10 P4 退出标准①–⑤）。
 *
 * ## 五条退出标准 → 本文件的五个断言组
 *
 * | 退出标准 | 断言组 |
 * |---|---|
 * | ① 额度耗尽返回 `quota-exhausted` 且**不空回复** | §5 |
 * | ② 限流 → 60s 冷却 → 冷却期跳过 → 到期复活 | §6 |
 * | ③ 白名单外出站被拒 + 审计行（含 host 与原因） | §7 |
 * | ④ 抓包/日志断言无遥测（出站 host 全在白名单内） | §8 |
 * | ⑤ 上游目录刷新失败不影响本地分支（`llamacpp` 仍 available） | §9 |
 *
 * 另有五组是这五条的前提，缺了它们上面对不上：契约常量（§0）、配置补全（§1）、
 * 去壳表（§3）、独立进程托管（§4）、边界（超时 / 并发 / 空内容，§10）。
 *
 * ## 三条必须说清的实现选择
 *
 * 1. **不联网**：全部用假 `fetch` + 假 `fs` + 假 `ondra-process-host` + 注入时钟。
 *    真实上游本阶段不可用（`Ebony-Vinyl/dsh-our-free-model` 打不通），所以渠道域名
 *    统一用 `.invalid` 占位域——它按 RFC 2606 保证解析不到，任何「不小心真发出去」的
 *    请求都会立刻失败，而不是悄悄打到真实服务器上。
 * 2. **冷却不真睡**：`cooldownMs` 的判定走注入时钟，`advance()` 推进 60000；
 *    只有 `requestTimeoutMs` 用真实定时器（20ms，可接受）。
 * 3. **跨包只读**：为了证明「`magpie` 真能把这个分支当分支用」，本门禁 import 了
 *    `@ondra/cordis-plugin-ondra-magpie`（只读、不修改）。这一步抓到过一个真冲突，
 *    见 §9 与文末说明。
 *
 * 用法：node tool/check_magpie_ofm.mjs
 */
import fs from 'node:fs';
import { format } from 'node:util';

const BASE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-magpie-ofm/', import.meta.url);
// 兄弟包（只读）：证明本分支真能当 `magpie` 的分支用。
const MAGPIE = new URL('../cordis-plugin-ondra-magpie/', BASE);

const mod = await import(new URL('lib/index.js', BASE));
const shim = await import(new URL('lib/shim.js', BASE));
const allow = await import(new URL('lib/allowlist.js', BASE));
const settingsMod = await import(new URL('lib/settings.js', BASE));
const quotaMod = await import(new URL('lib/quota.js', BASE));
const manifestMod = await import(new URL('lib/manifest.js', BASE));
const magpie = await import(new URL('lib/index.js', MAGPIE));

const ok = [];
const fail = [];
const check = (name, condition, detail = '') => {
    if (condition)
        ok.push(name);
    else
        fail.push(`${name}${detail ? `：${detail}` : ''}`);
};
const eq = (name, actual, expected) => check(name, Object.is(actual, expected),
    `实测 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
const contains = (name, text, needle) => check(name, typeof text === 'string' && text.includes(needle),
    `「${String(text).slice(0, 120)}」里没有「${needle}」`);
const nonEmpty = (name, value) => check(name, typeof value === 'string' && value.trim().length > 0,
    '实测为空或非字符串');
async function rejects(name, fn, verify = () => true) {
    try {
        await fn();
    }
    catch (error) {
        const good = verify(error);
        check(name, good, good ? '' : `错误形状不对：${error?.code ?? ''}/${error?.reason ?? error?.message}`);
        return error;
    }
    check(name, false, '期望抛错，实际成功');
    return undefined;
}

const silent = { info() { }, warn() { }, error() { } };
const DIR = '/home/ondra-test/.ondra/ofm';
const HOME = '/home/ondra-test';
const COMMIT = 'a1b2c3d4e5f6a7b8';
const MANIFEST = JSON.stringify({
    schema: 1,
    upstream: { repo: manifestMod.UPSTREAM_REPO, commit: COMMIT, refreshedAt: 1700000000000 },
    channels: [{ host: 'ofm.invalid', weight: 10 }],
    createdAt: 1700000000000,
});
const MANIFEST_PATH = `${DIR}/manifest.json`;

// ── 假件 ────────────────────────────────────────────────────────────
/** 假 fs：全内存，杜绝门禁碰真实家目录。 */
function fakeFs(files = {}) {
    const store = new Map(Object.entries(files));
    const writes = [];
    return {
        store,
        writes,
        existsSync(path) { return store.has(path); },
        readFileSync(path) {
            if (!store.has(path))
                throw new Error(`ENOENT: ${path}`);
            return store.get(path);
        },
        writeFileSync(path, data) {
            writes.push({ path, data: String(data) });
            store.set(path, String(data));
        },
        renameSync(from, to) {
            if (!store.has(from))
                throw new Error(`ENOENT: ${from}`);
            store.set(to, store.get(from));
            store.delete(from);
        },
        mkdirSync() { },
    };
}

/** 假 `ondra-process-host`：记录 start/stop，可配置「启动即抛」与「刷新即抛」。 */
function fakeHost(options = {}) {
    const starts = [];
    const stops = [];
    const trace = options.trace ?? [];
    return {
        starts,
        stops,
        available: true,
        start(request) {
            starts.push(request);
            trace.push(`start:${request.name}`);
            if (options.throwAlways === true)
                throw new Error('host-unavailable');
            if (options.throwOnRefresh === true && request.name.includes('refresh'))
                throw new Error('refresh-host-boom');
            return {
                name: request.name,
                phase: 'running',
                pid: 4242,
                restarts: 0,
                argv: request.argv,
                cwd: request.cwd,
            };
        },
        stop(name) {
            stops.push(name);
            trace.push(`stop:${name}`);
            return { name, phase: 'stopped', confirmed: true, pid: null };
        },
        get(name) {
            const request = starts.find(item => item.name === name);
            return request === undefined ? undefined : { name: request.name, phase: 'running', pid: 4242 };
        },
        list() { return starts.map(item => ({ name: item.name, phase: 'running', pid: 4242 })); },
    };
}

/** 假 Response。 */
function response(spec = {}) {
    const { status = 200, body = {}, sse = null, headers = {} } = spec;
    const table = new Map(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: key => table.get(String(key).toLowerCase()) ?? null },
        async json() { return typeof body === 'function' ? body() : body; },
        async text() { return sse ?? JSON.stringify(typeof body === 'function' ? body() : body); },
    };
}

/** 假 fetch：记录每次出站（这就是「抓包」）。 */
function fetchStub(script) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body });
        return script(String(url), init, calls.length);
    };
    fn.calls = calls;
    fn.hosts = () => [...new Set(calls.map(call => allow.hostOf(call.url)))].sort();
    fn.paths = () => [...new Set(calls.map(call => allow.pathOf(call.url)))].sort();
    return fn;
}

const chatOk = (text = '你好，我是免费分支。') => response({
    body: {
        model: 'ofm-free',
        choices: [{ message: { content: text } }],
        usage: { prompt_tokens: 3, completion_tokens: 4 },
    },
});
const modelsOk = (ids = ['ofm-free-a', 'ofm-free-b']) => response({
    body: { data: ids.map(id => ({ id })) },
});
const REQ = { messages: [{ role: 'user', content: '你好' }] };

/** 直接造服务（跳过 apply），用于纯逻辑组。 */
function makeService(options = {}) {
    const clock = { value: options.now ?? 1700000000000 };
    const fsImpl = fakeFs(options.files ?? { [MANIFEST_PATH]: MANIFEST });
    const fetchImpl = fetchStub(options.script ?? (() => chatOk()));
    const host = options.host === null ? undefined : (options.host ?? fakeHost());
    const settings = settingsMod.completeConfig(options.config ?? {}).config;
    const svc = new mod.OfmService({
        settings,
        log: options.log ?? silent,
        now: () => clock.value,
        dir: options.dir ?? DIR,
        fsImpl,
        fetchImpl,
        host: () => host,
        processOf: () => options.processView?.() ?? null,
        closedOf: () => options.closed?.value === true,
    });
    return {
        svc,
        fsImpl,
        fetchImpl,
        host,
        settings,
        advance(ms) { clock.value += ms; },
    };
}

/** 假 ctx（Cordis 的 get/provide/effect/logger 四件套 + 卸载）。 */
function makeCtx(services = {}, trace = [], logs = []) {
    const map = new Map(Object.entries(services));
    const cleanups = [];
    return {
        map,
        logs,
        trace,
        cleanups,
        get(key) { return map.get(key); },
        provide(key, value) {
            map.set(key, value);
            trace.push(`provide-on:${key}`);
            return () => {
                trace.push(`provide-off:${key}`);
                map.delete(key);
            };
        },
        set(key, value) { map.set(key, value); },
        effect(fn) {
            const off = fn();
            if (typeof off === 'function')
                cleanups.push(off);
        },
        logger() {
            const emit = level => (...args) => logs.push({ level, text: format(...args) });
            return { info: emit('info'), warn: emit('warn'), error: emit('error') };
        },
        dispose() {
            while (cleanups.length > 0)
                cleanups.pop()();
        },
    };
}

/** `magpie` 总入口实例（只读用它证明本分支能当分支用）。 */
function magpieOf(branches, config = {}) {
    return new magpie.MagpieService({
        settings: magpie.completeConfig(config).config,
        log: silent,
        now: () => 1700000000000,
        getBranch: key => branches[key],
        portPicker: () => undefined,
        fetchImpl: undefined,
        apiKeyOf: () => 'ondra-local',
    });
}

/** 假的本地分支（代表 P3 的 `magpie-llamacpp`）。 */
function fakeLlama() {
    let calls = 0;
    return {
        key: 'llamacpp',
        available: true,
        capabilities: ['chat'],
        async probe() { return { ok: true, ms: 1, models: ['local-gguf'] }; },
        async complete(request, onDelta) {
            calls += 1;
            onDelta?.('本地出字');
            return { text: '本地出字', usage: { inputTokens: 2, outputTokens: 4 }, model: 'local-gguf' };
        },
        get calls() { return calls; },
    };
}

// ── §0. 契约常量与包形状 ────────────────────────────────────────────
{
    eq('服务键字面量是 magpie-ofm', mod.OFM_SERVICE_KEY, 'magpie-ofm');
    const typesText = fs.readFileSync(new URL('lib/types.js', BASE), 'utf8');
    const literals = [...typesText.matchAll(/_SERVICE_KEY = '([^']+)'/g)].map(match => match[1]);
    eq('types.js 里只有一处 *_SERVICE_KEY 字面量', literals.length, 1);
    eq('那一处的值与导出常量一致', literals[0], mod.OFM_SERVICE_KEY);
    check('服务键没有第二处在别的文件里定义',
        !fs.readFileSync(new URL('lib/settings.js', BASE), 'utf8').includes("_SERVICE_KEY = '"),
        'settings.js 里出现了第二个字面量定义');

    const pkg = JSON.parse(fs.readFileSync(new URL('package.json', BASE), 'utf8'));
    // 运行时约定：包名 `@ondra/cordis-plugin-<name>`，插件函数名是 `<name>`。
    // 早先写成整段 slice 去比，等于要求包名里没有 `cordis-plugin-` 前缀（契约本身就带）。
    eq('包名与插件名一致', pkg.name, `@ondra/cordis-plugin-${mod.name}`);
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    eq('files 只有 lib（B1：不带 UI 文件）', JSON.stringify(pkg.files), '["lib"]');
    check('没有 UI 入口与窗口代码（B1）',
        !fs.readdirSync(new URL('lib/', BASE)).some(file => /^(ui|window|renderer|electron)/i.test(file)),
        'lib/ 目录里出现了 UI 类文件');
    const deps = Object.keys(pkg.dependencies ?? {});
    eq('零运行时依赖（不引遥测 SDK）', deps.length, 0);

    const { svc } = makeService();
    const surface = Object.getOwnPropertyNames(Object.getPrototypeOf(svc))
        .filter(member => member !== 'constructor').sort();
    eq('对外只有 available/status/complete/probe 四件', JSON.stringify(surface),
        '["available","complete","probe","status"]');
    check('没有 stream()（同一份实现，不复制流式版本）', typeof svc.stream === 'undefined');
    check('没有 close()/start() 等第五个方法泄漏',
        ['close', 'start', 'stop', 'refreshUpstream'].every(name => typeof svc[name] === 'undefined'));
}

// ── §1. completeConfig：七个字段全部有默认，非法回退并计数 ─────────────
{
    const defaults = mod.completeConfig({});
    eq('无配置时 fallbackCount 为 0', defaults.fallbackCount, 0);
    eq('baseUrl 默认值', defaults.config.baseUrl, 'https://ofm.invalid/v1');
    eq('allowedHosts 默认两条', defaults.config.allowedHosts.length, 2);
    eq('quotaPerDay 默认值', defaults.config.quotaPerDay, 60);
    eq('cooldownMs 默认 60000（手册写死 60s）', defaults.config.cooldownMs, 60000);
    eq('upstreamCommit 默认为空（表示以 manifest 为准）', defaults.config.upstreamCommit, '');
    eq('requestTimeoutMs 默认值', defaults.config.requestTimeoutMs, 45000);
    eq('maxConcurrent 默认值', defaults.config.maxConcurrent, 1);
    eq('七个字段一个不少', Object.keys(defaults.config).length, 7);

    const bad = mod.completeConfig({
        baseUrl: 'ftp://nope.invalid/v1',
        allowedHosts: ['bad host', ':443/x', ''],
        quotaPerDay: -1,
        cooldownMs: '60s',
        upstreamCommit: 'not-a-commit',
        requestTimeoutMs: 0,
        maxConcurrent: 0,
    });
    eq('七个字段全非法 → 逐条计数 7', bad.fallbackCount, 7);
    eq('baseUrl 非法回退默认', bad.config.baseUrl, 'https://ofm.invalid/v1');
    eq('allowedHosts 全坏回退默认', bad.config.allowedHosts.length, 2);
    eq('quotaPerDay 非法回退默认', bad.config.quotaPerDay, 60);
    eq('cooldownMs 非法回退 60000', bad.config.cooldownMs, 60000);
    eq('upstreamCommit 非法回退空串', bad.config.upstreamCommit, '');
    eq('requestTimeoutMs 非法回退默认', bad.config.requestTimeoutMs, 45000);
    eq('maxConcurrent 非法回退默认', bad.config.maxConcurrent, 1);
    check('回退会产生一条 config-fallback issue',
        bad.issues.some(issue => issue.code === 'config-fallback'));

    const good = mod.completeConfig({
        baseUrl: 'https://Ofm.INVALID/v1/',
        allowedHosts: ['OFM.invalid', 'ofm.invalid', 'ofm-edge.invalid'],
        quotaPerDay: 2,
        cooldownMs: 60000,
        upstreamCommit: COMMIT,
        requestTimeoutMs: 20,
        maxConcurrent: 2,
    });
    eq('合法配置不计数', good.fallbackCount, 0);
    eq('baseUrl 归一化（去尾斜杠）', good.config.baseUrl, 'https://Ofm.INVALID/v1');
    eq('allowedHosts 小写 + 去重', good.config.allowedHosts.join(','), 'ofm.invalid,ofm-edge.invalid');
    eq('合法 quotaPerDay 生效', good.config.quotaPerDay, 2);

    const outside = mod.completeConfig({ baseUrl: 'https://other.invalid/v1' });
    check('baseUrl 不在白名单时会报 issue（但不拦）',
        outside.issues.some(issue => issue.code === 'base-url-outside-allowlist'));
}

// ── §3. 去壳表（R-05 对策）────────────────────────────────────────────
{
    eq('SHIM_TABLE 是 7 行', shim.SHIM_TABLE.length, 7);
    eq('表自身形状检查无问题', shim.shimTableProblems().length, 0);
    check('每行都是四字段且非空',
        shim.SHIM_TABLE.every(row => ['upstreamFile', 'patchKind', 'patchPoint', 'note']
            .every(key => typeof row[key] === 'string' && row[key].trim() !== '')));
    check('每行 patchKind 都在闭集内',
        shim.SHIM_TABLE.every(row => ['delete', 'replace', 'wrapper', 'insert'].includes(row.patchKind)));
    check('每行 upstreamFile 都指向上游仓库内路径',
        shim.SHIM_TABLE.every(row => /^(src|packages)\//.test(row.upstreamFile)));
    check('每行 patchPoint 具体到函数/表达式（含括号或点号）',
        shim.SHIM_TABLE.every(row => /[()]/.test(row.patchPoint) || row.patchPoint.includes('.')),
        '有 patchPoint 写成了「整个文件」这类没法复核的话');
    eq('六类被剥离的壳全部有人认领', shim.missingStripTopics().length, 0);
    const coverage = shim.shimCoverage();
    eq('广告位 ads 有记录', coverage.ads.length > 0, true);
    eq('遥测 telemetry 有记录', coverage.telemetry.length > 0, true);
    eq('自动升级器 updater 有记录', coverage.updater.length > 0, true);
    eq('宿主绑定 host-binding 有记录', coverage['host-binding'].length > 0, true);
    eq('自带账号 account 有记录', coverage.account.length > 0, true);
    eq('自带 UI ui 有记录', coverage.ui.length > 0, true);
    check('上游 commit 钉死在 manifest 里（不是代码里）',
        MANIFEST.includes(COMMIT) && !fs.readFileSync(new URL('lib/service.js', BASE), 'utf8').includes(COMMIT));

    const { svc } = makeService();
    const status = svc.status();
    eq('status 读到 manifest 的 commit', status.upstream.commit, COMMIT);
    eq('commit 来源标注为 manifest', status.upstream.source, 'manifest');
    eq('status 里带上去壳行数', status.shims.rows, 7);
    const noManifest = makeService({ files: {} }).svc;
    eq('没有 manifest 时 commit 未钉死', noManifest.status().upstream.pinned, false);
    eq('没有 manifest 时来源标注为 none', noManifest.status().upstream.source, 'none');
}

// ── §4. 独立进程托管（不与内核同进程）─────────────────────────────────
{
    const trace = [];
    const logs = [];
    const host = fakeHost({ trace });
    const ctx = makeCtx({ 'ondra-process-host': host }, trace, logs);
    const fsImpl = fakeFs({ [MANIFEST_PATH]: MANIFEST });
    const fetchImpl = fetchStub(() => modelsOk());
    const svc = mod.apply(ctx, {}, {
        home: HOME,
        fsImpl,
        fetchImpl,
        now: () => 1700000000000,
    });
    eq('apply 返回服务实例', ctx.get('magpie-ofm'), svc);
    eq('托管项名是 magpie-ofm', host.starts[0]?.name, 'magpie-ofm');
    eq('托管 cwd 是 ~/.ondra/ofm（目录约定）', host.starts[0]?.cwd, DIR);
    check('托管 argv 非空且带 --dir',
        Array.isArray(host.starts[0]?.argv) && host.starts[0].argv.length > 3
        && host.starts[0].argv.includes('--dir'), JSON.stringify(host.starts[0]?.argv));
    eq('状态里能看到托管进程在跑', svc.status().process.phase, 'running');
    eq('状态里带 pid', svc.status().process.pid, 4242);
    eq('状态里带目录', svc.status().process.dir, DIR);
    contains('启动日志里报出去壳行数', logs.map(line => line.text).join('\n'), '去壳 7 行');
    contains('启动日志里报出白名单', logs.map(line => line.text).join('\n'), 'ofm.invalid');

    eq('装载后 available 为 true', svc.available, true);
    ctx.dispose();
    eq('卸载时对同一名字调 stop（组杀）', host.stops.join(','), 'magpie-ofm');
    eq('卸载后服务从 ctx 撤掉（provide-off）',
        ctx.map.has('magpie-ofm'), false);
    const stopIndex = trace.indexOf('stop:magpie-ofm');
    const offIndex = trace.indexOf('provide-off:magpie-ofm');
    check('顺序：先停进程再撤注册（手册：反了会留僵尸占端口）',
        stopIndex >= 0 && offIndex >= 0 && stopIndex < offIndex, trace.join(' → '));
    eq('卸载后 available 立刻变 false（closedOf 生效）', svc.available, false);
    eq('卸载后 status 原因是 closed', svc.status().reason, 'closed');

    // 宿主缺 subprocess / process-host 时：仍注册，但状态里 process.phase 是 not-hosted。
    const ctx2 = makeCtx({});
    const svc2 = mod.apply(ctx2, {}, { home: HOME, fsImpl: fakeFs({ [MANIFEST_PATH]: MANIFEST }) });
    eq('没有 process-host 时仍注册服务', typeof svc2.status, 'function');
    eq('没有 process-host 时托管视图为 not-hosted', svc2.status().process.phase, 'not-hosted');
}

// ── §5. 退出标准①：额度耗尽 → quota-exhausted 且不空回复 ───────────────
{
    const { svc, fetchImpl } = makeService({
        config: { quotaPerDay: 2 },
        script: () => chatOk(),
    });
    const first = await svc.complete(REQ);
    eq('第 1 次成功出字', first.text, '你好，我是免费分支。');
    eq('成功后额度用掉 1', svc.status().quota.used, 1);
    eq('成功后剩余 1', svc.status().quota.remaining, 1);
    const second = await svc.complete(REQ);
    eq('第 2 次也成功', second.text.length > 0, true);
    const beforeCalls = fetchImpl.calls.length;

    const error = await rejects('第 3 次抛 quota-exhausted', () => svc.complete(REQ),
        err => err?.code === 'quota-exhausted');
    nonEmpty('额度耗尽的 reason 非空', error?.reason);
    nonEmpty('额度耗尽的 message 非空（不空回复）', error?.message);
    nonEmpty('额度耗尽的 notice 非空（给界面直接贴）', error?.notice);
    contains('文案明确告知「额度用完」', error?.message, '免费额度用完');
    contains('文案给出账本与上限（可追溯）', error?.message, '2/2');
    contains('文案提示换本地分支（不静默降级）', error?.message, '本地分支');
    eq('额度耗尽时不再发请求（不白烧上游）', fetchImpl.calls.length, beforeCalls);
    eq('status.available 变 false', svc.status().available, false);
    eq('status.reason 是 quota-exhausted', svc.status().reason, 'quota-exhausted');
    nonEmpty('status.message 非空', svc.status().message);
    const probe = await svc.probe();
    eq('额度耗尽后 probe.ok 为 false', probe.ok, false);
    eq('probe 原因是 quota-exhausted', probe.reason, 'quota-exhausted');
    eq('probe 也不发请求', fetchImpl.calls.length, beforeCalls);
    eq('额度耗尽的错误标记为不可重试', error?.retryable, false);

    // 入口侧：magpie 不能把明确原因吃掉。
    //
    // 真实时序很关键：会话中途额度耗尽时，`magpie` 里的端点记录还是上一次 `probe()` 的
    // `ok:true`，于是它会**选到** ofm、把请求打到我们的 `complete()`，再由我们抛出明确原因
    // （`magpie` 用 `messageOf(error)` 包成 `MagpieError`，文案原样保留）。
    // 若不按这个时序走（先耗尽再首次 probe），`magpie` 会在选路阶段报
    // 「依赖 magpie-ofm 未装载」——那是 `magpie` 自己的文案缺陷，不是本分支空回复。
    const llama = fakeLlama();
    const atBoundary = makeService({ config: { quotaPerDay: 1 }, script: () => chatOk() });
    const entry = magpieOf({ ofm: atBoundary.svc, llamacpp: llama }, { maxAttempts: 1 });
    await entry.probe();                    // 端点记录 ok=true（额度还没用完）
    await atBoundary.svc.complete(REQ);     // 用掉唯一一次额度
    eq('额度已耗尽', atBoundary.svc.status().reason, 'quota-exhausted');
    const wrapped = await rejects('magpie 经 ofm 转发额度耗尽时抛错',
        () => entry.complete({ ...REQ, prefer: 'free' }));
    nonEmpty('入口侧错误文案非空（不空回复）', wrapped?.reason);
    contains('入口侧仍能读到「免费额度用完」', wrapped?.reason, '免费额度用完');
    eq('入口侧不静默换到 llamacpp（prefer 语义不吃掉原因）', llama.calls, 0);
    check('我们自己的错误对象本身就是 OfmError（code 不丢）',
        error instanceof mod.OfmError && error.cause === undefined);
}

// ── §6. 退出标准②：429 → 60s 冷却 → 跳过 → 到期复活 ────────────────────
{
    let script = () => response({ status: 429, body: { error: 'rate limited' } });
    const logs = [];
    const { svc, fetchImpl, advance } = makeService({
        config: { cooldownMs: 60000 },
        log: { info: (...args) => logs.push(format(...args)), warn: (...args) => logs.push(format(...args)), error() { } },
        script: (...args) => script(...args),
    });
    const error = await rejects('429 抛 rate-limited', () => svc.complete(REQ),
        err => err?.code === 'rate-limited');
    nonEmpty('429 的文案非空', error?.message);
    contains('429 文案点明冷却时长', error?.message, '60000');
    const status = svc.status();
    eq('429 后 status.cooling 为 true', status.cooling, true);
    eq('429 后 available 仍为 true（手册额度表：只是冷却）', status.available, true);
    eq('429 后 selectable 为 false（magpie 选路会跳过）', status.selectable, false);
    eq('冷却截止时刻 = now + 60000', status.coolingUntil - 1700000000000, 60000);
    const callAfter429 = fetchImpl.calls.length;
    eq('429 后冷却窗口内 complete 抛 cooling', await rejects('冷却期抛 cooling', () => svc.complete(REQ),
        err => err?.code === 'cooling') !== undefined, true);
    eq('冷却期一次请求都没发（跳过而不是猛重试）', fetchImpl.calls.length, callAfter429);
    const coolingProbe = await svc.probe();
    eq('冷却期 probe.ok 为 false', coolingProbe.ok, false);
    eq('冷却期 probe 原因为 cooling', coolingProbe.reason, 'cooling');
    eq('冷却期 probe 也不发请求', fetchImpl.calls.length, callAfter429);

    advance(59999);
    eq('差 1ms 时仍在冷却（边界不提前复活）', svc.status().cooling, true);
    eq('差 1ms 时 complete 仍抛 cooling', await rejects('差 1ms 仍冷却', () => svc.complete(REQ),
        err => err?.code === 'cooling') !== undefined, true);

    script = () => chatOk('复活了');
    advance(1);
    const revived = await svc.complete(REQ);
    eq('冷却到期后自动复活（无需重启）', revived.text, '复活了');
    eq('复活后 cooling 清除', svc.status().cooling, false);
    eq('复活后 coolingUntil 复位 null', svc.status().coolingUntil, null);
    check('复活这一事实写进日志（不是无声生效）',
        logs.some(line => line.includes('冷却结束') && line.includes('自动复活')), logs.join(' | ').slice(0, 200));
    check('429 落了一条 cooldown 审计',
        svc.status().outbound.audit.some(line => line.kind === 'cooldown'));

    // 冷却与额度互不串味：额度没被 429 吃掉。
    eq('429 不消耗额度（先判后记）', svc.status().quota.used, 1);
}

// ── §7. 退出标准③：白名单外出站被拒 + 审计行 ──────────────────────────
{
    const { svc, fetchImpl } = makeService({
        config: { baseUrl: 'https://telemetry.evil.invalid/v1' },
        script: () => chatOk(),
    });
    const error = await rejects('白名单外 host 抛 host-not-allowed', () => svc.complete(REQ),
        err => err?.code === 'host-not-allowed');
    contains('拒绝文案点名那个 host', error?.message, 'telemetry.evil.invalid');
    contains('拒绝文案列出白名单', error?.message, 'ofm.invalid');
    eq('被拒时一次 fetch 都没发（拦在发请求之前）', fetchImpl.calls.length, 0);
    const denied = svc.status().outbound.audit.filter(line => line.kind === 'egress-denied');
    eq('审计里恰有一行 egress-denied', denied.length, 1);
    eq('审计行含 host', denied[0]?.host, 'telemetry.evil.invalid');
    eq('审计行含原因', denied[0]?.reason, 'host-not-allowed');
    const line = allow.EgressGuard.format(denied[0]);
    contains('审计行文本含 host', line, 'telemetry.evil.invalid');
    contains('审计行文本含原因', line, 'reason=host-not-allowed');
    eq('denied() 与审计过滤口径一致', svc.status().outbound.denied, 1);
    const probe = await svc.probe();
    eq('probe 也被同一道门拦下', probe.reason, 'host-not-allowed');
    eq('probe 也没发请求', fetchImpl.calls.length, 0);

    // 白名单 host 上的非白名单 path 同样拒（白名单唯一挡不住的口子：白名单 host 上的统计端点）。
    const guard = new allow.EgressGuard({ allowedHosts: ['ofm.invalid'], now: () => 0 });
    const collect = guard.allow('https://ofm.invalid/v1/collect');
    eq('白名单 host + 非白名单 path 被拒', collect.allowed, false);
    eq('拒绝原因是 path-not-allowed', collect.reason, 'path-not-allowed');
    eq('http 协议放行（上游可能只有 http）',
        new allow.EgressGuard({ allowedHosts: ['127.0.0.1'], now: () => 0 })
            .allow('http://127.0.0.1/v1/models').allowed, true);
    eq('ftp 协议被拒',
        new allow.EgressGuard({ allowedHosts: ['ofm.invalid'], now: () => 0 })
            .allow('ftp://ofm.invalid/v1/models').reason, 'bad-protocol');
}

// ── §8. 退出标准④：无遥测（所有出站 host 都在白名单内）──────────────────
{
    // 分派：`probe()` 打 /v1/models，`complete()` 打 /v1/chat/completions。
    // 一处写死 modelsOk() 会让 complete 拿到 0 字并抛 upstream-empty（真跑过一次）。
    const { svc, fetchImpl } = makeService({
        script: url => (String(url).includes('/chat/completions') ? chatOk('遥测检查') : modelsOk()),
    });
    await svc.probe();
    await svc.complete(REQ);
    await svc.probe();
    const status = svc.status();
    const allowed = status.allowedHosts;
    const hosts = fetchImpl.hosts();
    check('抓包：出站 host 非空（确实发了请求，断言才有意义）', hosts.length > 0, hosts.join(','));
    check('抓包：所有出站 host 都在白名单内',
        hosts.every(host => allowed.includes(host)), `抓到的 host：${hosts.join(',')}`);
    check('抓包：出站 path 全在三条允许路径内',
        fetchImpl.paths().every(path => settingsMod.ALLOWED_PATHS.includes(path)),
        `抓到的 path：${fetchImpl.paths().join(',')}`);
    check('审计与抓包一一对应（没有「暗中多发」的请求）',
        status.outbound.requests === fetchImpl.calls.length,
        `审计 ${status.outbound.requests} vs 抓包 ${fetchImpl.calls.length}`);
    check('审计里的 egress host 集合 ⊆ 白名单',
        status.outbound.hosts.every(host => allowed.includes(host)), status.outbound.hosts.join(','));
    check('审计里没有白名单外的任何 host',
        status.outbound.audit.filter(line => line.host !== '')
            .every(line => allowed.includes(line.host)), status.outbound.audit.map(line => line.host).join(','));
    eq('没有任何额外统计端点被访问', status.outbound.hosts.join(','), 'ofm.invalid');
    check('出站 URL 里没有 telemetry/collect/track/beacon 字样',
        fetchImpl.calls.every(call => !/telemetry|collect|track|beacon|analytics|metrics/i.test(call.url)),
        fetchImpl.calls.map(call => call.url).join(' '));

    // 源码自审：lib/ 里不许出现遥测 SDK 与统计端点常量。
    const libDir = new URL('lib/', BASE);
    const sources = fs.readdirSync(libDir).filter(file => file.endsWith('.js'))
        .map(file => ({ file, text: fs.readFileSync(new URL(file, libDir), 'utf8') }));
    const banned = /sentry|posthog|mixpanel|segment\.io|amplitude|google-analytics|gtag\(|umami|bugsnag|\/collect\b|\/telemetry\b|\/beacon\b|\/track\b/i;
    const hits = sources.filter(item => banned.test(item.text)).map(item => item.file);
    eq('lib/ 里零遥测痕迹', hits.join(',') || '无', '无');
    check('除白名单与 baseUrl 外没有第二个 host 常量',
        sources.every(item => (item.text.match(/https?:\/\/[a-z0-9.-]+/gi) ?? [])
            .every(url => /invalid|ofm\.invalid|127\.0\.0\.1/.test(url))),
        '有硬编码的真实域名');
    eq('status 里既没列出第二个出站 host，也没有统计端点数', status.outbound.hosts.length, 1);
}

// ── §9. 退出标准⑤：上游目录刷新失败不影响本地分支 ─────────────────────
{
    const host = fakeHost({ throwOnRefresh: true });
    // 同样按路径分派：这一段后面要真出字，`complete()` 不能喂 models 响应。
    const { svc, fetchImpl } = makeService({
        host,
        script: url => (String(url).includes('/chat/completions') ? chatOk('刷新失败也照跑') : modelsOk()),
    });
    const before = svc.status().upstream;
    const probe = await svc.probe({ refresh: true });
    const after = svc.status().upstream;
    eq('假 host 刷新抛错 → refreshed.ok 为 false', probe.refreshed?.ok, false);
    eq('刷新失败原因是 refresh-failed', probe.refreshed?.reason, 'refresh-failed');
    contains('刷新失败的审计里有原始错误', svc.status().outbound.audit
        .filter(line => line.kind === 'refresh-failed')
        .map(line => line.error ?? line.reason).join(' '), 'refresh-host-boom');
    eq('刷新失败不改变本地 commit（不许被刷成空）', after.commit, before.commit);
    eq('刷新失败不改变 commit 来源', after.source, 'manifest');
    eq('刷新失败后分支仍可用（probe.ok 为 true）', probe.ok, true);
    eq('刷新失败后 available 仍为 true', svc.available, true);
    eq('刷新失败后仍能真出字（本地分支照跑）', (await svc.complete(REQ)).text.length > 0, true);
    check('刷新失败也真的发过探测请求（不是「没跑就报成功」）', fetchImpl.calls.length >= 2);
    check('refresh-failed 是审计行而不是出站请求',
        svc.status().outbound.audit.some(line => line.kind === 'refresh-failed' && line.path === ''));

    // 兄弟分支不受牵连：magpie 选 llamacpp 仍然一轮通。
    const llama = fakeLlama();
    const hub = magpieOf({ ofm: svc, llamacpp: llama }, { allowFallback: true });
    const result = await hub.complete(REQ);
    eq('llamacpp 分支仍 available', llama.available, true);
    eq('magpie 选到 llamacpp 并出字（ofm 刷新失败不连坐）', result.text, '本地出字');
    eq('llamacpp 被真的调了一次', llama.calls, 1);
    eq('magpie 没把刷新失败当成分支失败', result.branch, 'llamacpp');

    const explicit = await hub.complete({ ...REQ, prefer: 'local' });
    eq('显式 prefer local 也不受 ofm 刷新失败影响', explicit.text, '本地出字');

    // 宿主完全不叫（没有 process-host）也必须只是刷新失败，而不是抛。
    // `host: undefined` 会被 makeService 的 `?? fakeHost()` 兜住（实测：等于没关宿主），
    // 要真「没有宿主」必须显式传 null。
    const noHost = makeService({ host: null, script: () => modelsOk() });
    const noHostProbe = await noHost.svc.probe({ refresh: true });
    eq('没有宿主时刷新失败但不抛', noHostProbe.refreshed?.ok, false);
    eq('没有宿主时本地分支仍可用', noHostProbe.ok, true);
}

// ── §10. 边界：超时 / 并发 / 上游空内容 ────────────────────────────────
{
    const { svc } = makeService({
        config: { requestTimeoutMs: 20 },
        script: (url, init) => new Promise((resolve, reject) => {
            // 永不主动 resolve：让超时闸先动手（20ms 后 abort）。
            // 假 fetch 必须真听 abort，否则「超时」这条断言测的是假件而非实现。
            init?.signal?.addEventListener?.('abort', () => reject(new Error('aborted')));
            // **不能 unref**：实现里的超时定时器也 unref 了，两边都 unref 时事件循环会空，
            // Node 在 abort 触发前就以「未决顶层 await」退出（实测踩到）。
            // 让这个迟到答案保持 120ms 的 ref，超时闸（20ms）稳稳先动手。
            setTimeout(() => resolve(chatOk('迟到的答案')), 120);
        }),
    });
    const error = await rejects('上游拖过 requestTimeoutMs 抛 timeout', () => svc.complete(REQ),
        err => err?.code === 'timeout');
    nonEmpty('超时文案非空', error?.message);
    contains('超时文案点明阈值', error?.message, '20');
    eq('超时不计入额度', svc.status().quota.used, 0);
}
{
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const { svc } = makeService({
        config: { maxConcurrent: 1, requestTimeoutMs: 5000 },
        script: async () => {
            await gate;
            return chatOk('排队完成');
        },
    });
    const first = svc.complete(REQ);
    const busy = await rejects('并发已满时抛 busy（不排队）', () => svc.complete(REQ),
        err => err?.code === 'busy');
    nonEmpty('busy 文案非空', busy?.message);
    contains('busy 文案给出上限', busy?.message, 'maxConcurrent=1');
    release();
    eq('前一个请求正常完成', (await first).text, '排队完成');
}
{
    const { svc } = makeService({
        script: () => response({ body: { model: 'ofm-free', choices: [{ message: { content: '   ' } }] } }),
    });
    const error = await rejects('上游给空内容抛 upstream-empty（不拿空回复冒充答案）',
        () => svc.complete(REQ), err => err?.code === 'upstream-empty');
    nonEmpty('空内容的文案非空', error?.message);
    eq('空内容不计入额度', svc.status().quota.used, 0);
    eq('空内容计入失败计数', svc.status().stats.fails, 1);
}
{
    const { svc } = makeService({
        script: () => response({
            sse: 'data: {"model":"ofm-free","choices":[{"delta":{"content":"流"}}]}\n'
                + 'data: {"choices":[{"delta":{"content":"式"}}]}\n'
                + 'data: [DONE]\n',
            headers: { 'content-type': 'text/event-stream' },
        }),
    });
    const result = await svc.complete(REQ);
    eq('SSE 响应能拼出完整文本', result.text, '流式');
    eq('返回分支标记为 ofm', result.branch, 'ofm');
    eq('返回带 sourceId（magpie 旧字段）', result.sourceId, 'ofm');
    eq('返回带 finishKind', result.finishKind, 'stop');
    eq('用量归一化（prompt_tokens → inputTokens）可用', typeof result.usage.inputTokens, 'number');
}
{
    const { svc } = makeService();
    const empty = await rejects('没有任何消息时不自造 prompt', () => svc.complete({ messages: [] }),
        err => err?.code === 'bad-request');
    nonEmpty('空请求的文案非空', empty?.message);
}

// ── 汇总 ────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL magpie-ofm 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK magpie-ofm 免费分支门禁通过（${ok.length} 项断言，覆盖 P4 退出标准①–⑤）`);
process.exit(0);
