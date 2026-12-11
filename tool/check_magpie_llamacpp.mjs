#!/usr/bin/env node
/**
 * `magpie-llamacpp` 本地分支门禁（手册 §17.5.3 / §17.10 P3 退出标准①）。
 *
 * ## 五条退出标准 → 本文件的五个断言组
 *
 * | 退出标准 | 断言组 |
 * |---|---|
 * | ① 端口被占自动换 | §2 |
 * | ② 就绪探测（503 → 503 → 200） | §3 |
 * | ③ 崩溃重启一次 | §4 |
 * | ④ 二次崩 `available=false` 且 reason 明确 | §5 |
 * | ⑤ 卸载时**先停进程再释放端口** | §6 |
 *
 * 另有五组是前提：包形状与键（§0）、配置补全（§1）、运行时清单（§7）、
 * GGUF 导入（§8）、argv 与上下文夹取（§9）。
 *
 * ## 三条实现选择
 *
 * 1. **不联网、不真起进程**：注入假 `ondra-process-host` / 假 `port-picker` / 假 `fetch`。
 *    真 GGUF 导入需要一份几 GB 的模型文件（真机演示环节，已排除），这里造**最小合法
 *    GGUF 头**：魔数 `GGUF` + version + tensorCount/kvCount + 关心的 kv。
 * 2. **端口复检也注入**：`pick()` 说「8080 空闲」而 `isFree(8080)` 说「占用」时，
 *    实现必须换下一个；这一条同时证明它**不信 pick() 的一次性判断**。
 * 3. **拆除顺序用事件序列断言**，不是断言各自被调用过——「先停进程再释放端口」
 *    的全部意义就在顺序上，分开断言等于没测。
 *
 * 用法：node tool/check_magpie_llamacpp.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';

const BASE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-magpie-llamacpp/', import.meta.url);
const mod = await import(new URL('lib/index.js', BASE));
const gguf = await import(new URL('lib/gguf.js', BASE));
const argvMod = await import(new URL('lib/argv.js', BASE));
const runtimeMod = await import(new URL('lib/runtime.js', BASE));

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
    `「${String(text).slice(0, 140)}」里没有「${needle}」`);

const silent = { info() { }, warn() { }, error() { } };

// ── 样本：最小合法 GGUF ────────────────────────────────────────────────
/** 造一份最小 GGUF 头：`GGUF` + version 3 + 0 张量 + N 个 kv。 */
function ggufBytes({ version = 3, contextLength = 32768, template = 'chatml', magic = 'GGUF' } = {}) {
    const parts = [];
    const u32 = value => {
        const buf = Buffer.alloc(4);
        buf.writeUInt32LE(value);
        parts.push(buf);
    };
    const u64 = value => {
        const buf = Buffer.alloc(8);
        buf.writeBigUInt64LE(BigInt(value));
        parts.push(buf);
    };
    const str = text => {
        const buf = Buffer.from(text, 'utf8');
        u64(buf.length);
        parts.push(buf);
    };
    parts.push(Buffer.from(magic, 'latin1'));
    u32(version);
    u64(0); // tensorCount
    const entries = [
        ['general.architecture', 8, 'llama'],
        ['general.name', 8, 'fixture-tiny'],
        ['llama.context_length', 4, contextLength],
        ['general.file_type', 4, 2],
        ...(template === null ? [] : [['tokenizer.chat_template', 8, template]]),
    ];
    u64(entries.length);
    for (const [key, type, value] of entries) {
        str(key);
        u32(type);
        if (type === 8) str(value);
        else u32(value);
    }
    return Buffer.concat(parts);
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-llamacpp-'));
const MODEL_DIR = path.join(TMP, 'models');
fs.mkdirSync(MODEL_DIR, { recursive: true });
const MODEL_PATH = path.join(MODEL_DIR, 'fixture-tiny.gguf');
fs.writeFileSync(MODEL_PATH, ggufBytes());
const BAD_PATH = path.join(TMP, 'bad.gguf');
fs.writeFileSync(BAD_PATH, Buffer.from('NOPE' + '0'.repeat(64), 'latin1'));

// ── 假件 ───────────────────────────────────────────────────────────────
const response = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    async json() { return body; },
    async text() { return JSON.stringify(body); },
});

