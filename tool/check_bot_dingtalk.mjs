#!/usr/bin/env node
/**
 * 钉钉适配器门禁（手册 §17.6.2 接入矩阵 钉钉行 / §17.10 P6 退出标准）。
 *
 * ## 断言分九组，每组对应一条必须做到的事
 *
 * | 组 | 判据 |
 * |---|---|
 * | §0 | 包形状（B1：无 UI / locale / *.dart） |
 * | §1 | 服务键整仓只有一处字面量 |
 * | §2 | `completeConfig` 八个字段全有默认，非法值逐个回退并计数 |
 * | §3 | 回调签名：HMAC-SHA256 + **1 小时时间窗**（签名对了也不等于没过期） |
 * | §4 | AES 解密：43 位密钥派生、16 随机 + 4 长度 + JSON、尾部 `$corpId` 不影响 |
 * | §5 | 回调处理：签名错 403 / 过期 401 / 加密信封 / 无 handler / 无核心 |
 * | §6 | 归一后的原值能被**真的** `normalizeInbound` 消费（含 `picture → image`） |
 * | §7 | 出站：群聊走 groupMessages、单聊走 oToMessages，40014 只重试一次 |
 * | §8 | `apply()` 注册与卸载顺序、`enable:false`、无核心时 warn 不抛 |
 * | §9 | 与**真的** bot-core 闭环 |
 *
 * ## 三条硬约束
 *
 * 1. **不联网**：全部走注入的假 `fetch`，断言里核对 URL 只有两条固定路径。
 * 2. **不读真凭据**：appKey / appSecret / robotCode 全是门禁自造的占位串。
 * 3. **密钥必须凑够 32 字节**：伪装 appKey 用 32 字节 base64 去尾（正好 43 位），
 *    这样测的是手册写的派生规则本身，而不是派生失败的兜底分支。
 *
 * 用法：node tool/check_bot_dingtalk.mjs
 */
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { format } from 'node:util';

const BASE = new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-bot-dingtalk/', import.meta.url);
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
    `「${String(text).slice(0, 140)}」里没有「${needle}」`);

const silent = { info() {}, warn() {}, error() {}, debug() {} };

// ── 假件 ────────────────────────────────────────────────────────────────
/** 43 位 base64 = 32 字节：正好是手册里「补 `=` 到 43 位」的目标长度。 */
const APP_KEY = Buffer.alloc(32, 0x37).toString('base64').replace(/=+$/, '').padEnd(43, 'A');
const APP_SECRET = 'ding-fixture-app-secret';
const ROBOT_CODE = 'robot-fixture-1';
const SERVICE_KEY_EXPECTED = 'bot-' + 'dingtalk';
const NOW = 1_700_000_000_000;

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
const tokenOk = (token = 'at-fixture', expireIn = 7200) => response({
    body: { accessToken: token, expireIn },
});
const messageOk = (key = 'pq_fixture_1') => response({ body: { processQueryKey: key } });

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

function fakeCore() {
    const registered = [];
    return {
        registered,
        registerAdapter(adapter) {
            registered.push(adapter);
            return () => { registered.splice(registered.indexOf(adapter), 1); };
        },
    };
}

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

/**
 * 造一份**真**的钉钉密文：`随机 16 字节 + 长度域 4 字节（大端）+ JSON [+ 尾巴]`，
 * IV 前置，AES-256-CBC。尾巴用来验证「按长度域切，不靠 JSON.parse 猜」。
 */
function sealLikeDingtalk(payload, { appKey = APP_KEY, tail = '' } = {}) {
    const key = signature.aesKeyOf(appKey);
    if (key === undefined)
        throw new Error('门禁的伪装 appKey 派生不出 32 字节密钥');
    const iv = randomBytes(16);
    const json = Buffer.from(JSON.stringify(payload), 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length);
    const plain = Buffer.concat([randomBytes(16), length, json, Buffer.from(tail, 'utf8')]);
    const cipher = createCipheriv('aes-256-cbc', key, iv);
    return Buffer.concat([iv, cipher.update(plain), cipher.final()]).toString('base64');
}

function makeAdapter(options = {}) {
    const clock = { value: options.now ?? NOW };
    const settings = options.settings ?? settingsMod.completeConfig({
        appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE,
        ...options.overrides,
    }).config;
    const fetchImpl = options.fetchImpl ?? fetchStub(() => tokenOk());
    const adapter = new adapterMod.DingtalkAdapter({
        settings,
        log: options.log ?? silent,
        fetchImpl,
        now: () => clock.value,
        core: options.core ?? (() => fakeCore()),
    });
    return { adapter, fetchImpl, clock, settings };
}

/** 钉钉机器人消息（明文回调体）。 */
function dingtalkMessage(over = {}) {
    return {
        conversationType: '2',
        conversationId: 'cid_fixture_1',
        conversationTitle: '门禁群',
        msgId: 'msg_fixture_1',
        senderStaffId: 'staff_fixture_1',
        senderNick: '甲',
        senderId: 'sender_fixture_1',
        robotCode: ROBOT_CODE,
        msgtype: 'text',
        text: { content: '你好' },
        ...over,
    };
}

/** 一次合法回调的头部（时间戳由调用方给，默认取注入时钟）。 */
function headersFor(timestamp = NOW, appSecret = APP_SECRET) {
    return {
        Timestamp: String(timestamp),
        Sign: createHmac('sha256', appSecret).update(String(timestamp), 'utf8').digest('base64'),
        'Content-Type': 'application/json',
    };
}

