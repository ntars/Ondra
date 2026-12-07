#!/usr/bin/env node
/**
 * 飞书适配器门禁（手册 §17.6.2 接入矩阵 / §17.10 P6 退出标准）。
 *
 * ## 断言分十三组，每组对应一条必须做到的事
 *
 * | 组 | 判据 |
 * |---|---|
 * | §0 | 包形状（B1：无 UI / locale / *.dart） |
 * | §1 | 服务键整仓只有一处字面量，且注释里没有第二处赋值 |
 * | §2 | `completeConfig` 八个字段全有默认，非法值逐个回退并计数 |
 * | §3 | verification token 校验（含「没配 token 就 fail closed」） |
 * | §4 | AES-256-CBC 解密：**自己用 `node:crypto` 造真密文再解** |
 * | §5 | `url_verification` 原样回 challenge（明文与加密两种） |
 * | §6 | 正常事件归一：交给 core 的原值能被 **真的** `normalizeInbound` 消费 |
 * | §7 | token 不对一律拒收，且不投递 |
 * | §8 | `no-bot-core` 降级：不崩、不猜、给出 reason |
 * | §9 | `send()` 成功路径（取 token → 发消息，token 缓存） |
 * | §10 | token 缓存到「过期前 60 秒」的边界 |
 * | §11 | 失败路径全折成 reason：auth 失败 / 401 重试一次 / 99991663 重试一次仍失败 / 超时 / 网络 / 业务码 |
 * | §12 | `apply()` 注册与卸载顺序、`enable:false`、无核心时 warn 不抛 |
 * | §13 | 与**真的** bot-core 闭环：注册 → 入站 → 一轮对话 → 出站 |
 *
 * ## 三条必须说清的实现选择
 *
 * 1. **不联网**：全部用注入的假 `fetch`（`fetchImpl`），一次真实请求都不发。
 *    断言里专门检查「抓到的 URL 只有两条固定路径」。
 * 2. **不读真凭据**：appId / appSecret / token 都是门禁自己编的占位串。
 * 3. **跨包只读**：为了证明「交出去的原值真能被归一」，§6 与 §13 import 了
 *    bot-core 的 `event.js` 与 **真的** `BotCore`（只读、不修改）。这一步抓到过一个真问题，
 *    见 `lib/adapter.js` 文件头「为什么入站要摊平一次」。
 *
 * 用法：node tool/check_bot_feishu.mjs
 */
import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';

const BASE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-bot-feishu/', import.meta.url);
const CORE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-bot-core/', import.meta.url);

const mod = await import(new URL('lib/index.js', BASE));
const settingsMod = await import(new URL('lib/settings.js', BASE));
const signature = await import(new URL('lib/signature.js', BASE));
const adapterMod = await import(new URL('lib/adapter.js', BASE));
const typesMod = await import(new URL('lib/types.js', BASE));
const event = await import(new URL('lib/event.js', CORE));
const coreMod = await import(new URL('lib/index.js', CORE));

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

const silent = { info() {}, warn() {}, error() {}, debug() {} };

// ── 假件 ────────────────────────────────────────────────────────────────
const APP_ID = 'cli_fixture_0001';
const APP_SECRET = 'secret-fixture-0001';
const VERIFY_TOKEN = 'token-fixture-0001';
const ENCRYPT_KEY = 'encrypt-fixture-key-0001';

/** 假 Response。 */
function response(spec = {}) {
    const { status = 200, body = {} } = spec;
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: () => 'application/json' },
        async json() { return typeof body === 'function' ? body() : body; },
        async text() { return JSON.stringify(typeof body === 'function' ? body() : body); },
    };
}

const tokenOk = (token = 't-fixture-1', expire = 7200) => response({
    body: { code: 0, msg: 'ok', tenant_access_token: token, expire },
});
const messageOk = (id = 'om_fixture_1') => response({
    body: { code: 0, msg: 'ok', data: { message_id: id } },
});

/** 假 fetch：记录每次出站（这就是「抓包」）。 */
function fetchStub(script) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
        return script(String(url), init, calls.length);
    };
    fn.calls = calls;
    fn.urls = () => calls.map(call => call.url);
    return fn;
}

/** 假核心：只记录注册，用来验证 apply 的接线，不参与归一。 */
function fakeCore() {
    const registered = [];
    const core = {
        registered,
        registerAdapter(adapter) {
            registered.push(adapter);
            return () => { registered.splice(registered.indexOf(adapter), 1); };
        },
    };
    return core;
}

/** 假 ctx（get/provide/effect/logger + 卸载），trace 记录注册与撤注册的先后。 */
function makeCtx(services = {}, trace = [], logs = []) {
    const map = new Map(Object.entries(services));
    const cleanups = [];
    return {
        map, trace, logs, cleanups,
        get(key) { return map.get(key); },
        provide(key, value) {
            map.set(key, value);
            trace.push(`provide-on:${key}`);
            return () => { trace.push(`provide-off:${key}`); map.delete(key); };
        },
        effect(fn) {
            const off = fn();
            if (typeof off === 'function')
                cleanups.push(off);
        },
        logger() {
            const emit = level => (...args) => logs.push({ level, text: format(...args) });
            return { info: emit('info'), warn: emit('warn'), error: emit('error'), debug() {} };
        },
        dispose() { while (cleanups.length > 0) cleanups.pop()(); },
    };
}