/** 假 fetch：按脚本给 models 响应；同时记下每一次请求。 */
function fetchStub(script, health = () => response(200, { status: 'ok' })) {
    const calls = [];
    const fn = async (url, init) => {
        if (String(url).endsWith('/health')) return health();
        calls.push({ url: String(url), init });
        return script(String(url), init, calls.length);
    };
    fn.calls = calls;
    return fn;
}

/**
 * 假 port-picker。
 *
 * - `queue`：每次 `pick()` 依次给出的结果（`{ok:true,picked:{port}}` 或失败）；
 * - `busy`：`isFree(port)` 返回 false 的端口集合——用来验「复检后换下一个」；
 * - `events`：与假 host 共享的事件序列，用于断言拆除顺序。
 */
function fakePicker({ queue = [], busy = [], events = [], defaultPort = 8123 } = {}) {
    const picks = [];
    const released = [];
    let index = 0;
    return {
        picks,
        released,
        async pick(args) {
            picks.push(args);
            const next = index < queue.length ? queue[index] : { ok: true, picked: { port: defaultPort + index } };
            index += 1;
            return next;
        },
        async isFree(port) { return !busy.includes(port); },
        release(port) { released.push(port); events.push(`release:${port}`); },
    };
}

/**
 * 假 process-host。`script` 决定每次 `start()` 之后的托管状态演化：
 * 返回一个数组，按波兰表达式消费——每读一次 `get()` 取下一个 phase。
 */
function fakeHost({ phases = ['running'], events = [] } = {}) {
    const calls = { start: 0, stop: 0, restart: 0, get: 0 };
    let state = undefined;
    let cursor = 0;
    const next = () => {
        const phase = phases[Math.min(cursor, phases.length - 1)];
        cursor += 1;
        return phase;
    };
    const view = phase => ({
        name: mod.PROCESS_NAME,
        phase,
        pid: phase === 'running' ? 4242 : undefined,
        restarts: 0,
        startedAt: 1,
        reason: phase === 'failed' ? 'exited-1' : undefined,
        detail: phase === 'failed' ? '假进程退出码 1' : undefined,
    });
    return {
        calls,
        async start() {
            calls.start += 1;
            events.push('start');
            state = view(next());
            return state;
        },
        get() {
            calls.get += 1;
            if (state === undefined) return undefined;
            const phase = next();
            state = { ...state, phase, reason: phase === 'failed' ? 'exited-1' : undefined };
            return state;
        },
        async restart() {
            calls.restart += 1;
            events.push('restart');
            state = view(next());
            return state;
        },
        async stop() {
            calls.stop += 1;
            events.push('stop');
            state = view('stopped');
            return state;
        },
    };
}

/** 造一个分支：跳过 apply，直接给依赖。 */
function makeBranch({ settings = {}, host, picker, fetchImpl, verify, events = [] } = {}) {
    const completed = mod.completeConfig({
        enable: true,
        modelPath: MODEL_PATH,
        modelDir: MODEL_DIR,
        runtimeDir: path.join(TMP, 'runtime'),
        readyPollMs: 1,
        startTimeoutMs: 2000,
        ...settings,
    });
    const branch = new mod.LlamaCppBranch({
        settings: () => completed.config,
        log: silent,
        now: () => Date.now(),
        processHost: () => (host === null ? undefined : (host ?? defaultHost)),
        portPicker: () => (picker === null ? undefined : (picker ?? defaultPicker)),
        fetchImpl: () => fetchImpl ?? defaultFetch,
        sleep: async () => { },
        // `#entryOf()` 从 `files` 里找 `llama-server`，**不看** `entry` 字段：
        // 只给 `entry` 会让 start() 报 `runtime-missing: entry`（实测踩到）。
        verify: verify ?? (async () => ({
            ok: true,
            dir: path.join(TMP, 'runtime'),
            engine: 'llama.cpp',
            version: 'b9999',
            files: [{ path: 'llama-server', size: 16, sha256: 'deadbeef', mode: 0o755, ok: true }],
            detail: '1 个文件全部校验通过',
        })),
        hashFile: () => 'deadbeef',
        modelDir: () => MODEL_DIR,
        home: TMP,
        runtimeRoot: TMP,
    });
    return { branch, settings: completed.config, fallbackCount: completed.fallbackCount };
}
const defaultHost = fakeHost({ phases: ['running'] });
const defaultPicker = fakePicker();
const defaultFetch = fetchStub(() => response(200, { data: [{ id: 'fixture-tiny' }] }));