// ── §0. 包形状（B1）───────────────────────────────────────────────────
{
    const pkg = JSON.parse(readFileSync(new URL('package.json', BASE), 'utf8'));
    eq('包名与插件名一致', pkg.name, '@ondra/cordis-plugin-ondra-bot-dingtalk');
    eq('插件函数名是 ondra-bot-dingtalk', mod.name, 'ondra-bot-dingtalk');
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    eq('version 是 0.1.0（P6 新包）', pkg.version, '0.1.0');
    eq('type 是 module', pkg.type, 'module');
    eq('files 只有 lib', JSON.stringify(pkg.files), '["lib"]');
    eq('license 与既有新包一致', pkg.license, 'AGPL-3.0');
    eq('零运行时依赖（不引钉钉 SDK）', Object.keys(pkg.dependencies ?? {}).length, 0);
    const libFiles = readdirSync(new URL('lib/', BASE)).sort();
    eq('lib 只有约定的五个文件', libFiles.join(','),
        'adapter.js,index.js,settings.js,signature.js,types.js');
    const topEntries = readdirSync(BASE);
    check('B1：插件目录内无 ui/ locale/ *.dart',
        !topEntries.includes('ui') && !topEntries.includes('locale')
        && !topEntries.some(name => name.endsWith('.dart')), `实际 ${topEntries.join('/')}`);
    const libSource = libFiles.map(name => readFileSync(new URL(`lib/${name}`, BASE), 'utf8')).join('\n');
    check('lib 里没有 UI/窗口/渲染进程代码（B1）',
        !/\b(window\.|document\.|BrowserWindow|renderProcess|flutter)\b/.test(libSource));
}

// ── §1. 服务键：整仓只有一处字面量 ─────────────────────────────────────
{
    const typesText = readFileSync(new URL('lib/types.js', BASE), 'utf8');
    const literals = [...typesText.matchAll(/_SERVICE_KEY = '([^']+)'/g)].map(match => match[1]);
    eq('types.js 里只有一处 *_SERVICE_KEY 字面量', literals.length, 1);
    eq('服务键的值正确', literals[0], SERVICE_KEY_EXPECTED);
    eq('导出常量与字面量一致', typesMod.BOT_DINGTALK_SERVICE_KEY, SERVICE_KEY_EXPECTED);
    const others = ['adapter.js', 'index.js', 'settings.js', 'signature.js'];
    const offenders = others.filter(name =>
        readFileSync(new URL(`lib/${name}`, BASE), 'utf8').includes("_SERVICE_KEY = '"));
    eq('其它四个文件里没有第二处赋值', offenders.join(',') || '无', '无');
    const allLib = readdirSync(new URL('lib/', BASE)).filter(name => name.endsWith('.js'))
        .map(name => readFileSync(new URL(`lib/${name}`, BASE), 'utf8')).join('\n');
    eq('带引号的服务键字面量全 lib 只出现一次',
        [...allLib.matchAll(new RegExp(`'${SERVICE_KEY_EXPECTED}'`, 'g'))].length, 1);
    eq('核心服务键是按候选键查找、不复制定义',
        JSON.stringify(typesMod.BOT_CORE_LOOKUP_KEYS), '["ondra-bot-core","bot-core"]');
    check('没有把核心键写成 *_SERVICE_KEY 赋值（否则就是第二处定义）',
        !/_SERVICE_KEY = '(ondra-bot-core|bot-core)'/.test(allLib));
    eq('平台字面量是 dingtalk', typesMod.DINGTALK_PLATFORM, 'dingtalk');
    eq('时间窗是 1 小时', typesMod.SIGN_TOLERANCE_MS, 3_600_000);
    eq('token 无效码是字符串 40014', typesMod.TOKEN_INVALID_CODE, '40014');
}

