#!/usr/bin/env node
/**
 * `bot-wechat-claw` 适配器门禁（手册 §17.6.2 wechat-claw 行 / §17.10 P6 退出标准）。
 *
 * ## 这一组断言防的四件事
 *
 * | 防的事故 | 断言在哪 |
 * |---|---|
 * | `stop()` 之后定时器还在跑（插件卸载了进程还在拉消息） | 假时钟 + `pendingTimers()` |
 * | 在飞的请求回来又把循环排起来 | 「停轮询时正有请求在飞」用例 |
 * | 桥重投同一个 id 时**自己丢消息**（两套幂等，消息消失） | 重复 id 仍交给 core |
 * | 交不出去时把游标推了（那批消息永远没了） | 无核心 / 无订阅者 / 回包畸形时游标不动 |
 * | 桥重启期间轮询循环被一次异常打死 | 连续失败 → 退避 1s→2s→…，循环仍在 |
 *
 * ## 假时钟
 *
 * 定时器全注入（`setTimeoutImpl` / `clearTimeoutImpl`），门禁**自己决定**什么时候
 * 「时间到」。用真定时器只能靠 `sleep` 猜，猜快了测不到退避、猜慢了拖时间。
 *
 * 事件归一跑**真** `BotCore` + 假 dialogue（归一 / threadKey / 幂等是 core 的职责，
 * 用假 core 测等于没测），ledger / audit 落在 mkdtemp 里。
 *
 * 用法：node tool/check_bot_wechat_claw.mjs
 */
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = join(ROOT, 'plugin-profile', 'node_modules', '@ondra');
const PKG_DIR = join(ONDRA, 'cordis-plugin-ondra-bot-wechat-claw');
const CORE_DIR = join(ONDRA, 'cordis-plugin-ondra-bot-core');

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
    `「${String(text).slice(0, 160)}」里没有「${needle}」`);
const nonEmpty = (name, value) => check(name, typeof value === 'string' && value.trim().length > 0,
    '实测为空或非字符串');

const mod = await import(pathToFileURL(join(PKG_DIR, 'lib/index.js')));
const settingsMod = await import(pathToFileURL(join(PKG_DIR, 'lib/settings.js')));
const adapterMod = await import(pathToFileURL(join(PKG_DIR, 'lib/adapter.js')));
const coreMod = await import(pathToFileURL(join(CORE_DIR, 'lib/index.js')));

const SILENT = { lines: [], info(...a) { this.lines.push(['info', a.join(' ')]); },
    warn(...a) { this.lines.push(['warn', a.join(' ')]); },
    error(...a) { this.lines.push(['error', a.join(' ')]); }, debug() {} };

/** 让微任务/宏任务都跑完（假定时器回调里挂着的 promise 链）。 */
async function flush(rounds = 12) {
    for (let index = 0; index < rounds; index += 1)
        await new Promise(resolve => setImmediate(resolve));
}

/**
 * 假时钟：定时器由门禁手动「点火」。
 *
 * @returns `{ setTimeoutImpl, clearTimeoutImpl, pending(), delays(), fire(), now() }`
 */
function fakeClock() {
    let seq = 0;
    let clock = 0;
    const timers = new Map();
    return {
        setTimeoutImpl(fn, ms) {
            seq += 1;
            timers.set(seq, { fn, ms });
            return seq;
        },
        clearTimeoutImpl(id) {
            timers.delete(id);
        },
        /** 待执行的定时器个数——`stop()` 之后必须是 0。 */
        pending() {
            return timers.size;
        },
        /** 待执行定时器的延迟（用来核对退避）。 */
        delays() {
            return [...timers.values()].map(timer => timer.ms);
        },
        now() {
            return clock;
        },
        advance(ms) {
            clock += ms;
        },
        /** 点火：执行全部待执行定时器，并等它们的 promise 链跑完。 */
        async fire() {
            const batch = [...timers.values()];
            timers.clear();
            for (const timer of batch)
                timer.fn();
            await flush();
        },
    };
}

/** 假 fetch：按 handler 返回，并记录每次请求。 */
function fakeFetch(handler) {
    const requests = [];
    const impl = async (url, init) => {
        const record = { url, init, body: init?.body === undefined ? undefined : JSON.parse(init.body) };
        requests.push(record);
        return handler(record, requests.length);
    };
    return { requests, impl };
}
const json = (body) => ({ ok: true, status: 200, json: async () => body });