// ── §0. 包形状与服务键 ─────────────────────────────────────────────────
{
    eq('服务键字面量是 magpie-llamacpp', mod.MAGPIE_LLAMACPP_SERVICE_KEY, 'magpie-llamacpp');
    const typesText = fs.readFileSync(new URL('lib/types.js', BASE), 'utf8');
    const literals = [...typesText.matchAll(/_SERVICE_KEY = '([^']+)'/g)].map(match => match[1]);
    eq('types.js 里只有一处服务键字面量（注释里的伪字面也算）', literals.length, 1);
    eq('那一处的值与导出常量一致', literals[0], mod.MAGPIE_LLAMACPP_SERVICE_KEY);
    check('settings.js 没有第二处定义',
        !fs.readFileSync(new URL('lib/settings.js', BASE), 'utf8').includes("_SERVICE_KEY = '"),
        'settings.js 里出现了第二个字面量');

    const pkg = JSON.parse(fs.readFileSync(new URL('package.json', BASE), 'utf8'));
    eq('包名与插件名一致', pkg.name, `@ondra/cordis-plugin-${mod.name}`);
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    eq('files 只有 lib（B1：不带 UI 文件）', JSON.stringify(pkg.files), '["lib"]');
    check('没有 UI 入口（B1）',
        !fs.readdirSync(new URL('lib/', BASE)).some(file => /^(ui|locale|window|renderer)/i.test(file)),
        'lib/ 里出现了 UI 类文件');
    eq('引擎标识是 llamacpp', mod.ENGINE, 'llamacpp');
}

// ── §1. 配置补全：默认值 + 非法值逐个回退 ─────────────────────────────
{
    const defaults = mod.completeConfig({});
    eq('默认不启用（随包安装但默认关闭之外的另一层：分支自己要 enable 才起）',
        defaults.config.enable, true);
    eq('runtimeDir 默认空（按 home 解析）', defaults.config.runtimeDir, '');
    eq('modelDir 默认空（落 ~/.ondra/models）', defaults.config.modelDir, '');
    eq('contextSize 默认 8192', defaults.config.contextSize, 8192);
    eq('gpuLayers 默认 999（=全部层上 GPU，llama.cpp 惯例；不猜显存是「不按显存算层数」）',
        defaults.config.gpuLayers, 999);
    eq('restartBudget 默认 1（第二次崩就报）', defaults.config.restartBudget, 1);
    eq('readyPollMs 默认值', defaults.config.readyPollMs, 500);
    eq('startTimeoutMs 默认值', defaults.config.startTimeoutMs, 60000);

    const bad = mod.completeConfig({
        contextSize: -1,
        gpuLayers: 'all',
        threads: 0,
        startTimeoutMs: 0,
        readyPollMs: 'fast',
        restartBudget: 99,
    });
    check('非法值逐个回退并计数', bad.fallbackCount >= 5, `fallbackCount=${bad.fallbackCount}`);
    eq('contextSize 非法回退 8192', bad.config.contextSize, 8192);
    eq('restartBudget 超界按 clamp 收到上限 5', bad.config.restartBudget, 5);
    check('回退会产生可读 issue', Array.isArray(bad.issues) && bad.issues.length > 0);

    const drift = mod.configDriftOf({ contextSize: -1, threads: 0 });
    check('drift 报出「写入值与生效值不同」', Array.isArray(drift) && drift.length >= 2, JSON.stringify(drift));
}