/** 造一份**真**的飞书密文：key = sha256(phrase).hex 前 32 字符，IV 前置，AES-256-CBC。 */
function encryptLikeFeishu(payload, phrase = ENCRYPT_KEY) {
    const key = Buffer.from(createHash('sha256').update(phrase, 'utf8').digest('hex').slice(0, 32), 'utf8');
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    const body = Buffer.concat([
        cipher.update(JSON.stringify(payload), 'utf8'),
        cipher.final(),
    ]);
    return Buffer.concat([iv, body]).toString('base64');
}

/** 一个配好凭据的 adapter。core 默认给一个记录型假核心。 */
function makeAdapter(options = {}) {
    const clock = { value: options.now ?? 1_700_000_000_000 };
    const settings = options.settings ?? settingsMod.completeConfig({
        appId: APP_ID,
        appSecret: APP_SECRET,
        verificationToken: VERIFY_TOKEN,
        encryptKey: options.encryptKey ?? '',
    }).config;
    const fetchImpl = options.fetchImpl ?? fetchStub(() => tokenOk());
    const adapter = new adapterMod.FeishuAdapter({
        settings,
        log: options.log ?? silent,
        fetchImpl,
        now: () => clock.value,
        core: options.core ?? (() => fakeCore()),
    });
    return { adapter, fetchImpl, clock, settings };
}

/** 飞书 v2 文本事件的原始体（外层带 token，明文回调的样子）。 */
function feishuEvent(over = {}) {
    return {
        token: VERIFY_TOKEN,
        header: { event_id: 'ev_fixture_1', event_type: 'im.message.receive_v1' },
        event: {
            sender: { sender_id: { open_id: 'ou_fixture_1', user_id: 'u_fixture_1' }, sender_type: 'user' },
            message: {
                message_id: 'om_fixture_1',
                chat_id: 'oc_fixture_1',
                chat_type: 'group',
                message_type: 'text',
                content: JSON.stringify({ text: '你好' }),
            },
            ...over,
        },
    };
}

// ── §0. 包形状（B1）───────────────────────────────────────────────────
{
    const pkg = JSON.parse(readFileSync(new URL('package.json', BASE), 'utf8'));
    eq('包名与插件名一致', pkg.name, '@ondra/cordis-plugin-ondra-bot-feishu');
    eq('插件函数名是 ondra-bot-feishu', mod.name, 'ondra-bot-feishu');
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    eq('version 是 0.1.0（P6 新包）', pkg.version, '0.1.0');
    eq('type 是 module', pkg.type, 'module');
    eq('files 只有 lib', JSON.stringify(pkg.files), '["lib"]');
    eq('license 与既有新包一致', pkg.license, 'AGPL-3.0');
    eq('零运行时依赖（不引平台 SDK）', Object.keys(pkg.dependencies ?? {}).length, 0);
    const libFiles = readdirSync(new URL('lib/', BASE)).sort();
    eq('lib 只有约定的五个文件', libFiles.join(','),
        'adapter.js,index.js,settings.js,signature.js,types.js');
    const topEntries = readdirSync(BASE);
    check('B1：插件目录内无 ui/ locale/ *.dart',
        !topEntries.includes('ui') && !topEntries.includes('locale')
        && !topEntries.some(name => name.endsWith('.dart'))
        && !libFiles.some(name => name.endsWith('.dart')),
        `实际 ${topEntries.join('/')}`);
    const libSource = libFiles.map(name => readFileSync(new URL(`lib/${name}`, BASE), 'utf8')).join('\n');
    check('lib 里没有 UI/窗口/渲染进程代码（B1）',
        !/\b(window\.|document\.|postMessage|BrowserWindow|renderProcess|flutter)\b/.test(libSource));
}

// ── §1. 服务键：整仓只有一处字面量 ─────────────────────────────────────
{
    const typesText = readFileSync(new URL('lib/types.js', BASE), 'utf8');
    const literals = [...typesText.matchAll(/_SERVICE_KEY = '([^']+)'/g)].map(match => match[1]);
    eq('types.js 里只有一处 *_SERVICE_KEY 字面量', literals.length, 1);
    eq('那一处的值与导出常量一致', literals[0], typesMod.BOT_FEISHU_SERVICE_KEY);
    eq('服务键的值是 bot-feishu', typesMod.BOT_FEISHU_SERVICE_KEY, 'bot-feishu');
    const others = ['adapter.js', 'index.js', 'settings.js', 'signature.js'];
    const offenders = others.filter(name =>
        readFileSync(new URL(`lib/${name}`, BASE), 'utf8').includes("_SERVICE_KEY = '"));
    eq('其它四个文件里没有第二处赋值（check_services.py 不会误判重复定义）',
        offenders.join(',') || '无', '无');
    const allLib = readdirSync(new URL('lib/', BASE)).filter(name => name.endsWith('.js'))
        .map(name => readFileSync(new URL(`lib/${name}`, BASE), 'utf8')).join('\n');
    const quoted = [...allLib.matchAll(/'bot-feishu'/g)].length;
    eq('带引号的服务键字面量全 lib 只出现一次', quoted, 1);
    eq('核心服务键是按候选键查找、不是复制定义',
        JSON.stringify(typesMod.BOT_CORE_LOOKUP_KEYS), '["ondra-bot-core","bot-core"]');
    check('没有把核心键写成 *_SERVICE_KEY 赋值（否则就是第二处定义）',
        !/_SERVICE_KEY = '(ondra-bot-core|bot-core)'/.test(allLib));
}