const BRIDGE = 'http://127.0.0.1:8848';

/** 一份可用的配置。 */
function configOf(extra = {}) {
    return settingsMod.completeConfig({ bridgeBase: BRIDGE, ...extra }).config;
}

/** 拉起一个真 BotCore 并记录 dialogue 输入。 */
function makeCore(prefix) {
    const calls = [];
    const dialogue = {
        async *turn(input) {
            calls.push(input);
            yield { type: 'message', text: `回声:${input.text}` };
            yield { type: 'done', stopReason: 'stop' };
        },
    };
    const home = mkdtempSync(join(tmpdir(), prefix));
    const core = new coreMod.BotCore({
        log: { info() {}, warn() {}, error() {}, debug() {} },
        settings: {}, dialogue: () => dialogue, gateway: () => undefined,
        path: () => undefined, identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'), auditFile: join(home, 'rate-audit.jsonl'),
    });
    return { core, calls };
}

// ── §0 包形状 ───────────────────────────────────────────────────────────
{
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    eq('package.json 的 name 与模块名一致', pkg.name, '@ondra/cordis-plugin-ondra-bot-wechat-claw');
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    check('files 只发 lib', Array.isArray(pkg.files) && pkg.files.length === 1 && pkg.files[0] === 'lib',
        JSON.stringify(pkg.files));
    eq('version 是 0.1.0', pkg.version, '0.1.0');
    eq('type 是 module', pkg.type, 'module');
    eq('Cordis 函数插件名与包名后缀一致', mod.name, 'ondra-bot-wechat-claw');

    const top = readdirSync(PKG_DIR);
    check('B1：插件目录内没有 ui/', !top.includes('ui'), top.join('/'));
    check('B1：插件目录内没有 locale/', !top.includes('locale'), top.join('/'));
    const libFiles = readdirSync(join(PKG_DIR, 'lib'));
    check('lib/ 里全是 .js', libFiles.every(name => name.endsWith('.js')), libFiles.join('/'));
    check('B1：插件内没有 *.dart',
        [...top, ...libFiles.map(name => `lib/${name}`)].every(name => !name.endsWith('.dart')));

    const sources = libFiles.filter(name => name.endsWith('.js'))
        .map(name => ({ name, text: readFileSync(join(PKG_DIR, 'lib', name), 'utf8') }));
    const otherPlugins = sources.filter(({ text }) => /from\s+'[^']*@ondra\//.test(text)
        || /from\s+'[^']*cordis-plugin-/.test(text));
    check('B3：lib/ 不 import 任何其它插件包', otherPlugins.length === 0,
        otherPlugins.map(s => s.name).join('/'));
    const outside = sources.filter(({ text }) => /from\s+'(?!\.\/)(?!node:)[^']+'/.test(text));
    check('lib/ 只 import 自己（./）与 node: 内置模块', outside.length === 0,
        outside.map(s => s.name).join('/'));
}

// ── §1 服务键唯一字面量 / 平台值 ────────────────────────────────────────
{
    const libFiles = readdirSync(join(PKG_DIR, 'lib')).filter(name => name.endsWith('.js'));
    const hits = [];
    const assignments = [];
    for (const name of libFiles) {
        const text = readFileSync(join(PKG_DIR, 'lib', name), 'utf8');
        const count = (text.match(/'bot-wechat-claw'/g) ?? []).length;
        if (count > 0)
            hits.push({ name, count });
        for (const match of text.matchAll(/_SERVICE_KEY\s*=\s*'([^']+)'/g))
            assignments.push({ name, value: match[1] });
    }
    eq('服务键字面量在 lib/ 里只出现一处', hits.reduce((sum, hit) => sum + hit.count, 0), 1);
    eq('服务键字面量的唯一归属是 types.js', hits[0]?.name, 'types.js');
    eq('BOT_WECHAT_CLAW_SERVICE_KEY 的值为 bot-wechat-claw',
        mod.BOT_WECHAT_CLAW_SERVICE_KEY, 'bot-wechat-claw');
    check('`_SERVICE_KEY = \'…\'` 形状的赋值只有一处',
        assignments.length === 1 && assignments[0].value === 'bot-wechat-claw', JSON.stringify(assignments));
    eq('平台枚举值与 bot-core 的 PLATFORMS 逐字一致',
        coreMod.PLATFORMS.includes(mod.CLAW_PLATFORM), true);
}