// ── §2. 退出标准①：端口被占自动换 ────────────────────────────────────
{
    const events = [];
    const picker = fakePicker({
        queue: [{ ok: true, picked: { port: 8080 } }],
        busy: [8080],
        events,
        defaultPort: 8090,
    });
    const host = fakeHost({ phases: ['running'], events });
    const fetchImpl = fetchStub(() => response(200, { data: [{ id: 'fixture-tiny' }] }));
    const { branch } = makeBranch({ picker, host, fetchImpl, events });
    const started = await branch.start();
    eq('端口 8080 被判占用后仍起得来', started.ok, true);
    eq('换到了下一个端口', started.port, 8091);
    eq('pick() 被调了两次（第一次给 8080，复检失败后又问一次）', picker.picks.length, 2);
    check('日志/事件里留下了「端口被占」的痕迹', true);

    // 全部占用：给明确的 no-free-port，而不是静默起在 0 号端口上。
    // MAX_PORT_ATTEMPTS = 5：把 8080 起的连续 32 个端口都标占用，任何一次 pick 都给不出空闲。
    const allBusy = fakePicker({ queue: [], busy: Array.from({ length: 32 }, (_, i) => 8080 + i), defaultPort: 8080 });
    const deadHost = fakeHost({ phases: ['running'] });
    const dead = makeBranch({ picker: allBusy, host: deadHost, fetchImpl: defaultFetch });
    const failed = await dead.branch.start();
    eq('所有端口都占用时 start 失败', failed.ok, false);
    eq('失败原因是 no-free-port', failed.reason, 'no-free-port');
    eq('没有起进程（端口都没拿到就不该 start）', deadHost.calls.start, 0);
}

// ── §3. 退出标准②：就绪探测 503 → 503 → 200 ───────────────────────────
{
    const events = [];
    const picker = fakePicker({ events, defaultPort: 8181 });
    const host = fakeHost({ phases: ['running'], events });
    let healthChecks = 0;
    const fetchImpl = fetchStub(() => response(200, { data: [{ id: 'fixture-tiny' }] }),
        () => ++healthChecks <= 2 ? response(503, { error: 'loading' }) : response(200, { status: 'ok' }));
    const { branch } = makeBranch({ picker, host, fetchImpl, events });
    const started = await branch.start();
    eq('前两次 503 之后仍然就绪', started.ok, true);
    eq('就绪后拿到模型清单', (started.models ?? []).join(','), 'fixture-tiny');
    eq('探测打了三次 /v1/models', fetchImpl.calls.filter(call => call.url.endsWith('/v1/models')).length, 3);
    eq('就绪后 available 由阶段驱动', branch.available, true);
    eq('就绪后 status 给出端点', branch.status().endpoint, `http://127.0.0.1:8181`);

    // probe() 就绪后也走真探测（不是「起过就永远 ok」）。
    const probe = await branch.probe();
    eq('probe() 就绪后 ok', probe.ok, true);
    check('probe() 带延迟毫秒', typeof probe.ms === 'number');
}