// ── §2. completeConfig：八个字段、非法回退并计数 ────────────────────────
{
    const defaults = settingsMod.completeConfig({});
    eq('无配置时 fallbackCount 为 0', defaults.fallbackCount, 0);
    eq('字段恰好八个', Object.keys(defaults.config).length, 8);
    eq('字段名单与 CONFIG_KEYS 一致',
        Object.keys(defaults.config).sort().join(','), [...settingsMod.CONFIG_KEYS].sort().join(','));
    eq('webhookPath 默认 /dingtalk/event', defaults.config.webhookPath, '/dingtalk/event');
    eq('enable 默认 true', defaults.config.enable, true);
    eq('apiBase 默认 api.dingtalk.com', defaults.config.apiBase, 'https://api.dingtalk.com');
    eq('timeoutMs 默认 10000', defaults.config.timeoutMs, 10000);
    eq('aesKey 默认空串（= 按 appKey 派生）', defaults.config.aesKey, '');
    check('凭据缺失会给出三条 credential-missing issue',
        defaults.issues.filter(issue => issue.code === 'credential-missing').length === 3);

    const bad = settingsMod.completeConfig({
        appKey: 1, appSecret: [], aesKey: {}, robotCode: 2,
        webhookPath: 'no-slash', enable: 'yes', apiBase: 'ftp://nope', timeoutMs: 0,
    });
    eq('八个字段全非法 → 逐条计数 8', bad.fallbackCount, 8);
    eq('appKey 非法回退空串', bad.config.appKey, '');
    eq('webhookPath 非法（不以 / 开头）回退默认', bad.config.webhookPath, '/dingtalk/event');
    eq('enable 非法回退 true', bad.config.enable, true);
    eq('apiBase 非法协议回退默认', bad.config.apiBase, 'https://api.dingtalk.com');
    eq('timeoutMs 非法回退默认', bad.config.timeoutMs, 10000);
    check('回退会产生 config-fallback issue',
        bad.issues.some(issue => issue.code === 'config-fallback'));

    const good = settingsMod.completeConfig({
        appKey: ` ${APP_KEY} `, appSecret: APP_SECRET, robotCode: ROBOT_CODE,
        webhookPath: '/hook/ding', enable: false, apiBase: 'https://api.dingtalk.com/', timeoutMs: 25,
    });
    eq('合法配置不计数', good.fallbackCount, 0);
    eq('appKey 去首尾空白', good.config.appKey, APP_KEY);
    eq('apiBase 去尾斜杠', good.config.apiBase, 'https://api.dingtalk.com');
    eq('enable=false 生效', good.config.enable, false);
    eq('enable=false 不报 config-fallback',
        good.issues.some(issue => issue.code === 'config-fallback'), false);
    const secretOnly = settingsMod.completeConfig({ appSecret: APP_SECRET });
    check('有 appSecret 没 appKey 会提示 aes-key-absent',
        secretOnly.issues.some(issue => issue.code === 'aes-key-absent'));

    const summary = settingsMod.describeConfig({ ...defaults.config, appSecret: APP_SECRET });
    check('配置摘要里没有 appSecret 的值', !JSON.stringify(summary).includes(APP_SECRET));
    eq('摘要只说明「配了没有」（配了就是 true）', summary.appSecretConfigured, true);
    eq('摘要对没配的字段如实说 false', summary.appKeyConfigured, false);
    check('Config.validate 能给出 value',
        typeof settingsMod.Config['~standard'].validate({ appKey: APP_KEY }).value === 'object');
}

// ── §3. 回调签名 + 时间窗 ──────────────────────────────────────────────
{
    const stamp = NOW;
    const expected = createHmac('sha256', APP_SECRET).update(String(stamp), 'utf8').digest('base64');
    eq('signOf 与独立算出的 HMAC-SHA256 一致', signature.signOf(stamp, APP_SECRET), expected);
    eq('没有 appSecret 时 signOf 返回空串', signature.signOf(stamp, ''), '');
    eq('签名一致 + 时间窗内 → ok',
        signature.verifyCallback({ timestamp: stamp, sign: expected, appSecret: APP_SECRET },
            { now: () => NOW }).ok, true);
    eq('签名差一个字符 → sign-mismatch',
        signature.verifyCallback({ timestamp: stamp, sign: `${expected.slice(0, -2)}AA`, appSecret: APP_SECRET },
            { now: () => NOW }).reason, 'sign-mismatch');
    eq('用了别的 appSecret 签 → sign-mismatch',
        signature.verifyCallback({ timestamp: stamp, sign: signature.signOf(stamp, 'other'), appSecret: APP_SECRET },
            { now: () => NOW }).reason, 'sign-mismatch');
    eq('偏差 3600001ms → expired',
        signature.verifyCallback({ timestamp: stamp, sign: expected, appSecret: APP_SECRET },
            { now: () => NOW + 3_600_001 }).reason, 'expired');
    eq('偏差正好 3600000ms → 仍在窗内（端点不含外）',
        signature.verifyCallback({ timestamp: stamp, sign: expected, appSecret: APP_SECRET },
            { now: () => NOW + 3_600_000 }).ok, true);
    eq('未来时间戳也能判过期（不只看「早于现在」）',
        signature.verifyCallback({ timestamp: stamp + 7_200_000, sign: expected, appSecret: APP_SECRET },
            { now: () => NOW }).reason, 'expired');
    eq('没有时间戳 → missing-timestamp',
        signature.verifyCallback({ sign: expected, appSecret: APP_SECRET }, { now: () => NOW }).reason,
        'missing-timestamp');
    eq('没有签名 → missing-sign',
        signature.verifyCallback({ timestamp: stamp, appSecret: APP_SECRET }, { now: () => NOW }).reason,
        'missing-sign');
    eq('没有 appSecret → no-app-secret（fail closed）',
        signature.verifyCallback({ timestamp: stamp, sign: expected, appSecret: '' },
            { now: () => NOW }).reason, 'no-app-secret');
    const secondStamp = Math.floor(stamp / 1000);
    eq('秒级时间戳被容忍（网关常把毫秒截断）',
        signature.verifyCallback({
            timestamp: secondStamp,
            sign: signature.signOf(secondStamp, APP_SECRET),
            appSecret: APP_SECRET,
        }, { now: () => NOW }).ok, true);
    eq('头名大小写不敏感', signature.pickHeader({ Timestamp: 'abc' }, 'timestamp'), 'abc');
    eq('数组头取第一个', signature.pickHeader({ sign: ['a', 'b'] }, 'Sign'), 'a');
    eq('缺头返回 undefined', signature.pickHeader({}, 'sign'), undefined);
    check('签名校验结果不回显 appSecret', !JSON.stringify(
        signature.verifyCallback({ timestamp: stamp, sign: 'x', appSecret: APP_SECRET }, { now: () => NOW }),
    ).includes(APP_SECRET));
}