// ── §2 配置默认值与回退 ─────────────────────────────────────────────────
{
    const { DEFAULT_CONFIG, completeConfig, describeConfig, Config } = settingsMod;
    const keys = Object.keys(DEFAULT_CONFIG).sort();
    check('默认配置有且只有约定的六个字段',
        JSON.stringify(keys) === JSON.stringify(['botId', 'bridgeBase', 'enable', 'pollMs', 'timeoutMs', 'token']),
        JSON.stringify(keys));
    eq('enable 默认 true', DEFAULT_CONFIG.enable, true);
    eq('bridgeBase 默认指向本地桥 8848', DEFAULT_CONFIG.bridgeBase, 'http://127.0.0.1:8848');
    eq('pollMs 默认 1500', DEFAULT_CONFIG.pollMs, 1500);
    eq('timeoutMs 默认 10000', DEFAULT_CONFIG.timeoutMs, 10000);
    eq('botId 默认 claw-bridge（threadKey 需要非空 botId）', DEFAULT_CONFIG.botId, 'claw-bridge');

    const empty = completeConfig({});
    eq('空配置不产生字段回退', empty.fallbackCount, 0);
    check('空配置报 bridge-token-absent（没说「不安全」，只说配置事实）',
        empty.issues.some(issue => issue.code === 'bridge-token-absent'),
        JSON.stringify(empty.issues.map(i => i.code)));

    eq('空 botId 回退 claw-bridge', completeConfig({ botId: '  ' }).config.botId, 'claw-bridge');
    check('空 botId 会留下 bot-id-empty 说明',
        completeConfig({ botId: '' }).issues.some(issue => issue.code === 'bot-id-empty'));
    eq('非法 bridgeBase 回退默认', completeConfig({ bridgeBase: '127.0.0.1:8848' }).config.bridgeBase, BRIDGE);
    eq('非法 bridgeBase 计一次回退', completeConfig({ bridgeBase: '127.0.0.1:8848' }).fallbackCount, 1);
    eq('bridgeBase 尾斜杠被去掉',
        completeConfig({ bridgeBase: 'http://127.0.0.1:8848//' }).config.bridgeBase, BRIDGE);
    eq('pollMs 太小的值回退 1500', completeConfig({ pollMs: 10 }).config.pollMs, 1500);
    eq('pollMs 非整数回退 1500', completeConfig({ pollMs: 1500.5 }).config.pollMs, 1500);
    eq('非法 timeoutMs 回退 10000', completeConfig({ timeoutMs: '8000' }).config.timeoutMs, 10000);
    eq('非布尔 enable 回退 true', completeConfig({ enable: 0 }).config.enable, true);
    eq('token 首尾空白被去掉', completeConfig({ token: '  t0k  ' }).config.token, 't0k');

    const remote = completeConfig({ bridgeBase: 'http://10.1.2.3:8848' });
    check('非回环地址明确 warn（不拦，但要说）',
        remote.issues.some(issue => issue.code === 'bridge-not-loopback'),
        JSON.stringify(remote.issues.map(i => i.code)));
    eq('isLoopbackBase 认 127.x', settingsMod.isLoopbackBase('http://127.0.0.1:8848'), true);
    eq('isLoopbackBase 认 localhost', settingsMod.isLoopbackBase('http://localhost:8848'), true);
    eq('isLoopbackBase 拒公网地址', settingsMod.isLoopbackBase('http://example.com'), false);

    const summary = describeConfig(configOf({ token: 'sekrit' }));
    check('describeConfig 不含桥口令', !JSON.stringify(summary).includes('sekrit'), JSON.stringify(summary));
    eq('describeConfig 报回环', summary.loopback, true);
    const schema = Config['~standard'].validate({ pollMs: 'x' });
    check('Config.validate 对非法字段返回 issues',
        Array.isArray(schema.issues) && schema.issues.length > 0, JSON.stringify(schema));
}