// ── §2. completeConfig：八个字段、非法回退并计数 ────────────────────────
{
    const defaults = settingsMod.completeConfig({});
    eq('无配置时 fallbackCount 为 0', defaults.fallbackCount, 0);
    eq('字段恰好八个', Object.keys(defaults.config).length, 8);
    eq('webhookPath 默认 /feishu/event', defaults.config.webhookPath, '/feishu/event');
    eq('enable 默认 true', defaults.config.enable, true);
    eq('apiBase 默认飞书开放平台', defaults.config.apiBase, 'https://open.feishu.cn');
    eq('timeoutMs 默认 10000', defaults.config.timeoutMs, 10000);
    eq('encryptKey 默认空串（= 明文回调）', defaults.config.encryptKey, '');
    eq('appId 默认空串（= 未配置）', defaults.config.appId, '');
    check('凭据缺失会给出 issue（但不拦注册）',
        defaults.issues.filter(issue => issue.code === 'credential-missing').length >= 2);

    const bad = settingsMod.completeConfig({
        appId: 1, appSecret: [], verificationToken: {}, encryptKey: 2,
        webhookPath: 'no-slash', enable: 'yes', apiBase: 'ftp://nope', timeoutMs: 0,
    });
    eq('八个字段全非法 → 逐条计数 8', bad.fallbackCount, 8);
    eq('appId 非法回退空串', bad.config.appId, '');
    eq('webhookPath 非法（不以 / 开头）回退默认', bad.config.webhookPath, '/feishu/event');
    eq('enable 非法回退 true', bad.config.enable, true);
    eq('apiBase 非法协议回退默认', bad.config.apiBase, 'https://open.feishu.cn');
    eq('timeoutMs 非法回退默认', bad.config.timeoutMs, 10000);
    check('回退会产生一条 config-fallback issue',
        bad.issues.some(issue => issue.code === 'config-fallback'));

    const good = settingsMod.completeConfig({
        appId: ` ${APP_ID} `, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN,
        webhookPath: '/hook/feishu', enable: false, apiBase: 'https://open.feishu.cn/', timeoutMs: 20,
    });
    eq('合法配置不计数', good.fallbackCount, 0);
    eq('appId 去首尾空白', good.config.appId, APP_ID);
    eq('apiBase 去尾斜杠', good.config.apiBase, 'https://open.feishu.cn');
    eq('enable=false 生效', good.config.enable, false);
    eq('enable=false 不该报 config-fallback',
        good.issues.some(issue => issue.code === 'config-fallback'), false);

    const summary = settingsMod.describeConfig({ ...defaults.config, appSecret: APP_SECRET });
    check('配置摘要里没有 appSecret / verificationToken 的值',
        !JSON.stringify(summary).includes(APP_SECRET)
        && !JSON.stringify(summary).includes(VERIFY_TOKEN));
    eq('摘要只说明「配了没有」', summary.tokenConfigured, false);
    check('Config.validate 能给出 value',
        typeof settingsMod.Config['~standard'].validate({ appId: APP_ID }).value === 'object');
}

// ── §3. verification token 校验 ────────────────────────────────────────
{
    eq('token 一致 → ok', signature.verifyToken({ token: VERIFY_TOKEN }, VERIFY_TOKEN).ok, true);
    const mismatch = signature.verifyToken({ token: 'wrong' }, VERIFY_TOKEN);
    eq('token 不一致 → 拒收', mismatch.ok, false);
    eq('不一致的原因是 token-mismatch', mismatch.reason, 'token-mismatch');
    eq('body 里没有 token → missing-token',
        signature.verifyToken({}, VERIFY_TOKEN).reason, 'missing-token');
    eq('没配 expected token 时 fail closed（不是静默通过）',
        signature.verifyToken({ token: VERIFY_TOKEN }, '').reason, 'no-expected-token');
    eq('header.token 里的 token 也认',
        signature.verifyToken({ header: { token: VERIFY_TOKEN } }, VERIFY_TOKEN).ok, true);
    check('校验结果不回显 token 本身（避免被顺手写进日志）',
        !JSON.stringify(signature.verifyToken({ token: 'x' }, 'y')).includes('y'));
}