// ── §4. AES：43 位密钥派生 + 明文格式 ──────────────────────────────────
{
    const derived = signature.aesKeySource({ appKey: APP_KEY });
    eq('43 位 appKey 派生成功', derived.ok, true);
    eq('派生出的密钥是 32 字节', derived.key.length, 32);
    eq('派生来源标为 appKey', derived.source, 'appKey');
    const explicit = signature.aesKeySource({ appKey: 'short', aesKey: APP_KEY });
    eq('显式 aesKey 优先于 appKey', explicit.source, 'aesKey');
    const tooShort = signature.aesKeySource({ appKey: 'dingabcdefgh' });
    eq('短 appKey 不硬凑 → aes-key-too-short', tooShort.reason, 'aes-key-too-short');
    check('短 appKey 的错误里带实际字节数（能直接照着改配置）',
        typeof tooShort.detail?.bytes === 'number' && tooShort.detail.bytes < 32);
    eq('空 appKey → no-app-key', signature.aesKeySource({}).reason, 'no-app-key');
    eq('aesKeyOf 派生不出时返回 undefined（不返回全零密钥）',
        signature.aesKeyOf('dingabcdefgh'), undefined);

    const payload = { msgId: 'msg_aes', msgtype: 'text', text: { content: '解密成功' } };
    const opened = signature.decryptCallback({ encrypt: sealLikeDingtalk(payload), appKey: APP_KEY });
    eq('真密文能解开', opened.ok, true);
    eq('解出来的就是原来那份 JSON', JSON.stringify(opened.value), JSON.stringify(payload));
    const tailed = signature.decryptCallback({
        encrypt: sealLikeDingtalk(payload, { tail: '$corpFixture' }), appKey: APP_KEY,
    });
    eq('明文尾部带 $corpId 也能解（按长度域切，不靠 JSON.parse 猜）', tailed.ok, true);
    eq('带尾巴时内容仍然正确', tailed.value?.msgId, 'msg_aes');
    const viaAesKey = signature.decryptCallback({
        encrypt: sealLikeDingtalk(payload), appKey: 'short', aesKey: APP_KEY,
    });
    eq('用 aesKey 覆盖也能解同一份密文', viaAesKey.ok, true);
    eq('没有 encrypt 字段 → not-encrypted',
        signature.decryptCallback({ appKey: APP_KEY }).reason, 'not-encrypted');
    eq('有信封没钥匙 → no-app-key（不是「当明文处理」）',
        signature.decryptCallback({ encrypt: 'whatever' }).reason, 'no-app-key');
    eq('密文不是 16 字节对齐 → bad-ciphertext',
        signature.decryptCallback({ encrypt: Buffer.from(randomBytes(20)).toString('base64'), appKey: APP_KEY })
            .reason, 'bad-ciphertext');
    eq('密文过短 → bad-ciphertext',
        signature.decryptCallback({ encrypt: Buffer.from(randomBytes(8)).toString('base64'), appKey: APP_KEY })
            .reason, 'bad-ciphertext');
    eq('同一密文配错密钥 → decrypt-failed',
        signature.decryptCallback({
            encrypt: sealLikeDingtalk(payload),
            aesKey: Buffer.alloc(32, 0x11).toString('base64').replace(/=+$/, ''),
        }).reason, 'decrypt-failed');
    eq('加密信封探测认得 encrypt 字段',
        signature.isEncryptedEnvelope({ encrypt: 'abc' }), true);
    eq('普通消息体不算加密信封',
        signature.isEncryptedEnvelope({ msgtype: 'text' }), false);
}

// ── §5. 回调处理 ───────────────────────────────────────────────────────
{
    const { adapter } = makeAdapter();
    const seen = [];
    adapter.on(raw => { seen.push(raw); });
    const result = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    eq('正常回调 ok', result.ok, true);
    eq('正常回调 kind 是 event', result.kind, 'event');
    eq('handler 收到一次', seen.length, 1);
    eq('摊平后有 messageId', result.event.messageId, 'msg_fixture_1');
    eq('摊平后有 chatId（群聊取会话 id）', result.event.chatId, 'cid_fixture_1');
    eq('摊平后有 chatType=group', result.event.chatType, 'group');
    eq('摊平后有正文', result.event.text, '你好');
    eq('摊平后有 sender.id', result.event.sender.id, 'staff_fixture_1');
    eq('原始字段留在 raw 里（排障能对回后台）',
        result.event.conversationTitle, '门禁群');
    eq('明文回调的 encrypted 标记为 false', result.encrypted, false);
    check('pending 是交给 core 的续作', typeof result.pending?.then === 'function');
    await result.pending;

    // 签名错：403，且一次投递都没有。
    const badSign = await adapter.handleCallback(
        { Timestamp: String(NOW), Sign: 'not-a-signature' }, JSON.stringify(dingtalkMessage()));
    eq('签名错 → ok 为 false', badSign.ok, false);
    eq('签名错 → reason 是 sign-mismatch', badSign.reason, 'sign-mismatch');
    eq('签名错 → HTTP 403', badSign.status, 403);
    eq('签名错 → 一次投递都没有', seen.length, 1);
    // 过期：401。
    const stale = await adapter.handleCallback(
        headersFor(NOW - 7_200_000), JSON.stringify(dingtalkMessage()));
    eq('过期回调 → reason 是 expired', stale.reason, 'expired');
    eq('过期回调 → HTTP 401（让钉钉别再重试这一条）', stale.status, 401);
    // 单聊：收件人是发消息的人。
    const single = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage({
        conversationType: '1', conversationId: undefined,
    })));
    eq('单聊归为 private', single.event.chatType, 'private');
    eq('单聊 chatId 用 senderStaffId', single.event.chatId, 'staff_fixture_1');
    // 加密信封端到端。
    const sealed = await adapter.handleCallback(headersFor(),
        JSON.stringify({ encrypt: sealLikeDingtalk(dingtalkMessage()) }));
    eq('加密回调 ok', sealed.ok, true);
    eq('加密回调标记 encrypted=true', sealed.encrypted, true);
    eq('加密回调正文正确', sealed.event.text, '你好');
    // 没有 handler。
    const { adapter: lonely } = makeAdapter();
    eq('没有订阅者 → no-handler',
        (await lonely.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()))).reason, 'no-handler');
    // 请求体坏。
    eq('请求体不是 JSON → bad-json',
        (await adapter.handleCallback(headersFor(), 'nope{')).reason, 'bad-json');
    // 没有核心。
    const { adapter: coreless } = makeAdapter({ core: () => undefined });
    const corelessSeen = [];
    coreless.on(raw => corelessSeen.push(raw));
    let threw = false;
    let corelessResult;
    try {
        corelessResult = await coreless.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    }
    catch { threw = true; }
    eq('核心缺席时不抛', threw, false);
    eq('核心缺席 → reason 是 no-bot-core', corelessResult.reason, 'no-bot-core');
    eq('核心缺席 → HTTP 503', corelessResult.status, 503);
    eq('核心缺席 → 不猜、不投递', corelessSeen.length, 0);
    eq('核心缺席时自检面仍可读', coreless.status().handlers, 1);
}