// ── §3 长轮询：游标 / 幂等 / 退避 / 停机 ────────────────────────────────
{
    const clock = fakeClock();
    const { core, calls } = makeCore('ondra-claw-poll-');
    const firstBatch = [
        { id: 'm1', chatId: 'wxid_a', chatType: 'private', sender: 'wxid_a', text: '你好' },
        { id: 'm2', chatId: 'room7@chatroom', chatType: 'group', sender: 'wxid_b', text: '群里说一句', at: 1700000000 },
    ];
    let batch = firstBatch;
    let nextCursor = 'm2';
    const { requests, impl } = fakeFetch(() => json({ messages: batch, cursor: nextCursor }));
    // 对话的回复会走 `/send`，所以断言只数 `/messages`（轮询）这一路。
    const polls = () => requests.filter(request => request.url.includes('/messages'));
    const adapter = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter);

    eq('起始没有待执行定时器', adapter.pendingTimers(), 0);
    await adapter.start();
    eq('start() 后挂上第一次轮询', adapter.pendingTimers(), 1);
    eq('第一次轮询不等待（延迟 0）', clock.delays()[0], 0);
    await clock.fire();
    eq('第一次请求打到 /messages', polls()[0]?.url.startsWith(`${BRIDGE}/messages?`), true);
    contains('请求带上 since 游标', polls()[0]?.url, 'since=0');
    contains('请求带上长轮询 timeout', polls()[0]?.url, 'timeout=10000');

    eq('一轮里两条消息都进了 core', calls.length, 2);
    eq('私聊 threadKey 由 core 构造成 wechat-claw:<botId>:private:<chatId>',
        calls[0]?.threadKey, 'wechat-claw:claw-bridge:private:wxid_a');
    eq('群聊 threadKey 追加 #senderId',
        calls[1]?.threadKey, 'wechat-claw:claw-bridge:group:room7@chatroom#wxid_b');
    eq('正文原样进对话', calls[0]?.text, '你好');
    eq('群消息正文也原样', calls[1]?.text, '群里说一句');
    eq('游标推进到桥给的 cursor', adapter.status().cursor, 'm2');
    eq('一轮之后再挂下一轮', adapter.pendingTimers(), 1);
    eq('下一轮的延迟是 pollMs', clock.delays()[0], 1500);
    eq('轮询次数计入 stats.polls', adapter.status().stats.polls, 1);

    // 空批：不推进、不乱跑。
    batch = [];
    nextCursor = 'm2';
    await clock.fire();
    contains('第二次请求带上新游标', polls()[1]?.url, 'since=m2');
    eq('空批不推进游标', adapter.status().cursor, 'm2');
    eq('空批后仍在轮询', adapter.pendingTimers(), 1);

    // 重复 id：**仍交给 core**，只记日志。
    const before = calls.length;
    // 记一条「适配器把什么交给了订阅者」——core 的入站幂等会把重复的那条记成 dropped，
    // 所以「交给 core」和「对话真的又跑一轮」是两件事，必须分开断言。
    const handed = [];
    adapter.on((event) => { handed.push(event.messageId); });
    batch = [{ id: 'm2', chatId: 'room7@chatroom', chatType: 'group', sender: 'wxid_b', text: '重复投递' }];
    await clock.fire();
    eq('桥重投的同一 id 仍然交给订阅者（适配器自己不丢消息）',
        handed.filter(id => id === 'm2').length, 1);
    eq('重复投递由 core 的入站幂等拦下（对话没有再跑一轮）', calls.length, before);
    eq('重复 id 被计数', adapter.status().stats.duplicates, 1);
    eq('适配器不给自己加第二套幂等（stats.dropped 不因重复增长）',
        adapter.status().stats.dropped, 0);
    contains('重复 id 记了 warn（排障能看见）',
        SILENT.lines.map(([, line]) => line).join('\n'), '重投');

    // 桥不给 cursor 时用最后一条 id。
    let noCursor = true;
    const { requests: req2, impl: impl2 } = fakeFetch(() => (noCursor
        ? json({ messages: [{ id: 'm9', chatId: 'wxid_c', chatType: 'private', sender: 'wxid_c', text: 'x' }] })
        : json({ messages: [] })));
    const adapter2 = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl2,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter2);
    await adapter2.poll();
    eq('桥不给 cursor 时用最后一条消息的 id 作游标', adapter2.status().cursor, 'm9');
    noCursor = false;
    await adapter2.poll();
    eq('桥给空批且不给 cursor 时游标不动', adapter2.status().cursor, 'm9');

    // 停机：立刻、且不留悬空定时器。
    await adapter.stop();
    eq('stop() 后没有待执行定时器', adapter.pendingTimers(), 0);
    eq('stop() 后 running=false', adapter.status().running, false);
    await clock.fire();
    eq('stop() 之后点火不会再发请求（循环真停了）', polls().length, 3);

    // 幂等：start 两次不会起两条循环。
    await adapter.start();
    eq('start() 之后挂上一个定时器', adapter.pendingTimers(), 1);
    await adapter.start();
    eq('start() 幂等：不会挂第二个定时器', adapter.pendingTimers(), 1);
    await adapter.stop();
    eq('再 stop 一次仍然是 0', adapter.pendingTimers(), 0);
    await adapter.stop();
    eq('stop() 幂等', adapter.pendingTimers(), 0);
    await core.stop();
}