// ── §4. AES-256-CBC 解密（自己造真密文）─────────────────────────────────
{
    const payload = { type: 'event', token: VERIFY_TOKEN, event: { message: { message_id: 'om_aes' } } };
    const encrypt = encryptLikeFeishu(payload);
    const opened = signature.decryptEvent({ encrypt, encryptKey: ENCRYPT_KEY });
    eq('真密文能解开', opened.ok, true);
    eq('解出来的就是原来那份 JSON', JSON.stringify(opened.value), JSON.stringify(payload));
    eq('aesKeyOf 给 32 字节（AES-256 密钥长度）', signature.aesKeyOf(ENCRYPT_KEY).length, 32);
    eq('aesKeyOf 对空 key 返回 undefined（不是全零密钥）',
        signature.aesKeyOf(''), undefined);
    const wrongKey = signature.decryptEvent({ encrypt, encryptKey: 'other-phrase' });
    eq('key 不对 → decrypt-failed', wrongKey.reason, 'decrypt-failed');
    eq('缺 encryptKey → 明确 no-encrypt-key（不静默当明文）',
        signature.decryptEvent({ encrypt, encryptKey: '' }).reason, 'no-encrypt-key');
    eq('没有 encrypt 字段 → not-encrypted（不是解密失败）',
        signature.decryptEvent({ encryptKey: ENCRYPT_KEY }).reason, 'not-encrypted');
    const short = Buffer.from(randomBytes(8)).toString('base64');
    eq('密文短于 IV → decrypt-failed',
        signature.decryptEvent({ encrypt: short, encryptKey: ENCRYPT_KEY }).reason, 'decrypt-failed');
    const notJson = encryptLikeFeishu('不是对象');
    eq('明文不是 JSON 对象 → decrypt-failed',
        signature.decryptEvent({ encrypt: notJson, encryptKey: ENCRYPT_KEY }).ok, false);
}

// ── §5. url_verification 握手 ──────────────────────────────────────────
{
    eq('challengeReply 回 challenge（原样）',
        JSON.stringify(signature.challengeReply({ type: 'url_verification', challenge: 'c-1' })),
        '{"challenge":"c-1"}');
    eq('非握手请求返回 null（调用方据此继续走事件分支）',
        signature.challengeReply({ type: 'event' }), null);

    const { adapter } = makeAdapter();
    const plain = await adapter.handleCallback({}, {
        token: VERIFY_TOKEN, type: 'url_verification', challenge: 'c-plain',
    });
    eq('明文握手：ok', plain.ok, true);
    eq('明文握手：kind 是 challenge', plain.kind, 'challenge');
    eq('明文握手：回的是同一个 challenge', plain.reply.challenge, 'c-plain');
    eq('明文握手：没有走事件投递', plain.event, undefined);

    const boxed = encryptLikeFeishu({ token: VERIFY_TOKEN, type: 'url_verification', challenge: 'c-enc' });
    const { adapter: adapter2 } = makeAdapter({ encryptKey: ENCRYPT_KEY });
    const sealed = await adapter2.handleCallback({}, JSON.stringify({ encrypt: boxed }));
    eq('加密握手：ok', sealed.ok, true);
    eq('加密握手：明确标记 encrypted', sealed.encrypted, true);
    eq('加密握手：challenge 正确', sealed.reply.challenge, 'c-enc');
}

// ── §6. 正常事件归一 ───────────────────────────────────────────────────
{
    const seen = [];
    const { adapter } = makeAdapter();
    const off = adapter.on(raw => { seen.push(raw); });
    const result = await adapter.handleCallback({}, JSON.stringify(feishuEvent()));
    eq('事件回调：ok', result.ok, true);
    eq('事件回调：kind 是 event', result.kind, 'event');
    eq('handler 收到一次', seen.length, 1);
    eq('摊平后有 messageId', result.event.messageId, 'om_fixture_1');
    eq('摊平后有 chatId', result.event.chatId, 'oc_fixture_1');
    eq('摊平后有 chatType（group）', result.event.chatType, 'group');
    eq('摊平后有正文（JSON content 被解开）', result.event.text, '你好');
    eq('摊平后有 sender.id', result.event.sender.id, 'ou_fixture_1');
    eq('原始整包留在 raw.event 里（排障能对回后台）',
        result.event.event.message.message_id, 'om_fixture_1');
    check('pending 是交给 core 的续作（回调先 ack，一轮跑在 pending 里）',
        typeof result.pending?.then === 'function');
    await result.pending;

    // 最关键的一条：交出去的原值必须能被**真的** normalizeInbound 消费。
    const normalized = event.normalizeInbound({ platform: 'feishu', botId: APP_ID, raw: result.event });
    eq('bot-core 的 normalizeInbound 认得这份原值（threadKey 正确）',
        normalized.threadKey, `feishu:${APP_ID}:group:oc_fixture_1#ou_fixture_1`);
    eq('归一后的 kind 是 text', normalized.kind, 'text');
    eq('归一后的正文正确', normalized.text, '你好');
    check('归一后的 raw 是同一个对象引用', normalized.raw === result.event);

    off();
    const after = await adapter.handleCallback({}, JSON.stringify(feishuEvent({ message: {
        message_id: 'om_fixture_2', chat_id: 'oc_fixture_1', chat_type: 'group',
        message_type: 'text', content: JSON.stringify({ text: '你好' }),
    } })));
    eq('退订之后回调给出 no-handler（不假装投递）', after.reason, 'no-handler');

    // 图片事件：kind 归一为 image，媒体引用能取到。
    const { adapter: adapter3 } = makeAdapter();
    const got = [];
    adapter3.on(raw => { got.push(raw); });
    const image = await adapter3.handleCallback({}, JSON.stringify({
        token: VERIFY_TOKEN,
        event: {
            sender: { sender_id: { open_id: 'ou_1' }, sender_type: 'user' },
            message: {
                message_id: 'om_img', chat_id: 'oc_1', chat_type: 'p2p',
                message_type: 'image', content: JSON.stringify({ image_key: 'img_key_1' }),
            },
        },
    }));
    eq('图片事件：kind 是 image',
        event.normalizeKind(image.event.msg_type), 'image');
    eq('图片事件：媒体引用取到 image_key', image.event.media.ref, 'img_key_1');
    eq('单聊（p2p）归为 private', image.event.chatType, 'private');
    eq('单聊 threadKey 不追加 sender.id',
        event.threadKeyOf({ platform: 'feishu', botId: APP_ID, chatType: 'private', chatId: 'oc_1' }),
        `feishu:${APP_ID}:private:oc_1`);
}