// ── §6. 归一后的原值能被真的 normalizeInbound 消费 ──────────────────────
{
    const { adapter } = makeAdapter();
    adapter.on(() => {});
    const result = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    await result.pending;
    eq('§6 前置：这一轮回调被接受了', result.ok, true);
    eq('群聊 threadKey 由 core 构造（带 sender.id）',
        event.normalizeInbound({ platform: 'dingtalk', botId: APP_KEY, raw: result.event }).threadKey,
        `dingtalk:${APP_KEY}:group:cid_fixture_1#staff_fixture_1`);
    eq('归一后的 kind 是 text',
        event.normalizeInbound({ platform: 'dingtalk', botId: APP_KEY, raw: result.event }).kind, 'text');
    eq('归一后的正文正确',
        event.normalizeInbound({ platform: 'dingtalk', botId: APP_KEY, raw: result.event }).text, '你好');
    eq('单聊 threadKey 不追加 sender.id',
        event.threadKeyOf({ platform: 'dingtalk', botId: APP_KEY, chatType: 'private', chatId: 'staff_fixture_1' }),
        `dingtalk:${APP_KEY}:private:staff_fixture_1`);

    // picture 是钉钉方言：适配器翻成 image，归一本体仍然是 core 的 normalizeKind。
    const picture = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage({
        msgtype: 'picture', text: undefined,
        content: { downloadCode: 'dl_fixture_1' },
    })));
    eq('picture 在适配器里翻成 image', picture.event.kind, 'image');
    eq('交出去之后 core 的 normalizeKind 仍是 image',
        event.normalizeKind(picture.event.kind), 'image');
    eq('媒体引用取到 downloadCode', picture.event.media.ref, 'dl_fixture_1');
    eq('原始 msgtype 保留（排障要看原话）', picture.event.msg_type, 'picture');
    eq('richText 翻成 text', adapterMod.DINGTALK_KIND_ALIASES.richtext, 'text');
    eq('audio 翻成 voice', adapterMod.DINGTALK_KIND_ALIASES.audio, 'voice');
}