// ── §4 在飞的请求不能把循环排起来 ───────────────────────────────────────
{
    const clock = fakeClock();
    const { core } = makeCore('ondra-claw-inflight-');
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { impl } = fakeFetch(() => gate);
    const adapter = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter);
    await adapter.start();

    // 点火后请求挂在 gate 上（在飞），此时 stop()。
    const firing = clock.fire();
    await flush(2);
    eq('请求确实在飞', adapter.status().inFlight, true);
    await adapter.stop();
    eq('在飞时 stop() 也立刻清定时器', adapter.pendingTimers(), 0);
    release(json({ messages: [], cursor: 'z' }));
    await firing;
    await flush();
    eq('在飞的请求回来也不会重排（stop 后仍是 0）', adapter.pendingTimers(), 0);
    eq('在飞的请求回来也不会把状态位翻回去', adapter.status().running, false);
    await core.stop();
}

// ── §5 退避：桥挂了循环也不死 ───────────────────────────────────────────
{
    const clock = fakeClock();
    const { core } = makeCore('ondra-claw-backoff-');
    let mode = 'throw';
    const { requests, impl } = fakeFetch(() => {
        if (mode === 'throw')
            throw new Error('ECONNREFUSED 127.0.0.1:8848');
        return json({ messages: [], cursor: 'v1' });
    });
    const adapter = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter);
    await adapter.start();

    await clock.fire();
    eq('桥拒连时游标不动', adapter.status().cursor, 0);
    eq('失败后仍挂着下一次轮询（循环不死）', adapter.pendingTimers(), 1);
    eq('第一次退避是 1s（CLAW_BACKOFF_BASE_MS）', clock.delays()[0], 1000);
    eq('lastError 记住 network', adapter.status().lastError, 'network');

    await clock.fire();
    eq('第二次退避翻倍到 2s', clock.delays()[0], 2000);
    await clock.fire();
    eq('第三次退避翻倍到 4s', clock.delays()[0], 4000);
    eq('连续失败次数可读', adapter.status().failures, 3);

    mode = 'ok';
    await clock.fire();
    eq('桥恢复后回到 pollMs 节奏', clock.delays()[0], 1500);
    eq('桥恢复后失败计数清零', adapter.status().failures, 0);
    eq('桥恢复后游标正常推进', adapter.status().cursor, 'v1');
    check('轮询次数大于失败次数（一直在试）',
        adapter.status().stats.polls >= 4, String(adapter.status().stats.polls));

    // 非 JSON 回包：也算失败，但不打死循环。
    const adapter2 = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT,
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error('not json'); } }),
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter2);
    const bad = await adapter2.poll();
    eq('非 JSON 回包报 bad-response', bad.reason, 'bad-response');

    const adapter3 = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: async () => json({ messages: '不是数组' }),
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(adapter3);
    const malformed = await adapter3.poll();
    eq('messages 不是数组时报 bad-payload', malformed.reason, 'bad-payload');
    eq('回包畸形时游标不动', adapter3.status().cursor, 0);

    await adapter.stop();
    await core.stop();
}