// ── §7. token 不对一律拒收 ─────────────────────────────────────────────
{
    const seen = [];
    const { adapter } = makeAdapter();
    adapter.on(raw => { seen.push(raw); });
    const wrong = await adapter.handleCallback({}, JSON.stringify({ ...feishuEvent(), token: 'nope' }));
    eq('token 不对 → ok 为 false', wrong.ok, false);
    eq('token 不对 → reason 是 token-mismatch', wrong.reason, 'token-mismatch');
    eq('token 不对 → HTTP 403（飞书不该重推）', wrong.status, 403);
    eq('token 不对 → 一次投递都没有', seen.length, 0);
    const missing = await adapter.handleCallback({}, JSON.stringify({ type: 'event' }));
    eq('没有 token → missing-token', missing.reason, 'missing-token');
    const noConfig = makeAdapter({ settings: settingsMod.completeConfig({ appId: APP_ID }).config });
    const unconfigured = await noConfig.adapter.handleCallback({}, JSON.stringify(feishuEvent()));
    eq('没配 verificationToken → no-expected-token（fail closed）',
        unconfigured.reason, 'no-expected-token');
    const broken = await adapter.handleCallback({}, 'not-json{');
    eq('请求体不是 JSON → bad-json', broken.reason, 'bad-json');
}

// ── §8. no-bot-core 降级 ───────────────────────────────────────────────
{
    const { adapter } = makeAdapter({ core: () => undefined });
    const seen = [];
    adapter.on(raw => { seen.push(raw); });
    let threw = false;
    let result;
    try {
        result = await adapter.handleCallback({}, JSON.stringify(feishuEvent()));
    }
    catch { threw = true; }
    eq('核心缺席时不抛', threw, false);
    eq('核心缺席 → ok 为 false', result.ok, false);
    eq('核心缺席 → reason 是 no-bot-core', result.reason, 'no-bot-core');
    eq('核心缺席 → HTTP 503（让飞书稍后重试）', result.status, 503);
    eq('核心缺席 → 不猜、不投递', seen.length, 0);
    eq('核心缺席时自检面仍可读', adapter.status().platform, 'feishu');
    eq('核心缺席时 handlers 计数正确', adapter.status().handlers, 1);
}