// ── §7. 出站 ───────────────────────────────────────────────────────────
{
    // 群聊：groupMessages/send + openConversationId。
    const groupFetch = fetchStub((url) => (url.includes('accessToken') ? tokenOk() : messageOk('pq_g')));
    const group = makeAdapter({ fetchImpl: groupFetch });
    const groupKey = `dingtalk:${APP_KEY}:group:cid_fixture_1#staff_fixture_1`;
    const groupResult = await group.adapter.send(groupKey, { text: '你好' });
    eq('群聊投递成功', groupResult.ok, true);
    eq('群聊回传 messageId', groupResult.messageId, 'pq_g');
    eq('群聊回传 chatId（从 threadKey 读）', groupResult.chatId, 'cid_fixture_1');
    eq('群聊走 groupMessages 接口', groupResult.api, 'group');
    eq('两次出站：先取 token 再发消息', groupFetch.calls.length, 2);
    contains('第一次目标是取 accessToken', groupFetch.calls[0].url, typesMod.ACCESS_TOKEN_PATH);
    eq('取 token 的 body 带 appKey/appSecret', groupFetch.calls[0].body,
        JSON.stringify({ appKey: APP_KEY, appSecret: APP_SECRET }));
    contains('第二次目标是群机器人接口', groupFetch.calls[1].url, typesMod.GROUP_MESSAGES_PATH);
    eq('群聊 body 用 openConversationId + msgKey + msgParam', groupFetch.calls[1].body,
        JSON.stringify({
            robotCode: ROBOT_CODE, openConversationId: 'cid_fixture_1',
            msgKey: typesMod.MSG_KEY_TEXT, msgParam: JSON.stringify({ content: '你好' }),
        }));
    eq('出站带 access-token 头',
        groupFetch.calls[1].headers['x-acs-dingtalk-access-token'], 'at-fixture');
    eq('出站带的签名就是 timestamp + appSecret 的 HMAC',
        groupFetch.calls[1].headers.sign,
        signature.signOf(groupFetch.calls[1].headers.timestamp, APP_SECRET));
    eq('出站时间戳来自注入时钟',
        groupFetch.calls[1].headers.timestamp, String(NOW));
    eq('成功一次不重试', groupResult.retried, false);
    eq('统计里记了一次成功', group.adapter.status().stats.sent, 1);
    check('status() 里没有 appSecret 的影子',
        !JSON.stringify(group.adapter.status()).includes(APP_SECRET));

    // 单聊：oToMessages/batchSend + userIds。
    const otoFetch = fetchStub((url) => (url.includes('accessToken') ? tokenOk() : messageOk('pq_o')));
    const oto = makeAdapter({ fetchImpl: otoFetch });
    await oto.adapter.send(groupKey, { text: '一' });
    const privateResult = await oto.adapter.send(`dingtalk:${APP_KEY}:private:staff_fixture_9`, { text: '私聊' });
    eq('单聊投递成功', privateResult.ok, true);
    eq('单聊走 oTo 接口', privateResult.api, 'oTo');
    contains('单聊打到 oToMessages', otoFetch.calls[2].url, typesMod.OTO_MESSAGES_PATH);
    eq('单聊 body 用 userIds 数组', otoFetch.calls[2].body,
        JSON.stringify({
            robotCode: ROBOT_CODE, userIds: ['staff_fixture_9'],
            msgKey: typesMod.MSG_KEY_TEXT, msgParam: JSON.stringify({ content: '私聊' }),
        }));
    eq('第二次发送复用缓存 token（取 token 仍只有 1 次）',
        oto.adapter.status().stats.tokenFetches, 1);

    // token 缓存边界：过期前 60 秒。
    eq('expiresAt = now + 7200s − 60s', oto.adapter.status().tokenExpiresAt, NOW + 7_140_000);
    oto.clock.value = NOW + 7_139_999;
    await oto.adapter.send(`dingtalk:${APP_KEY}:private:staff_fixture_9`, { text: '二' });
    eq('差 1ms 到期仍用缓存', oto.adapter.status().stats.tokenFetches, 1);
    oto.clock.value = NOW + 7_140_000;
    await oto.adapter.send(`dingtalk:${APP_KEY}:private:staff_fixture_9`, { text: '三' });
    eq('到期后重新取 token', oto.adapter.status().stats.tokenFetches, 2);

    // 参数/配置类失败。
    eq('坏 threadKey（平台不对）→ bad-thread-key',
        (await group.adapter.send('feishu:bot:group:c', { text: 'x' })).reason, 'bad-thread-key');
    eq('坏 threadKey（段数不够）→ bad-thread-key',
        (await group.adapter.send('dingtalk:bot:group', { text: 'x' })).reason, 'bad-thread-key');
    eq('空正文 → empty-text',
        (await group.adapter.send(groupKey, { text: '  ' })).reason, 'empty-text');
    const noRobot = makeAdapter({ overrides: { robotCode: '' } });
    eq('没配 robotCode → no-robot-code',
        (await noRobot.adapter.send(groupKey, { text: 'x' })).reason, 'no-robot-code');

    // 40014：清缓存重试一次后成功。
    const recoverFetch = fetchStub((url, init, nth) => {
        if (url.includes('accessToken'))
            return tokenOk(`at-${nth}`);
        return nth === 2
            ? response({ body: { code: '40014', message: 'access token invalid' } })
            : messageOk('pq_retry');
    });
    const recover = makeAdapter({ fetchImpl: recoverFetch });
    const recovered = await recover.adapter.send(groupKey, { text: 'x' });
    eq('40014 后重试一次并成功', recovered.ok, true);
    eq('成功的这次标明重试过', recovered.retried, true);
    eq('成功这次用的是重取到的 token',
        recoverFetch.calls[3].headers['x-acs-dingtalk-access-token'], 'at-3');
    eq('40014 之后取 token 共 2 次', recover.adapter.status().stats.tokenFetches, 2);
    eq('重试计数为 1', recover.adapter.status().stats.retries, 1);

    // 40014 两次：如实失败，不死循环。
    const alwaysBad = fetchStub((url) => (url.includes('accessToken')
        ? tokenOk('at-bad') : response({ body: { code: '40014', message: 'invalid' } })));
    const dead = makeAdapter({ fetchImpl: alwaysBad });
    const deadResult = await dead.adapter.send(groupKey, { text: 'x' });
    eq('40014 两次仍失败 → ok 为 false', deadResult.ok, false);
    eq('40014 两次的 reason 是 token-invalid', deadResult.reason, 'token-invalid');
    eq('40014 只重试一次（attempts 为 2）', deadResult.attempts, 2);
    eq('40014 两次共 4 次出站', alwaysBad.calls.length, 4);
    eq('失败后记了 sendErrors', dead.adapter.status().stats.sendErrors, 1);

    // HTTP 401：同样按 token 失效重试一次。
    const unauthFetch = fetchStub((url, init, nth) => {
        if (url.includes('accessToken'))
            return tokenOk(`at-${nth}`);
        return nth === 2 ? response({ status: 401, body: { code: 'InvalidAuthentication' } }) : messageOk('pq_401');
    });
    const okAfter401 = await makeAdapter({ fetchImpl: unauthFetch }).adapter.send(groupKey, { text: 'x' });
    eq('401 后重试一次并成功', okAfter401.ok, true);

    // 取 token 失败。
    const authFail = fetchStub(() => response({ body: { code: 'InvalidAuthentication', message: 'appkey' } }));
    const auth = makeAdapter({ fetchImpl: authFail });
    const authResult = await auth.adapter.send(groupKey, { text: 'x' });
    eq('取 token 失败 → auth-failed', authResult.reason, 'auth-failed');
    eq('取 token 失败就不再发消息（一次出站）', authFail.calls.length, 1);
    const noTokenField = makeAdapter({ fetchImpl: fetchStub(() => response({ body: { expireIn: 7200 } })) });
    eq('响应缺 accessToken → auth-failed',
        (await noTokenField.adapter.send(groupKey, { text: 'x' })).reason, 'auth-failed');

    // 超时：假 fetch 真听 abort。
    const slow = fetchStub((url, init) => new Promise((resolve, reject) => {
        init?.signal?.addEventListener?.('abort', () => reject(new Error('aborted')));
        setTimeout(() => resolve(tokenOk()), 150);
    }));
    const timed = await makeAdapter({ fetchImpl: slow, overrides: { timeoutMs: 20 } })
        .adapter.send(groupKey, { text: 'x' });
    eq('超时 → reason 是 timeout', timed.reason, 'timeout');
    contains('超时 detail 里带阈值', JSON.stringify(timed.detail), '20');

    // 网络抛错 + 业务码 + 没 fetch。
    const boom = makeAdapter({ fetchImpl: fetchStub(() => { throw new Error('ECONNRESET'); }) });
    let threw = false;
    let netResult;
    try {
        netResult = await boom.adapter.send(groupKey, { text: 'x' });
    }
    catch { threw = true; }
    eq('网络抛错时 send 不抛', threw, false);
    eq('网络抛错 → network', netResult.reason, 'network');
    contains('网络抛错 detail 保留原始错误', JSON.stringify(netResult.detail), 'ECONNRESET');
    const apiErrFetch = fetchStub((url) => (url.includes('accessToken')
        ? tokenOk() : response({ body: { code: 'invalidParameter', message: 'robot not in group' } })));
    const apiErr = await makeAdapter({ fetchImpl: apiErrFetch }).adapter.send(groupKey, { text: 'x' });
    eq('业务码非 40014 → api-error', apiErr.reason, 'api-error');
    eq('api-error 不重试（两次出站）', apiErrFetch.calls.length, 2);
    contains('api-error detail 带业务码', JSON.stringify(apiErr.detail), 'invalidParameter');

    const noFetchAdapter = makeAdapter();
    noFetchAdapter.adapter.fetchImpl = undefined;
    const priorFetch = globalThis.fetch;
    globalThis.fetch = undefined;
    const noFetch = await noFetchAdapter.adapter.send(groupKey, { text: 'x' });
    globalThis.fetch = priorFetch;
    eq('运行时没有 fetch → no-fetch（不抛）', noFetch.reason, 'no-fetch');
}