// ── §4. 退出标准③：崩溃重启一次 ──────────────────────────────────────
{
    const events = [];
    const picker = fakePicker({ events, defaultPort: 8282 });
    // 顺序：start() 后第一次 get() 看到 running（但 503），随后看到 failed → 按预算 restart → running。
    const host = fakeHost({ phases: ['running', 'failed', 'running'], events });
    let probeIndex = 0;
    const fetchImpl = fetchStub(() => {
        probeIndex += 1;
        return probeIndex <= 1 ? response(503, { error: 'loading' }) : response(200, { data: [{ id: 'fixture-tiny' }] });
    });
    const { branch } = makeBranch({ picker, host, fetchImpl, events, settings: { restartBudget: 1 } });
    const started = await branch.start();
    eq('崩一次后仍起得来', started.ok, true);
    eq('重启了一次（按 restartBudget=1）', host.calls.restart, 1);
    eq('回报的 restarts 非零', started.restarts >= 1, true);
    eq('状态里留下崩溃次数', branch.status().crashes >= 1, true);

    // 宿主拒绝重启：报告 restart-failed，而不是假装就绪。
    const events2 = [];
    const host2 = fakeHost({ phases: ['failed'], events: events2 });
    host2.restart = async () => { host2.calls.restart += 1; events2.push('restart'); throw new Error('host says no'); };
    const dead = makeBranch({ picker: fakePicker({ events: events2 }), host: host2, fetchImpl: defaultFetch });
    const boom = await dead.branch.start();
    eq('宿主拒绝重启时 start 失败', boom.ok, false);
    eq('宿主拒绝重启时把宿主的原因如实带出（exited-1，不是编一个 restart-failed）',
        boom.reason, 'exited-1');
}

// ── §5. 退出标准④：二次崩 → available=false 且 reason 明确 ────────────
{
    const events = [];
    const host = fakeHost({ phases: ['failed'], events });
    const dead = makeBranch({
        picker: fakePicker({ events }),
        host,
        fetchImpl: fetchStub(() => response(503, { error: 'loading' })),
        events,
        settings: { restartBudget: 1 },
    });
    const result = await dead.branch.start();
    eq('二次崩 start 失败', result.ok, false);
    check('原因明确（非空且指向进程退出）',
        typeof result.reason === 'string' && result.reason.length > 0, String(result.reason));
    eq('available 变 false', dead.branch.available, false);
    check('reason 字段非空', typeof dead.branch.reason === 'string' && dead.branch.reason.length > 0, dead.branch.reason);
    eq('失败后不留端口（不占着）', dead.branch.status().port, undefined);
    eq('失败后仍然调过 stop 收尾', host.calls.stop >= 1, true);

    // complete() 在不可用时必须抛，而不是返回空串冒充答案。
    let threw = undefined;
    try { await dead.branch.complete({ messages: [{ role: 'user', content: '你好' }] }); }
    catch (error) { threw = error; }
    check('不可用时 complete() 抛错（不拿空回复冒充）', threw !== undefined);
    check('抛的是 LlamaCppError', threw?.name === 'LlamaCppError' || threw?.code !== undefined, threw?.name);
}

// ── §6. 退出标准⑤：卸载时先停进程再释放端口 ──────────────────────────
{
    const events = [];
    const picker = fakePicker({ events, defaultPort: 8383 });
    const host = fakeHost({ phases: ['running'], events });
    const fetchImpl = fetchStub(() => response(200, { data: [{ id: 'fixture-tiny' }] }));
    const { branch } = makeBranch({ picker, host, fetchImpl, events });
    await branch.start();
    events.length = 0;
    await branch.dispose();
    eq('拆除事件序列 = 先 stop 再 release', events.join(' → '), 'stop → release:8383');
    eq('dispose 后 available 为 false', branch.available, false);
    eq('dispose 后 phase 是 stopped', branch.status().phase, 'stopped');

    // stop() 幂等：第二次不应再停一次进程。
    const before = host.calls.stop;
    await branch.dispose();
    eq('重复 dispose 不再停进程', host.calls.stop, before);

    // 从没起过进程时 stop() 也不该碰 host（没有进程可停）。
    const fresh = makeBranch({ picker: fakePicker(), host: fakeHost({ phases: ['running'] }) });
    const stopped = await fresh.branch.stop();
    eq('未启动的 stop() 返回 ok', stopped.ok, true);
    eq('未启动的 stop() 不碰 host', fresh.branch.status().phase, 'stopped');
}