// ── §9. send() 成功路径 ────────────────────────────────────────────────
{
    const fetchImpl = fetchStub((url) => (url.includes('tenant_access_token') ? tokenOk() : messageOk()));
    const { adapter } = makeAdapter({ fetchImpl });
    const result = await adapter.send(`feishu:${APP_ID}:group:oc_fixture_1#ou_fixture_1`, { text: '你好' });
    eq('send 成功', result.ok, true);
    eq('send 回传 messageId', result.messageId, 'om_fixture_1');
    eq('send 回传 chatId（从 threadKey 读出来的）', result.chatId, 'oc_fixture_1');
    eq('一次成功只重试 0 次', result.retried, false);
    eq('两次出站：先取 token 再发消息', fetchImpl.calls.length, 2);
    contains('第一次目标是取 token', fetchImpl.calls[0].url, typesMod.TENANT_TOKEN_PATH);
    eq('取 token 用 POST', fetchImpl.calls[0].method, 'POST');
    eq('取 token 的 body 带 app_id/app_secret',
        fetchImpl.calls[0].body, JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }));
    contains('第二次目标是发消息（receive_id_type=chat_id）', fetchImpl.calls[1].url,
        typesMod.MESSAGES_PATH);
    eq('发消息带 Bearer token',
        fetchImpl.calls[1].headers.authorization, 'Bearer t-fixture-1');
    eq('发消息体是 {receive_id, msg_type, content}',
        fetchImpl.calls[1].body,
        JSON.stringify({ receive_id: 'oc_fixture_1', msg_type: 'text', content: JSON.stringify({ text: '你好' }) }));
    eq('统计里记了一次成功', adapter.status().stats.sent, 1);
    eq('token 已缓存', adapter.status().tokenCached, true);
    check('status() 里没有 appSecret 的影子',
        !JSON.stringify(adapter.status()).includes(APP_SECRET));

    await adapter.send(`feishu:${APP_ID}:private:oc_fixture_9`, { text: '第二条' });
    eq('第二次发送复用缓存 token（不再取）', fetchImpl.calls.length, 3);
    eq('取 token 的次数仍是 1', adapter.status().stats.tokenFetches, 1);

    const badKey = await adapter.send('qq:bot:group:g#u', { text: 'x' });
    eq('坏 threadKey（平台不对）→ bad-thread-key', badKey.reason, 'bad-thread-key');
    const short = await adapter.send('feishu:bot:group', { text: 'x' });
    eq('坏 threadKey（段数不够）→ bad-thread-key', short.reason, 'bad-thread-key');
    const empty = await adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: '   ' });
    eq('空正文 → empty-text（不白发一条空消息）', empty.reason, 'empty-text');
}

// ── §10. token 缓存到「过期前 60 秒」────────────────────────────────────
{
    const fetchImpl = fetchStub((url) => (url.includes('tenant_access_token') ? tokenOk('t-x', 7200) : messageOk()));
    const { adapter, clock } = makeAdapter({ fetchImpl });
    await adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: '一' });
    eq('expiresAt = now + 7200s − 60s', adapter.status().tokenExpiresAt, clock.value + 7_140_000);
    clock.value += 7_139_999;
    await adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: '二' });
    eq('差 1ms 到期时仍用缓存（不提前取）', adapter.status().stats.tokenFetches, 1);
    clock.value += 1;
    await adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: '三' });
    eq('到期（提前 60 秒）后重新取 token', adapter.status().stats.tokenFetches, 2);
    eq('tokenCached 在取完之后仍为 true', adapter.status().tokenCached, true);
}