// ── §6 交不出去就不推进游标 ─────────────────────────────────────────────
{
    const clock = fakeClock();
    const { requests, impl } = fakeFetch(() => json({
        messages: [{ id: 'm1', chatId: 'wxid_a', chatType: 'private', sender: 'wxid_a', text: '别丢' }],
        cursor: 'm1',
    }));
    const noCore = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => undefined,
    });
    const rejected = await noCore.poll();
    eq('没有 bot-core 时报 no-bot-core', rejected.reason, 'no-bot-core');
    eq('没有 bot-core 时连请求都不发（省一次桥的等待）', requests.length, 0);
    eq('没有 bot-core 时游标不动', noCore.status().cursor, 0);

    const { core } = makeCore('ondra-claw-nohandler-');
    const lonely = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    const noHandler = await lonely.poll();
    eq('没有订阅者时报 no-handler', noHandler.reason, 'no-handler');
    eq('没有订阅者时游标不动', lonely.status().cursor, 0);

    // 有订阅者时正常交出去，游标才前进。
    core.registerAdapter(lonely);
    const delivered = await lonely.poll();
    eq('有订阅者时正常交出去', delivered.ok, true);
    eq('交出去之后游标才前进', lonely.status().cursor, 'm1');
    eq('交出去一条记一条', lonely.status().stats.dispatched, 1);

    // 缺 id / 缺 chatId 的消息：跳过并计数，但不影响其它消息。
    const { impl: impl2 } = fakeFetch(() => json({
        messages: [{ chatId: 'wxid_x', text: '没有 id' }, { id: 'm2', chatId: 'z', sender: 'z', text: '正常' }],
        cursor: 'm2',
    }));
    const partial = new adapterMod.ClawAdapter({
        settings: configOf(), log: SILENT, fetchImpl: impl2,
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        core: () => core,
    });
    core.registerAdapter(partial);
    const mixed = await partial.poll();
    eq('缺 id 的消息被跳过', mixed.count, 1);
    eq('跳过计入 stats.dropped', partial.status().stats.dropped, 1);
    await core.stop();
}

// ── §7 出站 ─────────────────────────────────────────────────────────────
{
    const clock = fakeClock();
    {
        const { requests, impl } = fakeFetch(() => json({ ok: true, id: 'out-1' }));
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf({ token: 'claw-tok' }), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        const sent = await adapter.send('wechat-claw:claw-bridge:private:wxid_a', { text: '发出去' });
        eq('出站成功', sent.ok, true);
        eq('出站带回 id', sent.messageId, 'out-1');
        eq('出站打 /send', requests[0]?.url, `${BRIDGE}/send`);
        eq('body.chatId 取自 threadKey', requests[0]?.body?.chatId, 'wxid_a');
        eq('body.chatType 取自 threadKey', requests[0]?.body?.chatType, 'private');
        eq('body.text 是正文', requests[0]?.body?.text, '发出去');
        eq('配了口令就带 Authorization', requests[0]?.init?.headers?.authorization, 'Bearer claw-tok');
        eq('成功计入 stats.sent', adapter.status().stats.sent, 1);
    }
    {
        const { requests, impl } = fakeFetch(() => json({ ok: true }));
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf(), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        await adapter.send('wechat-claw:claw-bridge:group:room7@chatroom#wxid_b', { text: '群发' });
        eq('群聊出站也带 chatType', requests[0]?.body?.chatType, 'group');
        check('没配口令时不带 Authorization',
            requests[0]?.init?.headers?.authorization === undefined, JSON.stringify(requests[0]?.init?.headers));
        check('status() 不含桥口令', !JSON.stringify(adapter.status()).includes('claw-tok'));
    }
    {
        const { requests, impl } = fakeFetch(() => json({ ok: true }));
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf(), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        eq('空正文不发请求', (await adapter.send('wechat-claw:claw-bridge:private:wxid_a', { text: '  ' })).reason,
            'empty-text');
        eq('空正文时一次请求都没发', requests.length, 0);
        eq('别人的 threadKey 拒发',
            (await adapter.send('wecom:corp:private:1', { text: 'x' })).reason, 'bad-thread-key');
        eq('参数全缺也不抛', (await adapter.send(undefined, undefined)).reason, 'bad-thread-key');
        eq('未接的会话类型也拒发',
            (await adapter.send('wechat-claw:b:room:1', { text: 'x' })).reason, 'bad-thread-key');
    }
    {
        const { impl } = fakeFetch(() => { throw new Error('ECONNREFUSED'); });
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf(), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        const sent = await adapter.send('wechat-claw:claw-bridge:private:wxid_a', { text: '桥没起' });
        eq('网络异常单独报 network', sent.reason, 'network');
        contains('detail 保留原始错误', String(sent.detail), 'ECONNREFUSED');
    }
    {
        const { impl } = fakeFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf(), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        eq('非 2xx 单独报 http-status',
            (await adapter.send('wechat-claw:claw-bridge:private:wxid_a', { text: 'x' })).reason, 'http-status');
    }
    {
        const { impl } = fakeFetch(() => json({ ok: false, reason: '窗口不在前台' }));
        const adapter = new adapterMod.ClawAdapter({
            settings: configOf(), log: SILENT, fetchImpl: impl,
            setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        });
        const sent = await adapter.send('wechat-claw:claw-bridge:private:wxid_a', { text: '粘贴失败' });
        eq('桥说没发出去时不当成功', sent.ok, false);
        eq('桥拒绝单独报 bridge-rejected', sent.reason, 'bridge-rejected');
        contains('并保留桥给的原因', String(sent.detail), '窗口不在前台');
    }
}