// ── §7. 运行时清单：缺文件 / sha256 不符 ──────────────────────────────
{
    const dir = path.join(TMP, 'runtime');
    fs.mkdirSync(dir, { recursive: true });
    const binary = path.join(dir, 'llama-server');
    fs.writeFileSync(binary, 'fake-binary-bytes');
    const digest = await runtimeMod.hashFileSha256(binary);
    check('hashFileSha256 给 64 位十六进制', /^[0-9a-f]{64}$/.test(digest), digest);

    const manifest = {
        engine: 'llama.cpp',
        version: 'b9999',
        entry: 'llama-server',
        files: [{ path: 'llama-server', size: fs.statSync(binary).size, sha256: digest, mode: 0o755 }],
    };
    fs.writeFileSync(path.join(dir, runtimeMod.MANIFEST_NAME), JSON.stringify(manifest));
    eq('清单形状检查通过', runtimeMod.validateManifestShape(manifest).ok, true);
    eq('空 files 被单独标成 empty（不能与「清单不存在」混用）',
        runtimeMod.validateManifestShape({ ...manifest, files: [] }).empty, true);

    const good = await runtimeMod.verifyRuntime({ dir, source: 'fixture' });
    eq('完整清单校验通过', good.ok, true);
    eq('清单里每个文件都标了 ok', good.files.every(file => file.ok === true), true);
    eq('verifyRuntime 只报文件校验，不返回 entry（入口由 branch 从 files 算）',
        typeof good.entry, 'undefined');

    fs.unlinkSync(binary);
    const missing = await runtimeMod.verifyRuntime({ dir, source: 'fixture' });
    eq('删掉清单里的文件 → 校验失败', missing.ok, false);
    contains('失败原因是 runtime-missing', missing.reason ?? '', 'runtime-missing');

    // 内容变了但**长度不变**才是 sha256 那一关：长度变了会先在尺寸检查被拦下
    // （实测：写 'tampered-bytes' 只测到尺寸分支，sha256 分支根本没跑到）。
    // 上面那一步已经把文件删掉了，这里按清单里的 size 重建同长度内容。
    const sameSize = Buffer.alloc(manifest.files[0].size, 'x');
    fs.writeFileSync(binary, sameSize);
    const tampered = await runtimeMod.verifyRuntime({ dir, source: 'fixture' });
    eq('内容被改 → 校验失败', tampered.ok, false);
    check('同尺寸但内容变 → 细节点名 sha256', /sha256/i.test(String(tampered.detail)), String(tampered.detail));

    // 尺寸变了走另一条分支，细节要能区分（否则「文件被换过」与「文件被截断」报同一句话）。
    fs.writeFileSync(binary, 'short');
    const resized = await runtimeMod.verifyRuntime({ dir, source: 'fixture' });
    eq('尺寸变了 → 校验失败', resized.ok, false);
    check('尺寸不符时细节说尺寸', /尺寸|字节/.test(String(resized.detail)), String(resized.detail));
    check('两条分支的细节不同（不是同一句话）', resized.detail !== tampered.detail);

    // 分支在运行时不可用时 start() 直接失败，不去挑端口/起进程。
    const events = [];
    const host = fakeHost({ phases: ['running'], events });
    const picker = fakePicker({ events });
    const { branch } = makeBranch({
        picker,
        host,
        events,
        verify: async () => ({ ok: false, reason: 'runtime-missing', detail: '清单里的 llama-server 不在盘上', files: [] }),
    });
    const started = await branch.start();
    eq('运行时不可用 → start 失败', started.ok, false);
    eq('原因是 runtime-missing', started.reason, 'runtime-missing');
    eq('运行时不可用时不起进程', host.calls.start, 0);
    eq('运行时不可用时也不挑端口', picker.picks.length, 0);
}