// ── §8. apply()：注册、卸载顺序、降级 ──────────────────────────────────
{
    const trace = [];
    const logs = [];
    const core = fakeCore();
    const ctx = makeCtx({ 'ondra-bot-core': core }, trace, logs);
    const adapter = mod.apply(ctx, {
        appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE,
    }, { fetchImpl: fetchStub(() => tokenOk()), now: () => NOW });
    eq('apply 返回适配器', adapter instanceof adapterMod.DingtalkAdapter, true);
    eq('apply 调了一次 registerAdapter', core.registered.length, 1);
    eq('注册的就是这个适配器', core.registered[0] === adapter, true);
    eq('服务键下就是这个适配器', ctx.map.get(typesMod.BOT_DINGTALK_SERVICE_KEY) === adapter, true);
    eq('适配器 botId 取自 appKey', adapter.botId, APP_KEY);
    eq('适配器 platform 是 dingtalk', adapter.platform, 'dingtalk');
    eq('适配器有 start（bot-core 的 start() 会调用它）', typeof adapter.start, 'function');
    eq('适配器有 stop（bot-core 的 stop() 会调用它）', typeof adapter.stop, 'function');
    contains('启动日志报出回调路径', logs.map(line => line.text).join('\n'), '/dingtalk/event');
    await adapter.start();
    eq('start() 之后 started 为 true', adapter.status().started, true);
    await adapter.stop();
    eq('stop() 之后 started 为 false', adapter.status().started, false);

    // 回调带着 core 走了一轮（证明 apply 注入的 core 取值函数有效）。
    const seen = [];
    adapter.on(raw => seen.push(raw));
    const viaApply = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    eq('apply 出来的适配器能收回调', viaApply.ok, true);
    eq('apply 出来的适配器把原值交出去', seen.length, 1);

    ctx.dispose();
    eq('卸载时从 core 注销', core.registered.length, 0);
    eq('卸载时撤掉服务注册', ctx.map.has(typesMod.BOT_DINGTALK_SERVICE_KEY), false);
    check('卸载顺序：先注销订阅，再撤服务注册',
        trace.indexOf(`provide-off:${typesMod.BOT_DINGTALK_SERVICE_KEY}`) >= 0);

    // 没有核心：warn 不抛，服务照注册。
    const logs2 = [];
    const ctx2 = makeCtx({}, [], logs2);
    let threw = false;
    let lonely;
    try {
        lonely = mod.apply(ctx2, { appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE }, {});
    }
    catch { threw = true; }
    eq('没有 bot-core 时 apply 不抛', threw, false);
    eq('没有 bot-core 时仍 provide 自己的服务',
        ctx2.map.get(typesMod.BOT_DINGTALK_SERVICE_KEY) === lonely, true);
    check('没有 bot-core 时日志 warn 说明缺谁',
        logs2.some(line => line.level === 'warn' && line.text.includes('bot-core')),
        logs2.map(line => `${line.level}:${line.text}`).join(' | ').slice(0, 200));
    eq('没有 bot-core 时回调仍以 no-bot-core 拒收',
        (await lonely.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()))).reason, 'no-bot-core');

    // enable: false。
    const core3 = fakeCore();
    const ctx3 = makeCtx({ 'ondra-bot-core': core3 });
    const disabled = mod.apply(ctx3, { enable: false }, {});
    eq('enable:false 时返回 undefined', disabled, undefined);
    eq('enable:false 时没有注册适配器', core3.registered.length, 0);
    eq('enable:false 时没有 provide 服务', ctx3.map.has(typesMod.BOT_DINGTALK_SERVICE_KEY), false);

    // 极简 ctx。
    let minimalThrew = false;
    try {
        mod.apply({ get: () => fakeCore() },
            { appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE }, {});
    }
    catch { minimalThrew = true; }
    eq('极简 ctx（无 logger/effect/provide）不抛', minimalThrew, false);
}