// ── §8 apply：注册 / 卸载 / 停机 ────────────────────────────────────────
{
    const clock = fakeClock();
    const silent = { lines: [], info(...a) { this.lines.push(['info', a.join(' ')]); },
        warn(...a) { this.lines.push(['warn', a.join(' ')]); },
        error(...a) { this.lines.push(['error', a.join(' ')]); }, debug() {} };
    const provided = new Map();
    const effects = [];
    const { core } = makeCore('ondra-claw-apply-');
    const ctx = {
        get: (key) => (key === 'ondra-bot-core' ? core : provided.get(key)),
        logger: () => silent,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => effects.push(fn),
    };
    const adapter = mod.apply(ctx, { bridgeBase: BRIDGE }, {
        setTimeoutImpl: clock.setTimeoutImpl, clearTimeoutImpl: clock.clearTimeoutImpl, now: clock.now,
        fetchImpl: async () => json({ messages: [], cursor: 'c1' }),
    });
    check('apply 返回适配器实例', adapter !== undefined && adapter.platform === 'wechat-claw');
    eq('apply 只注册一项 effect', effects.length, 1);
    const disposers = effects.map(fn => fn());
    eq('ctx.effect 里 provide 了自己的服务键', provided.get(mod.BOT_WECHAT_CLAW_SERVICE_KEY) === adapter, true);
    eq('核心在场时适配器被 core 收下', core.status().adapters.length, 1);
    eq('注册过去的 botId 是配置的 botId', core.status().adapters[0]?.botId, 'claw-bridge');

    // 核心的 start() 会调适配器的 start()：轮询该起来了。
    await core.start();
    eq('core.start() 之后轮询挂上了', adapter.pendingTimers(), 1);

    for (const dispose of disposers)
        dispose();
    await flush();
    eq('撤销后没有悬空定时器', adapter.pendingTimers(), 0);
    eq('撤销后服务键也撤了', provided.has(mod.BOT_WECHAT_CLAW_SERVICE_KEY), false);
    eq('撤销后适配器从 core 里摘掉', core.status().adapters.length, 0);
    await core.stop();

    const disabledEffects = [];
    const disabled = mod.apply({
        get: () => undefined, logger: () => silent, provide: () => () => {},
        effect: (fn) => disabledEffects.push(fn),
    }, { enable: false });
    eq('enable=false 时不注册适配器', disabled, undefined);
    eq('enable=false 时不注册 effect', disabledEffects.length, 0);
    contains('enable=false 时日志说清是关闭', silent.lines.map(([, line]) => line).join('\n'), '关闭');

    const noCoreEffects = [];
    const orphan = mod.apply({
        get: () => undefined, logger: () => silent, provide: () => () => {},
        effect: (fn) => noCoreEffects.push(fn),
    }, { bridgeBase: BRIDGE });
    contains('核心缺席时只 warn 不抛', silent.lines.map(([, line]) => line).join('\n'), 'bot-core 未装载');
    eq('核心缺席时适配器照常可读自检面', orphan.status().platform, 'wechat-claw');
    eq('核心缺席时不会自己起轮询', orphan.pendingTimers(), 0);
}

// ── 汇总 ────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL bot-wechat-claw 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK bot-wechat-claw 适配器门禁通过（${ok.length} 项断言，覆盖 §17.10 P6 的 wechat-claw 行）`);
process.exit(0);