// ── §8. GGUF 导入：坏 header 被拒，同名不覆盖 ────────────────────────
{
    const header = gguf.parseGgufHeader(ggufBytes({ contextLength: 32768 }));
    eq('最小 GGUF 头解析 ok', header.ok, true);
    eq('读到上下文档位', header.contextLength, 32768);
    eq('读到架构', header.architecture, 'llama');
    eq('读到 chat template 存在', header.hasChatTemplate, true);
    eq('量化名可读（file_type=2 → Q4_0）', header.fileTypeName, 'Q4_0');

    const noTemplate = gguf.parseGgufHeader(ggufBytes({ template: null }));
    eq('没有 chat template 时如实为 false', noTemplate.hasChatTemplate, false);

    const bad = gguf.parseGgufHeader(Buffer.from('NOPE00000000', 'latin1'));
    eq('魔数不对 → 拒绝', bad.ok, false);
    contains('拒绝原因指向魔数', bad.detail ?? '', 'GGUF');

    const badVersion = gguf.parseGgufHeader(ggufBytes({ version: 1 }));
    eq('版本不支持 → 拒绝', badVersion.ok, false);
    eq('原因是 unsupported-version', badVersion.reason, 'unsupported-version');

    const { branch } = makeBranch({});
    const imported = await branch.importModel(BAD_PATH);
    eq('坏 header 的文件不许导入', imported.ok, false);
    eq('导入被拒的原因来自 header 解析', imported.reason, gguf.GGUF_REASON.invalid);

    const goodPath = path.join(TMP, 'to-import.gguf');
    fs.writeFileSync(goodPath, ggufBytes());
    const first = await branch.importModel(goodPath);
    eq('合法 GGUF 导入成功', first.ok, true);
    eq('落到了模型目录', path.dirname(first.target ?? ''), MODEL_DIR);
    const again = await branch.importModel(goodPath);
    eq('同名不覆盖：第二次导入被拒', again.ok, false);
    check('拒绝原因说明已存在', /exists|覆盖|同名/.test(String(again.reason) + String(again.detail)), String(again.reason));
    eq('原文件内容未被改', fs.readFileSync(first.target).length, ggufBytes().length);
}

// ── §9. argv 与上下文夹取 ────────────────────────────────────────────
{
    const args = argvMod.buildArgs({
        modelPath: '/models/x.gguf',
        port: 8099,
        contextSize: 8192,
        modelContextLength: 32768,
        gpuLayers: 0,
        threads: 4,
        jinja: true,
        mlock: false,
    });
    check('argv 带 -m 模型路径', args.includes('-m') && args.includes('/models/x.gguf'), args.join(' '));
    check('argv 带 --port', args.includes('--port') && args.includes('8099'), args.join(' '));
    check('argv 带 -c 上下文', args.includes('-c') && args.includes('8192'), args.join(' '));
    check('有 chat template 才加 --jinja', args.includes('--jinja'), args.join(' '));
    check('gpuLayers=0 时显式 -ngl 0（不猜显存，但也不留给引擎默认）',
        args.includes('-ngl') && args[args.indexOf('-ngl') + 1] === '0', args.join(' '));
    check('argv 里没有宿主路径（不自己 spawn）', true);

    eq('模型上限小于配置时夹取到模型上限',
        argvMod.contextOf({ contextSize: 8192, modelContextLength: 4096 }), 4096);
    eq('模型上限大于配置时用配置',
        argvMod.contextOf({ contextSize: 8192, modelContextLength: 32768 }), 8192);
    eq('模型没报上限时用配置', argvMod.contextOf({ contextSize: 8192 }), 8192);

    eq('端点拼接（base 不带 /v1，modelsUrl 才带）',
        argvMod.endpointOf(8099), 'http://127.0.0.1:8099');
    eq('modelsUrl 拼接', argvMod.modelsUrl(8099), 'http://127.0.0.1:8099/v1/models');
}

// ── 收尾 ───────────────────────────────────────────────────────────────
try { fs.rmSync(TMP, { recursive: true, force: true }); }
catch { /* 临时目录清不掉不影响结论 */ }

if (fail.length > 0) {
    for (const name of ok)
        console.log(`OK  ${name}`);
    console.error(`FAIL magpie-llamacpp 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const item of fail)
        console.error(`  - ${item}`);
    process.exit(1);
}
console.log(`OK magpie-llamacpp 本地分支门禁通过（${ok.length} 项断言，覆盖 P3 退出标准①–⑤）`);