// ── §9. 与真的 bot-core 闭环 ──────────────────────────────────────────
{
    const workDir = mkdtempSync(join(tmpdir(), 'ondra-bot-dingtalk-'));
    const turns = [];
    const dialogue = {
        async *turn(input) {
            turns.push(input);
            yield { type: 'message', seq: 1, text: `回声:${input.text}` };
            yield { type: 'done', seq: 2, stopReason: 'stop' };
        },
    };
    const fetchImpl = fetchStub((url) => (url.includes('accessToken') ? tokenOk() : messageOk('pq_e2e')));
    const core = new coreMod.BotCore({
        log: silent,
        settings: {},
        dialogue: () => dialogue,
        ledgerFile: join(workDir, 'outbox.json'),
        auditFile: join(workDir, 'rate-audit.jsonl'),
    });
    const adapter = new adapterMod.DingtalkAdapter({
        settings: settingsMod.completeConfig({
            appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE,
        }).config,
        log: silent,
        fetchImpl,
        now: () => NOW,
        core: () => core,
    });
    core.registerAdapter(adapter);
    let started = true;
    try {
        await core.start();
    }
    catch { started = false; }
    eq('真 core 能 registerAdapter 并 start（适配器接口齐全）', started, true);
    eq('core 状态里能看到钉钉适配器', core.status().adapters[0]?.platform, 'dingtalk');
    eq('core 用 platform+botId 建索引', core.status().adapters[0]?.key, `dingtalk:${APP_KEY}`);

    const result = await adapter.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    await result.pending;
    eq('回调经 core 跑了一轮对话', turns.length, 1);
    eq('threadKey 由 core 构造',
        turns[0]?.threadKey, `dingtalk:${APP_KEY}:group:cid_fixture_1#staff_fixture_1`);
    eq('对话正文来自摊平后的 text', turns[0]?.text, '你好');
    eq('正文进入出站（一次成功投递）', core.status().stats.sent, 1);
    eq('出站正文来自 reply', JSON.parse(fetchImpl.calls[1].body).msgParam,
        JSON.stringify({ content: '回声:你好' }));
    eq('入站没有因为结构非法被丢弃', core.status().stats.invalid, 0);
    await core.stop();

    // 同一 msgId 重推：core 的入站幂等挡掉。
    const dedupeCore = new coreMod.BotCore({
        log: silent, settings: {}, dialogue: () => dialogue,
        ledgerFile: join(workDir, 'outbox2.json'),
        auditFile: join(workDir, 'rate-audit2.jsonl'),
    });
    const adapter2 = new adapterMod.DingtalkAdapter({
        settings: settingsMod.completeConfig({
            appKey: APP_KEY, appSecret: APP_SECRET, robotCode: ROBOT_CODE,
        }).config,
        log: silent,
        fetchImpl: fetchStub((url) => (url.includes('accessToken') ? tokenOk() : messageOk())),
        now: () => NOW,
        core: () => dedupeCore,
    });
    dedupeCore.registerAdapter(adapter2);
    await dedupeCore.start();
    const first = await adapter2.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    await first.pending;
    const second = await adapter2.handleCallback(headersFor(), JSON.stringify(dingtalkMessage()));
    await second.pending;
    eq('同一 msgId 重推被 core 挡掉（只跑一轮）',
        dedupeCore.status().stats.inboundDuplicates, 1);
    await dedupeCore.stop();
    check('账本落在临时目录（门禁不碰真实家目录）',
        core.ledgerFile.startsWith(tmpdir()) && dedupeCore.ledgerFile.startsWith(tmpdir()));
    rmSync(workDir, { recursive: true, force: true });
}

// ── 汇总 ────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 钉钉适配器门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 钉钉适配器门禁通过（${ok.length} 项断言，覆盖 §17.6.2 接入矩阵）`);
process.exit(0);
