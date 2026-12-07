#!/usr/bin/env node
/**
 * 可编程假 `llama-server`（手册 §17.10 P3 退出标准①的测试替身）。
 *
 * ## 为什么需要「可编程」而不是几个固定模式
 *
 * P3 要验的五条里，有三条只靠「假 server 是活的」验不出来：
 *
 * | 要验的 | 固定模式做不到的地方 |
 * |---|---|
 * | 端口被占自动换 | 需要**两个** server 实例抢一个号，而不是一个 server 的行为 |
 * | 就绪探测 | 需要「前 N 次 503、第 N+1 次 200」——这是**带状态的响应序列** |
 * | 崩溃重启一次 / 二次崩 | 需要「第 1 次启动必退、第 2 次正常」——这是**跨启动的计数** |
 *
 * 跨启动的计数只能落盘：每次启动是一个新进程，内存里的计数活不过 `exit`。
 * 所以 `stateFile` 是唯一的跨启动状态载体，`launches` / `requests` 都记在里面。
 * 没有它，「第几次启动」只能靠读日志猜，而日志来自被测代码本身——那就成了自证。
 *
 * ## 三处「故意不做」
 *
 * 1. **不模拟 GGUF**。真模型是 GB 级；本 fixture 只回答 HTTP，权重由 `--plan` 里的
 *    `alias` 顶名。GGUF 解析在 `plugin/lib/gguf.js` 里单独测，不需要真权重。
 * 2. **不校验鉴权**。真 `llama-server` 默认也不校验（只绑环回）；给它加一层
 *    假 token 会让「就绪探测」多一个与被测无关的失败面。
 * 3. **不实现 sampler / 上下文**。`/v1/chat/completions` 只回定长文本，
 *    用来验「一轮出字」的接线，不验生成质量。
 *
 * ## 用法
 *
 * ```sh
 * node test/support/llama_server_fixture.mjs --port 8080 --plan /tmp/plan.json
 * ```
 *
 * `plan.json`（全部字段可选）：
 *
 * ```json
 * {
 *   "mode": "ready",
 *   "alias": "fixture-model",
 *   "crashOnLaunchUpTo": 0,
 *   "exitCode": 17,
 *   "readyAfterRequests": 0,
 *   "exitAfterMs": 0,
 *   "stopDelayMs": 0,
 *   "ignoreTerm": false,
 *   "models": ["fixture-model"],
 *   "chat": { "text": "你好", "usage": {"prompt_tokens": 3} },
 *   "stateFile": "/tmp/llama-fixture-state.json"
 * }
 * ```
 *
 * 历史口径保留：`LLAMA_FIXTURE_MODE` / `LLAMA_FIXTURE_EVENTS` / `LLAMA_FIXTURE_STOP_DELAY` /
 * `LLAMA_FIXTURE_IGNORE_TERM` 仍然生效，`--plan` 里的同名字段优先。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = process.argv.slice(2);
const value = (flag) => {
    const at = args.indexOf(flag);
    return at === -1 ? undefined : args[at + 1];
};

/** 读 plan 文件；读不到就是空对象（全部走默认）。 */
function readPlan() {
    const file = value('--plan') ?? process.env.LLAMA_FIXTURE_PLAN;
    if (file === undefined || file === '') return {};
    try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

const plan = readPlan();
const pick = (name, fallback) => (plan[name] === undefined ? fallback : plan[name]);

const port = Number(value('--port'));
const host = value('--host') ?? '127.0.0.1';
const modelPath = value('-m');
const alias = pick('alias', value('--alias') ?? 'fixture-model');
// `mode` 是「响应形状」，与 plan 里其它字段正交：readyOnce 之类的序列靠 readyAfterRequests 表达。
const mode = pick('mode', process.env.LLAMA_FIXTURE_MODE ?? 'ready');
const stateFile = pick('stateFile', process.env.LLAMA_FIXTURE_STATE ?? '');
const eventsFile = pick('eventsFile', process.env.LLAMA_FIXTURE_EVENTS ?? '');
const stopDelayMs = Number(pick('stopDelayMs', process.env.LLAMA_FIXTURE_STOP_DELAY ?? 0));
const ignoreTerm = Boolean(pick('ignoreTerm', process.env.LLAMA_FIXTURE_IGNORE_TERM === '1'));
const exitCode = Number(pick('exitCode', 17));

/** 跨启动状态：没有 stateFile 就只在本次启动内存活。 */
function readState() {
    const empty = { launches: 0, modelsRequests: 0, chatRequests: 0 };
    if (stateFile === '') return empty;
    try {
        const parsed = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        return { ...empty, ...parsed };
    } catch {
        return empty;
    }
}

function writeState(state) {
    if (stateFile === '') return;
    try {
        fs.mkdirSync(path.dirname(stateFile), { recursive: true });
        fs.writeFileSync(stateFile, `${JSON.stringify(state)}\n`);
    } catch {
        // 状态写不进去不该让 fixture 崩：它只是测试替身，自身故障会污染被测结论。
    }
}

const state = readState();
state.launches += 1;
writeState(state);

/** 事件流：门禁靠它证明「真的起了两次进程」，而不是读被测代码的日志。 */
function record(event, extra = {}) {
    if (eventsFile === '') return;
    try {
        fs.appendFileSync(eventsFile, `${JSON.stringify({
            event,
            pid: process.pid,
            port: Number.isFinite(port) ? port : null,
            alias,
            model: modelPath ?? null,
            launch: state.launches,
            at: Date.now(),
            ...extra,
        })}\n`);
    } catch {
        // 同上：记录失败不改变 fixture 行为。
    }
}

record('started');

// 跨启动崩溃：第 1..N 次启动直接退出。这是「崩溃重启一次」能被复现的最小机制。
const crashUpTo = Number(pick('crashOnLaunchUpTo', 0));
if (crashUpTo > 0 && state.launches <= crashUpTo) {
    record('crashed', { code: exitCode });
    process.exit(exitCode);
}
if (mode === 'exit') {
    record('exited');
    process.exit(exitCode);
}

// 起来之后过一会儿再退：验「就绪之后崩」与「没绑上就崩」不是一回事。
const exitAfterMs = Number(pick('exitAfterMs', 0));
if (exitAfterMs > 0) {
    setTimeout(() => {
        record('exited-late', { code: exitCode });
        process.exit(exitCode);
    }, exitAfterMs).unref?.();
}

const chatText = String(pick('chat', {}).text ?? '本地模型已就绪');
const chatReasoning = String(pick('chat', {}).reasoning ?? '');
const chatUsage = pick('chat', {}).usage ?? { prompt_tokens: 3, completion_tokens: chatText.length, total_tokens: 3 + chatText.length };
const readyAfterRequests = Number(pick('readyAfterRequests', 0));
const models = Array.isArray(plan.models) ? plan.models : null;

/** 按 OpenAI 兼容形状吐模型清单。 */
function modelsPayload() {
    const list = models ?? (mode === 'empty' ? [] : [mode === 'wrong-model' ? 'unrelated-model' : alias]);
    return { object: 'list', data: list.map(id => ({ id, object: 'model', owned_by: 'fixture' })) };
}

/** 收完请求体再处理：`/v1/chat/completions` 要读 `stream` 字段。 */
function bodyOf(req) {
    return new Promise(resolve => {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', () => resolve(''));
    });
}

/** 流式补全：真 `llama-server` 默认吐 SSE，接线必须按 SSE 验。 */
function streamChat(res) {
    res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
    });
    const pieces = chatText.length > 1 ? [chatText.slice(0, 1), chatText.slice(1)] : [chatText];
    const frame = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
    res.write(frame({ id: 'fixture-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }));
    for (const piece of pieces) {
        res.write(frame({ id: 'fixture-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] }));
    }
    if (chatReasoning !== '') {
        res.write(frame({ id: 'fixture-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { reasoning_content: chatReasoning }, finish_reason: null }] }));
    }
    res.write(frame({ id: 'fixture-1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }));
    res.write(frame({ id: 'fixture-1', object: 'chat.completion.chunk', choices: [], usage: chatUsage }));
    res.write('data: [DONE]\n\n');
    res.end();
}

const server = http.createServer(async (req, res) => {
    if (mode === 'hang') return; // 永不回应：验「探测超时」不会把宿主编程卡死
    if (req.url === '/v1/models' || req.url?.startsWith('/v1/models?')) {
        state.modelsRequests += 1;
        writeState(state);
        if (mode === 'exit-probe') {
            record('exited-on-probe', { code: 19 });
            process.exit(19);
        }
        if (mode === 'html') {
            // 200 但不是 JSON：最阴的一种「看着起来了」。
            res.writeHead(200, { 'content-type': 'text/html' });
            res.end('<html>not a model server</html>');
            return;
        }
        if (readyAfterRequests > 0 && state.modelsRequests <= readyAfterRequests) {
            res.writeHead(503, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'loading model', code: 503 } }));
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(modelsPayload()));
        return;
    }
    if (req.url === '/health') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ status: mode === 'loading' ? 'loading model' : 'ok' }));
        return;
    }
    if (req.url === '/v1/chat/completions') {
        state.chatRequests += 1;
        writeState(state);
        const raw = await bodyOf(req);
        let wantStream = true;
        try {
            wantStream = JSON.parse(raw || '{}').stream !== false;
        } catch {
            wantStream = true;
        }
        if (wantStream) {
            streamChat(res);
            return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
            id: 'fixture-1',
            object: 'chat.completion',
            model: alias,
            choices: [{ index: 0, message: { role: 'assistant', content: chatText }, finish_reason: 'stop' }],
            usage: chatUsage,
        }));
        return;
    }
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end('{}');
});

server.on('error', (error) => {
    record('bind-failed', { code: error?.code ?? null });
    process.exit(23);
});

if (mode === 'idle') {
    // 只活着、不监听：验「进程在跑但端口没人接」与「进程没起来」不同。
    record('idle');
} else {
    server.listen(port, host, () => {
        record('listening');
        console.log(`fixture listening on ${host}:${port}`);
    });
}

const timer = setInterval(() => {}, 1000);
process.on('SIGTERM', () => {
    record('stopping');
    console.log('old process stopping');
    if (ignoreTerm) return; // 验「组杀发了但静默未确认」不被报成「已停止」
    setTimeout(() => {
        record('exited', { code: 0 });
        clearInterval(timer);
        process.exit(0);
    }, Number.isFinite(stopDelayMs) ? stopDelayMs : 0);
});