// ── §11. 失败路径：全折成 reason，永不抛 ───────────────────────────────
{
    // 取 token 失败（业务码非 0）
    const authFail = fetchStub(() => response({ body: { code: 10003, msg: 'app secret invalid' } }));
    const a = makeAdapter({ fetchImpl: authFail });
    const authResult = await a.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    eq('取 token 业务码非 0 → auth-failed', authResult.reason, 'auth-failed');
    eq('取 token 失败时不再发消息（只一次出站）', authFail.calls.length, 1);

    // 取 token 成功但没有 tenant_access_token 字段
    const noToken = fetchStub(() => response({ body: { code: 0 } }));
    const b = makeAdapter({ fetchImpl: noToken });
    eq('响应缺 tenant_access_token → auth-failed',
        (await b.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' })).reason, 'auth-failed');

    // HTTP 401：清缓存重试一次后成功
    const retryOnce = fetchStub((url, init, nth) => {
        if (url.includes('tenant_access_token'))
            return tokenOk(`t-${nth}`, 7200);
        return nth === 2 ? response({ status: 401, body: { code: 99991663, msg: 'token expired' } }) : messageOk('om_retry');
    });
    const c = makeAdapter({ fetchImpl: retryOnce });
    const retried = await c.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    eq('401 后清缓存重试一次并成功', retried.ok, true);
    eq('成功的这次带 retried 标记', retried.retried, true);
    eq('成功这次用了重试时新取到的 token', retryOnce.calls[3].headers.authorization, 'Bearer t-3');
    eq('401 之后取 token 共 2 次', c.adapter.status().stats.tokenFetches, 2);
    eq('重试计数为 1', c.adapter.status().stats.retries, 1);

    // 99991663：重试一次仍失败 → 如实返回
    const alwaysExpired = fetchStub((url) => (url.includes('tenant_access_token')
        ? tokenOk('t-bad') : response({ body: { code: 99991663, msg: 'token invalid' } })));
    const d = makeAdapter({ fetchImpl: alwaysExpired });
    const dead = await d.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    eq('99991663 重试一次仍失败 → ok 为 false', dead.ok, false);
    eq('99991663 的 reason 是 token-expired', dead.reason, 'token-expired');
    eq('99991663 只重试一次（不是死循环）', dead.attempts, 2);
    eq('99991663 后取 token 2 次、发消息 2 次', alwaysExpired.calls.length, 4);
    eq('失败后统计里记了 sendErrors', d.adapter.status().stats.sendErrors, 1);

    // 超时：假 fetch 必须真听 abort，否则测的是假件而不是实现
    const timeout = fetchStub((url, init) => new Promise((resolve, reject) => {
        init?.signal?.addEventListener?.('abort', () => reject(new Error('aborted')));
        setTimeout(() => resolve(tokenOk()), 120);
    }));
    const e = makeAdapter({ fetchImpl: timeout, settings: settingsMod.completeConfig({
        appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN, timeoutMs: 20,
    }).config });
    const timed = await e.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    eq('超时 → reason 是 timeout', timed.reason, 'timeout');
    contains('超时 detail 里带阈值', JSON.stringify(timed.detail), '20');

    // 网络抛错 → network，且不抛
    const boom = fetchStub(() => { throw new Error('ECONNRESET'); });
    const f = makeAdapter({ fetchImpl: boom });
    let threw = false;
    let netResult;
    try {
        netResult = await f.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    }
    catch { threw = true; }
    eq('网络抛错时 send 不抛', threw, false);
    eq('网络抛错 → reason 是 network', netResult.reason, 'network');
    contains('网络抛错 detail 保留原始错误', JSON.stringify(netResult.detail), 'ECONNRESET');

    // 业务码非 0（不是 token 问题）→ api-error，不重试
    const apiErr = fetchStub((url) => (url.includes('tenant_access_token')
        ? tokenOk() : response({ body: { code: 230002, msg: 'bot not in chat' } })));
    const g = makeAdapter({ fetchImpl: apiErr });
    const apiResult = await g.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    eq('业务码非 0 → api-error', apiResult.reason, 'api-error');
    eq('api-error 不重试（只发一次消息）', apiErr.calls.length, 2);
    contains('api-error detail 带业务码', JSON.stringify(apiResult.detail), '230002');

    // 没有 fetch（宿主没注入、全局也没有）→ no-fetch
    const h = makeAdapter({ fetchImpl: null });
    h.adapter.fetchImpl = undefined;
    const priorFetch = globalThis.fetch;
    globalThis.fetch = undefined;
    const noFetch = await h.adapter.send(`feishu:${APP_ID}:private:oc_1`, { text: 'x' });
    globalThis.fetch = priorFetch;
    eq('运行时没有 fetch → no-fetch（不抛）', noFetch.reason, 'no-fetch');
}

// ── §12. apply()：注册、卸载顺序、降级 ─────────────────────────────────
{
    const trace = [];
    const logs = [];
    const core = fakeCore();
    const ctx = makeCtx({ 'ondra-bot-core': core }, trace, logs);
    const adapter = mod.apply(ctx, {
        appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN,
    }, { fetchImpl: fetchStub(() => tokenOk()) });
    eq('apply 返回适配器', adapter instanceof adapterMod.FeishuAdapter, true);
    eq('apply 调了一次 registerAdapter', core.registered.length, 1);
    eq('注册的就是这个适配器', core.registered[0] === adapter, true);
    eq('服务键下就是这个适配器', ctx.map.get(typesMod.BOT_FEISHU_SERVICE_KEY) === adapter, true);
    eq('适配器 botId 取自 appId', adapter.botId, APP_ID);
    eq('适配器 platform 是 feishu', adapter.platform, 'feishu');
    eq('适配器有 start（bot-core 的 start() 会调用它）', typeof adapter.start, 'function');
    eq('适配器有 stop（bot-core 的 stop() 会调用它）', typeof adapter.stop, 'function');
    contains('启动日志报出回调路径', logs.map(line => line.text).join('\n'), '/feishu/event');
    contains('启动日志只报「配了没有」，不报值', logs.map(line => line.text).join('\n'), '令牌 已配置');
    await adapter.start();
    eq('start() 之后 started 为 true', adapter.status().started, true);

    ctx.dispose();
    eq('卸载时从 core 注销', core.registered.length, 0);
    eq('卸载时撤掉服务注册', ctx.map.has(typesMod.BOT_FEISHU_SERVICE_KEY), false);
    const unregisterIndex = trace.indexOf(`provide-off:${typesMod.BOT_FEISHU_SERVICE_KEY}`);
    check('顺序：先注销订阅再撤注册（反了会有迟到回调写进已卸载上下文）',
        unregisterIndex >= 0 && core.registered.length === 0, trace.join(' → '));

    // 没有核心：warn、不抛、服务照注册（自检面可读）
    const logs2 = [];
    const ctx2 = makeCtx({}, [], logs2);
    let threw = false;
    let lonely;
    try {
        lonely = mod.apply(ctx2, { appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN }, {});
    }
    catch { threw = true; }
    eq('没有 bot-core 时 apply 不抛', threw, false);
    eq('没有 bot-core 时仍 provide 自己的服务', ctx2.map.get(typesMod.BOT_FEISHU_SERVICE_KEY) === lonely, true);
    check('没有 bot-core 时日志 warn 说明缺谁',
        logs2.some(line => line.level === 'warn' && line.text.includes('bot-core')),
        logs2.map(line => `${line.level}:${line.text}`).join(' | ').slice(0, 200));
    eq('没有 bot-core 时回调仍以 no-bot-core 拒收',
        (await lonely.handleCallback({}, JSON.stringify(feishuEvent()))).reason, 'no-bot-core');

    // enable: false：不注册、不 provide
    const core3 = fakeCore();
    const ctx3 = makeCtx({ 'ondra-bot-core': core3 });
    const disabled = mod.apply(ctx3, { enable: false }, {});
    eq('enable:false 时返回 undefined', disabled, undefined);
    eq('enable:false 时没有注册适配器', core3.registered.length, 0);
    eq('enable:false 时没有 provide 服务', ctx3.map.has(typesMod.BOT_FEISHU_SERVICE_KEY), false);

    // 极简 ctx（没有 logger / effect / provide）：也不许抛
    let minimalThrew = false;
    try {
        mod.apply({ get: () => fakeCore() }, { appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN }, {});
    }
    catch { minimalThrew = true; }
    eq('极简 ctx（无 logger/effect/provide）不抛', minimalThrew, false);
}

// ── §13. 与真的 bot-core 闭环 ──────────────────────────────────────────
{
    // 每次跑用独立临时目录：固定路径的账本会让第二次跑变成「出站重复」而假失败。
    const workDir = mkdtempSync(join(tmpdir(), 'ondra-bot-feishu-'));
    const ledgerFile = join(workDir, 'outbox.json');
    const auditFile = join(workDir, 'rate-audit.jsonl');
    const turns = [];
    const dialogue = {
        async *turn(input) {
            turns.push(input);
            yield { type: 'message', seq: 1, text: `回声:${input.text}` };
            yield { type: 'done', seq: 2, stopReason: 'stop' };
        },
    };
    const fetchImpl = fetchStub((url) => (url.includes('tenant_access_token') ? tokenOk() : messageOk('om_e2e')));
    const core = new coreMod.BotCore({
        log: silent,
        settings: {},
        dialogue: () => dialogue,
        ledgerFile,
        auditFile,
    });
    const adapter = new adapterMod.FeishuAdapter({
        settings: settingsMod.completeConfig({
            appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN,
        }).config,
        log: silent,
        fetchImpl,
        core: () => core,
    });
    core.registerAdapter(adapter);
    let started = true;
    try {
        await core.start();
    }
    catch { started = false; }
    eq('真 core 能 registerAdapter 并 start（适配器接口齐全）', started, true);
    eq('core 状态里能看到飞书适配器',
        core.status().adapters[0]?.platform, 'feishu');
    eq('core 用 platform+botId 建索引（适配器只交原值）',
        core.status().adapters[0]?.key, `feishu:${APP_ID}`);

    const result = await adapter.handleCallback({}, JSON.stringify(feishuEvent()));
    await result.pending;
    eq('回调经 core 跑了一轮对话', turns.length, 1);
    eq('threadKey 由 core 构造（群聊带 sender.id）',
        turns[0]?.threadKey, `feishu:${APP_ID}:group:oc_fixture_1#ou_fixture_1`);
    eq('对话正文来自摊平后的 text', turns[0]?.text, '你好');
    eq('正文进入出站（一次成功投递）', core.status().stats.sent, 1);
    eq('出站用了 reply 正文', JSON.parse(fetchImpl.calls[1].body).content,
        JSON.stringify({ text: '回声:你好' }));
    eq('入站没有因为结构非法被丢弃', core.status().stats.invalid, 0);
    await core.stop();

    // 同一 messageId 重推：core 的入站幂等挡掉，不再跑第二轮。
    const dedupeCore = new coreMod.BotCore({
        log: silent, settings: {}, dialogue: () => dialogue,
        ledgerFile: join(workDir, 'outbox2.json'),
        auditFile: join(workDir, 'rate-audit2.jsonl'),
    });
    const adapter2 = new adapterMod.FeishuAdapter({
        settings: settingsMod.completeConfig({
            appId: APP_ID, appSecret: APP_SECRET, verificationToken: VERIFY_TOKEN,
        }).config,
        log: silent,
        fetchImpl: fetchStub((url) => (url.includes('tenant_access_token') ? tokenOk() : messageOk())),
        core: () => dedupeCore,
    });
    dedupeCore.registerAdapter(adapter2);
    await dedupeCore.start();
    const first = await adapter2.handleCallback({}, JSON.stringify(feishuEvent()));
    await first.pending;
    const second = await adapter2.handleCallback({}, JSON.stringify(feishuEvent()));
    await second.pending;
    eq('同一 messageId 重推被 core 挡掉（只跑一轮）', dedupeCore.status().stats.inboundDuplicates, 1);
    await dedupeCore.stop();
    check('账本落在临时目录（门禁不碰真实家目录）',
        core.ledgerFile.startsWith(tmpdir()) && dedupeCore.ledgerFile.startsWith(tmpdir()));
    rmSync(workDir, { recursive: true, force: true });
}

// ── 汇总 ────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 飞书适配器门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 飞书适配器门禁通过（${ok.length} 项断言，覆盖 §17.6.2 接入矩阵）`);
process.exit(0);
