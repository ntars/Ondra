#!/usr/bin/env node
/**
 * `bot-wecom` 适配器门禁（手册 §17.6.2 企业微信行 / §17.10 P6 退出标准）。
 *
 * ## 为什么这里的密文是**真**造的
 *
 * 企业微信回调解不开就是解不开：用一个 stub 假装「解密成功」的门禁，能在实现把
 * 补位块写成 16 字节、把长度写成小端、忘记比对 corpId 时全绿通过。所以本门禁
 * 用 `node:crypto` 按官方布局**独立**造密文：
 *
 * ```
 * AES-256-CBC(key = base64decode(secret + '=') 前 32 字节, iv = key 前 16 字节)
 * 明文 = [16 字节随机][4 字节大端长度][msg][corpId][32 字节块 PKCS#7 补位]
 * ```
 *
 * 造密文的代码与 `lib/crypto.js` 的解密**没有共享任何一行**（连补位都不共用），
 * 所以「实现与文档同错」不会互相掩护。
 *
 * ## 不联网
 *
 * 出站全走注入的假 `fetch`；事件归一跑**真** `BotCore` + 假 dialogue
 * （归一 / threadKey / 幂等是 core 的职责，用假 core 测等于没测），
 * ledger / audit 落在 mkdtemp 里。
 *
 * 用法：node tool/check_bot_wecom.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createHash, randomBytes } from 'node:crypto';

import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = join(ROOT, 'plugin-profile', 'node_modules', '@ondra');
const PKG_DIR = join(ONDRA, 'cordis-plugin-ondra-bot-wecom');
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
const cryptoMod = await import(pathToFileURL(join(PKG_DIR, 'lib/crypto.js')));
const xmlMod = await import(pathToFileURL(join(PKG_DIR, 'lib/xml.js')));
const settingsMod = await import(pathToFileURL(join(PKG_DIR, 'lib/settings.js')));
const adapterMod = await import(pathToFileURL(join(PKG_DIR, 'lib/adapter.js')));
const coreMod = await import(pathToFileURL(join(CORE_DIR, 'lib/index.js')));

// ── 测试夹具：真 AES-256-CBC 密文 ───────────────────────────────────────
const SECRET = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'; // 43 字符 → 32 字节密钥
const CORP_ID = 'ww0123456789abcdef';
const CALLBACK_TOKEN = 'cb-token-XyZ';

/** 独立算密钥（不借 `lib/crypto.js`）。 */
const KEY = Buffer.from(`${SECRET}=`, 'base64').subarray(0, 32);

/** 按官方布局造一条密文（base64）。*/
function seal(msg, corpId = CORP_ID, { blockPad = true, lengthEndian = 'BE', key = KEY } = {}) {
    const body = Buffer.from(msg, 'utf8');
    const tail = Buffer.from(corpId, 'utf8');
    const header = Buffer.alloc(20);
    randomBytes(16).copy(header, 0);
    if (lengthEndian === 'BE')
        header.writeUInt32BE(body.length, 16);
    else
        header.writeUInt32LE(body.length, 16);
    let plain = Buffer.concat([header, body, tail]);
    if (blockPad) {
        // 补齐到 32 字节块的整数倍；正好整除时补满一整块（32）。
        const pad = 32 - (plain.length % 32);
        plain = Buffer.concat([plain, Buffer.alloc(pad, pad)]);
    }
    else {
        // 不补位：长度必须是 16 的倍数，否则 OpenSSL 直接拒。
        const rem = plain.length % 16;
        if (rem !== 0)
            plain = Buffer.concat([plain, Buffer.alloc(16 - rem, 0)]);
    }
    const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plain), cipher.final()]).toString('base64');
}

/** 独立算回调签名（排序后拼 sha1）。 */
function sign(encrypt, timestamp = '1700000000', nonce = 'n0nce') {
    return createHash('sha1')
        .update([CALLBACK_TOKEN, timestamp, nonce, encrypt].sort().join(''), 'utf8')
        .digest('hex');
}

/** 造一条企业微信的文本消息 XML。 */
function textXml({ from = 'zhangsan', content = '你好', msgId = '1000000000000001' } = {}) {
    return `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName>`
        + `<FromUserName><![CDATA[${from}]]></FromUserName>`
        + '<CreateTime>1700000000</CreateTime>'
        + '<MsgType><![CDATA[text]]></MsgType>'
        + `<Content><![CDATA[${content}]]></Content>`
        + `<MsgId>${msgId}</MsgId>`
        + '<AgentID>1000002</AgentID></xml>';
}

/** 密文外包一层 `<Encrypt>`。 */
function envelope(encrypt) {
    return `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName>`
        + `<Encrypt><![CDATA[${encrypt}]]></Encrypt>`
        + '<AgentID>1000002</AgentID></xml>';
}

/** 一份可用的配置。 */
function configOf(extra = {}) {
    return settingsMod.completeConfig({
        corpId: CORP_ID, corpSecret: SECRET, agentId: 1000002, token: CALLBACK_TOKEN,
        ...extra,
    }).config;
}

const SILENT = { lines: [], info(...a) { this.lines.push(['info', a.join(' ')]); },
    warn(...a) { this.lines.push(['warn', a.join(' ')]); },
    error(...a) { this.lines.push(['error', a.join(' ')]); }, debug() {} };

// ── §0 包形状 ───────────────────────────────────────────────────────────
{
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    eq('package.json 的 name 与模块名一致', pkg.name, '@ondra/cordis-plugin-ondra-bot-wecom');
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    check('files 只发 lib', Array.isArray(pkg.files) && pkg.files.length === 1 && pkg.files[0] === 'lib',
        JSON.stringify(pkg.files));
    eq('version 是 0.1.0', pkg.version, '0.1.0');
    eq('type 是 module', pkg.type, 'module');
    eq('Cordis 函数插件名与包名后缀一致', mod.name, 'ondra-bot-wecom');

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
    check('lib/ 里出现了 crypto.js / xml.js 两个独立职责文件',
        existsSync(join(PKG_DIR, 'lib', 'crypto.js')) && existsSync(join(PKG_DIR, 'lib', 'xml.js')));
}

// ── §1 服务键唯一字面量 ─────────────────────────────────────────────────
{
    const libFiles = readdirSync(join(PKG_DIR, 'lib')).filter(name => name.endsWith('.js'));
    const hits = [];
    const assignments = [];
    for (const name of libFiles) {
        const text = readFileSync(join(PKG_DIR, 'lib', name), 'utf8');
        const count = (text.match(/'bot-wecom'/g) ?? []).length;
        if (count > 0)
            hits.push({ name, count });
        for (const match of text.matchAll(/_SERVICE_KEY\s*=\s*'([^']+)'/g))
            assignments.push({ name, value: match[1] });
    }
    eq('服务键字面量在 lib/ 里只出现一处', hits.reduce((sum, hit) => sum + hit.count, 0), 1);
    eq('服务键字面量的唯一归属是 types.js', hits[0]?.name, 'types.js');
    eq('BOT_WECOM_SERVICE_KEY 的值为 bot-wecom', mod.BOT_WECOM_SERVICE_KEY, 'bot-wecom');
    check('`_SERVICE_KEY = \'…\'` 形状的赋值只有一处',
        assignments.length === 1 && assignments[0].value === 'bot-wecom', JSON.stringify(assignments));
    check('核心键只以查找候选数组出现，不是第二处定义',
        Array.isArray(mod.BOT_CORE_LOOKUP_KEYS) && mod.BOT_CORE_LOOKUP_KEYS.includes('ondra-bot-core')
        && assignments.every(row => row.value !== 'ondra-bot-core'));
    eq('平台枚举值与 bot-core 的 PLATFORMS 逐字一致',
        coreMod.PLATFORMS.includes(mod.WECOM_PLATFORM), true);
}

// ── §2 配置默认值与回退 ─────────────────────────────────────────────────
{
    const { DEFAULT_CONFIG, completeConfig, describeConfig, Config } = settingsMod;
    const keys = Object.keys(DEFAULT_CONFIG).sort();
    check('默认配置有且只有约定的七个字段',
        JSON.stringify(keys) === JSON.stringify(['agentId', 'apiBase', 'corpId', 'corpSecret', 'enable', 'timeoutMs', 'token']),
        JSON.stringify(keys));
    eq('enable 默认 true', DEFAULT_CONFIG.enable, true);
    eq('corpId 默认空串（未配置）', DEFAULT_CONFIG.corpId, '');
    eq('agentId 默认 0', DEFAULT_CONFIG.agentId, 0);
    eq('apiBase 默认指向企业微信官方域名', DEFAULT_CONFIG.apiBase, 'https://qyapi.weixin.qq.com');
    eq('timeoutMs 默认 10000', DEFAULT_CONFIG.timeoutMs, 10000);

    const empty = completeConfig({});
    eq('空配置不产生字段回退', empty.fallbackCount, 0);
    for (const code of ['corp-id-absent', 'corp-secret-absent', 'callback-token-absent', 'agent-id-absent']) {
        check(`空配置报 ${code}`, empty.issues.some(issue => issue.code === code),
            JSON.stringify(empty.issues.map(i => i.code)));
    }

    const shortSecret = completeConfig({ corpId: 'ww1', corpSecret: 'short', token: 't', agentId: 1 });
    check('corpSecret 不足 43 字符时明确报 corp-secret-too-short',
        shortSecret.issues.some(issue => issue.code === 'corp-secret-too-short'),
        JSON.stringify(shortSecret.issues.map(i => i.code)));
    eq('短 corpSecret 不产生字段回退（不是非法值，只是不够长）', shortSecret.fallbackCount, 0);

    const badBase = completeConfig({ apiBase: 'qyapi.weixin.qq.com' });
    eq('缺协议头的 apiBase 回退默认', badBase.config.apiBase, 'https://qyapi.weixin.qq.com');
    eq('非法 apiBase 计一次回退', badBase.fallbackCount, 1);
    eq('apiBase 尾斜杠被去掉',
        completeConfig({ apiBase: 'https://api.example.com///' }).config.apiBase, 'https://api.example.com');

    const stringAgent = completeConfig({ agentId: '1000002' });
    eq('agentId 允许字符串数字并归一成 number', stringAgent.config.agentId, 1000002);
    eq('字符串 agentId 不算回退', stringAgent.fallbackCount, 0);
    eq('负 agentId 回退 0', completeConfig({ agentId: -1 }).config.agentId, 0);
    eq('非布尔 enable 回退 true', completeConfig({ enable: 'yes' }).config.enable, true);
    eq('非法 timeoutMs 回退 10000', completeConfig({ timeoutMs: '8000' }).config.timeoutMs, 10000);
    eq('corpId 首尾空白被去掉', completeConfig({ corpId: '  ww1  ' }).config.corpId, 'ww1');

    const summary = describeConfig(configOf());
    check('describeConfig 不含 corpSecret 的值',
        !JSON.stringify(summary).includes(SECRET), JSON.stringify(summary));
    eq('describeConfig 报 AES 密钥可用', summary.aesKeyReady, true);
    eq('describeConfig 只报「配了没有」', summary.callbackTokenConfigured, true);
    eq('describeConfig 不泄露 corpId 的值', summary.corpIdConfigured, true);
    const schema = Config['~standard'].validate({ apiBase: 42 });
    check('Config.validate 对非法字段返回 issues',
        Array.isArray(schema.issues) && schema.issues.length > 0, JSON.stringify(schema));
}

// ── §3 签名 ─────────────────────────────────────────────────────────────
{
    const { signatureOf, sameDigest } = cryptoMod;
    const encrypt = seal('<xml/>');
    const independent = createHash('sha1')
        .update([CALLBACK_TOKEN, '1700000000', 'n0nce', encrypt].sort().join(''), 'utf8').digest('hex');
    eq('signatureOf 与独立计算的 sha1(排序 token/timestamp/nonce/encrypt) 一致',
        signatureOf(CALLBACK_TOKEN, '1700000000', 'n0nce', encrypt), independent);
    check('签名是 40 位十六进制', /^[0-9a-f]{40}$/.test(independent), independent);
    check('顺序无关：换个参数顺序结论一致',
        signatureOf(CALLBACK_TOKEN, '1700000000', 'n0nce', encrypt) === sign(encrypt));
    eq('sameDigest 认大小写差异', sameDigest(independent.toUpperCase(), independent), true);
    eq('sameDigest 拒空串', sameDigest('', independent), false);
    // 篡改位要真的不一样：原先固定把末位换成 '0'，而末位本身就是 '0' 时
    // （sha1 十六进制末位，约 1/16）这串等于原文，sameDigest 正确地返回 true，
    // 断言反倒判红——实测 20 次红 2 次，CI 上就是同一个提交时红时绿。
    const tampered = independent.slice(0, -1) + (independent.endsWith('0') ? '1' : '0');
    check('篡改样本确实与原摘要不同', tampered !== independent, tampered);
    eq('sameDigest 拒篡改', sameDigest(tampered, independent), false);
}

// ── §4 真密文的解密 ─────────────────────────────────────────────────────
{
    const { aesKeyOf, decryptPayload, stripPad32 } = cryptoMod;
    eq('aesKeyOf 由 43 字符 corpSecret 推出 32 字节密钥', aesKeyOf(SECRET).length, 32);
    check('aesKeyOf 与独立算的密钥逐字节一致', aesKeyOf(SECRET).equals(KEY),
        aesKeyOf(SECRET).toString('hex'));
    eq('aesKeyOf 对过短的密钥返回 undefined', aesKeyOf('short'), undefined);
    eq('aesKeyOf 对空串返回 undefined', aesKeyOf(''), undefined);

    const message = textXml({ content: '这是正文，带逗号,和标点。' });
    const sealed = seal(message);
    const plain = decryptPayload(sealed, aesKeyOf(SECRET));
    eq('解出的消息体与原文逐字一致', plain.msg, message);
    eq('解出的 corpId 与写入的一致', plain.corpId, CORP_ID);

    const longBody = textXml({ content: '长'.repeat(200) });
    eq('超长正文（跨多个 32 字节块）也解得出', decryptPayload(seal(longBody), aesKeyOf(SECRET)).msg, longBody);

    // 正好整除 32 的场景：补位必须**补满一整块**，否则最后一字节会被当成长度读错。
    const exact = 'A'.repeat(12);
    const padded = Buffer.concat([Buffer.alloc(20), Buffer.from(exact)]);
    eq('stripPad32 对「正好整除时补满一整块」的包能削干净',
        stripPad32(Buffer.concat([padded, Buffer.alloc(32, 32)])).length, 20 + 12);
    eq('stripPad32 对未补位的包原样返回',
        stripPad32(padded).length, padded.length);

    let corrupt;
    try {
        decryptPayload(Buffer.from('not-a-cipher').toString('base64'), aesKeyOf(SECRET));
    }
    catch (error) {
        corrupt = error.message;
    }
    nonEmpty('坏密文抛出可读错误（不是静默返回空串）', corrupt);

    let endian;
    try {
        decryptPayload(seal(message, CORP_ID, { lengthEndian: 'LE' }), aesKeyOf(SECRET));
    }
    catch (error) {
        endian = error.message;
    }
    contains('长度段写成小端时明确报越界（不静默截断）', endian, '长度段');
    contains('并提示大端（大端写错是最常见的手误）', endian, '大端');

    // 补位块是 32 而不是 16：不补位（只按 16 对齐）的包也必须能解出来。
    eq('不按 32 字节补位、只按 16 字节对齐的密文也能解',
        decryptPayload(seal(message, CORP_ID, { blockPad: false }), aesKeyOf(SECRET)).msg, message);
}

// ── §5 回调端到端 ───────────────────────────────────────────────────────
{
    const silent = { info() {}, warn() {}, error() {}, debug() {} };
    const calls = [];
    const dialogue = {
        async *turn(input) {
            calls.push(input);
            yield { type: 'message', text: `回声:${input.text}` };
            yield { type: 'done', stopReason: 'stop' };
        },
    };
    const home = mkdtempSync(join(tmpdir(), 'ondra-bot-wecom-'));
    const core = new coreMod.BotCore({
        log: silent, settings: {}, dialogue: () => dialogue, gateway: () => undefined,
        path: () => undefined, identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'), auditFile: join(home, 'rate-audit.jsonl'),
    });
    const settings = configOf();
    const adapter = new adapterMod.WecomAdapter({ settings, log: silent, core: () => core });
    core.registerAdapter(adapter);

    const message = textXml({ from: 'zhangsan', content: '帮我看看这条' });
    const encrypt = seal(message);
    const timestamp = '1700000000';
    const nonce = 'n0nce';
    const result = await adapter.handleCallback({
        query: { msg_signature: sign(encrypt, timestamp, nonce), timestamp, nonce },
        body: envelope(encrypt),
    });
    eq('合法回调被收下', result.ok, true);
    eq('回调的 kind 是 event', result.kind, 'event');
    eq('回调的验证方式如实报 aes', result.verified, 'aes');
    await result.pending;
    eq('threadKey 由 core 构造成 wecom:<corpId>:private:<UserID>',
        calls[0]?.threadKey, `wecom:${CORP_ID}:private:zhangsan`);
    eq('正文从 CDATA 里取出来', calls[0]?.text, '帮我看看这条');
    eq('入站 kind 是 text', calls[0]?.kind, 'text');
    eq('sender.id 取自 FromUserName', calls[0]?.sender?.id, 'zhangsan');
    check('raw 上留着解密后的字段表（排障可回溯）',
        calls[0]?.raw?.original?.msgType === 'text', JSON.stringify(calls[0]?.raw?.original));

    const imageMessage = `<xml><ToUserName><![CDATA[${CORP_ID}]]></ToUserName>`
        + '<FromUserName><![CDATA[lisi]]></FromUserName><CreateTime>1700000001</CreateTime>'
        + '<MsgType><![CDATA[image]]></MsgType><PicUrl><![CDATA[http://x/y.png]]></PicUrl>'
        + '<MediaId><![CDATA[MEDIA-1]]></MediaId><MsgId>1000000000000002</MsgId></xml>';
    const imageEncrypt = seal(imageMessage);
    const imageResult = await adapter.handleCallback({
        query: { msg_signature: sign(imageEncrypt), timestamp, nonce }, body: envelope(imageEncrypt),
    });
    await imageResult.pending;
    eq('图片消息的 kind 是 image', calls[1]?.kind, 'image');
    eq('MediaId 进了 media.ref', calls[1]?.raw?.media?.ref, 'MEDIA-1');

    // GET 校验：echostr 就是密文，解出来的明文原样回。
    const echoPlain = 'echo-1234567890';
    const echoEncrypt = seal(echoPlain);
    const verified = await adapter.handleCallback({
        query: { msg_signature: sign(echoEncrypt), timestamp, nonce, echostr: echoEncrypt },
    });
    eq('GET 校验的 kind 是 verify', verified.kind, 'verify');
    eq('GET 校验把解出的明文原样回给人', verified.echo, echoPlain);
    eq('GET 校验计入 verifyGets', adapter.status().stats.verifyGets, 1);

    const badSig = await adapter.handleCallback({
        query: { msg_signature: 'deadbeef', timestamp, nonce }, body: envelope(encrypt),
    });
    eq('签名不对就拒收', badSig.ok, false);
    eq('签名不对报 bad-signature', badSig.reason, 'bad-signature');
    eq('签名不对回 401', badSig.status, 401);

    const noSig = await adapter.handleCallback({ query: { timestamp, nonce }, body: envelope(encrypt) });
    contains('缺 msg_signature 时说明是「缺」', noSig.detail, '缺 msg_signature');

    const wrongCorp = seal(message, 'ww-other-corp');
    const mismatch = await adapter.handleCallback({
        query: { msg_signature: sign(wrongCorp), timestamp, nonce }, body: envelope(wrongCorp),
    });
    eq('签名对但 corpId 不一致 → 拒收（转发的别家密文进不来）', mismatch.reason, 'corp-mismatch');
    eq('corpId 不一致回 403', mismatch.status, 403);
    eq('corpId 不一致计入统计', adapter.status().stats.corpMismatch, 1);

    const noEncrypt = await adapter.handleCallback({ query: { timestamp, nonce }, body: '<xml></xml>' });
    eq('没有 <Encrypt> 也没有 echostr 时报 missing-encrypt', noEncrypt.reason, 'missing-encrypt');

    const garbage = Buffer.from('garbage').toString('base64');
    const broken = await adapter.handleCallback({
        query: { msg_signature: sign(garbage), timestamp, nonce },
        body: envelope(garbage),
    });
    eq('坏密文报 bad-encrypt（不是抛异常）', broken.reason, 'bad-encrypt');
    nonEmpty('坏密文的 detail 可读', broken.detail);

    const noMsgType = seal('<xml><Content>hi</Content></xml>');
    const unsupported = await adapter.handleCallback({
        query: { msg_signature: sign(noMsgType), timestamp, nonce }, body: envelope(noMsgType),
    });
    eq('解密后不是消息 XML 时报 unsupported-event', unsupported.reason, 'unsupported-event');

    const notConfigured = new adapterMod.WecomAdapter({
        settings: configOf({ token: '', corpSecret: '' }), log: silent, core: () => core,
    });
    const closed = await notConfigured.handleCallback({ query: {}, body: envelope(encrypt) });
    eq('没配 token / corpSecret 时 fail closed', closed.reason, 'not-configured');
    eq('fail closed 回 503', closed.status, 503);

    const noCore = new adapterMod.WecomAdapter({ settings, log: silent, core: () => undefined });
    const rejected = await noCore.handleCallback({
        query: { msg_signature: sign(encrypt), timestamp, nonce }, body: envelope(encrypt),
    });
    eq('没有 bot-core 时返回 no-bot-core', rejected.reason, 'no-bot-core');
    eq('没有 bot-core 时状态 503', rejected.status, 503);

    const lonely = new adapterMod.WecomAdapter({ settings, log: silent, core: () => core });
    const noHandler = await lonely.handleCallback({
        query: { msg_signature: sign(encrypt), timestamp, nonce }, body: envelope(encrypt),
    });
    eq('没有订阅者时返回 no-handler', noHandler.reason, 'no-handler');
    check('no-handler 也带解密后的摊平结果', noHandler.event?.chatId === 'zhangsan');

    check('core.status() 能列出这个适配器', core.status().adapters.some(a => a.platform === 'wecom'));
    eq('适配器的 botId 是 corpId', core.status().adapters[0]?.botId, CORP_ID);
    await core.stop();
}

// ── §6 出站：令牌缓存 + 42001 重试一次 ──────────────────────────────────
{
    /** 假 fetch：按脚本返回，并记录每次请求。 */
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
    const tokenOk = (token = 'TOKEN-1', expiresIn = 7200) => json({ errcode: 0, errmsg: 'ok', access_token: token, expires_in: expiresIn });

    let clock = 1_000_000;
    const now = () => clock;

    {
        const { requests, impl } = fakeFetch((record) => record.url.includes('/gettoken')
            ? tokenOk() : json({ errcode: 0, errmsg: 'ok', msgid: 'MSG-1', invaliduser: '' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '你好' });
        eq('出站成功', sent.ok, true);
        eq('出站带回 msgid', sent.messageId, 'MSG-1');
        eq('第一次先取令牌', requests[0]?.url.includes('/cgi-bin/gettoken'), true);
        contains('取令牌带上 corpid', requests[0]?.url, `corpid=${CORP_ID}`);
        contains('取令牌带上 corpsecret', requests[0]?.url, `corpsecret=${SECRET}`);
        eq('令牌只取一次', requests.filter(r => r.url.includes('/gettoken')).length, 1);
        contains('发消息打 /cgi-bin/message/send', requests[1]?.url, '/cgi-bin/message/send');
        contains('令牌拼在 query 上', requests[1]?.url, 'access_token=TOKEN-1');
        eq('私聊用 touser', requests[1]?.body?.touser, 'zhangsan');
        eq('消息类型是 text', requests[1]?.body?.msgtype, 'text');
        eq('正文进 text.content', requests[1]?.body?.text?.content, '你好');
        eq('agentid 是数字', requests[1]?.body?.agentid, 1000002);
        eq('出站成功计入 stats.sent', adapter.status().stats.sent, 1);

        // 令牌缓存：第二次发不该再取令牌。
        const again = await adapter.send(`wecom:${CORP_ID}:private:lisi`, { text: '第二条' });
        eq('第二次出站成功', again.ok, true);
        eq('缓存命中时不再取令牌', requests.filter(r => r.url.includes('/gettoken')).length, 1);
        eq('缓存命中计入 tokenHits', adapter.status().stats.tokenHits, 1);

        // expires_in − 60s：过期前 60 秒就该重取，而不是撞上 42001。
        clock += 7200 * 1000 - 60_000 + 1;
        await adapter.send(`wecom:${CORP_ID}:private:lisi`, { text: '第三条' });
        eq('过了 expires_in−60s 就重新取令牌',
            requests.filter(r => r.url.includes('/gettoken')).length, 2);
    }

    {
        const { requests, impl } = fakeFetch((record) => record.url.includes('/gettoken')
            ? tokenOk('TOKEN-2') : json({ errcode: 0, errmsg: 'ok', msgid: 'MSG-2' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        await adapter.send(`wecom:${CORP_ID}:group:dept-7`, { text: '部门通知' });
        const send = requests.at(-1);
        eq('group 会话映射到 toparty', send?.body?.toparty, 'dept-7');
        eq('group 会话不带 touser', send?.body?.touser, undefined);
        await adapter.send(`wecom:${CORP_ID}:channel:tag-9`, { text: '标签通知' });
        eq('channel 会话映射到 totag', requests.at(-1)?.body?.totag, 'tag-9');
        await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '指定收件人', toParty: 'dept-1' });
        eq('payload 里的 toParty 别名被认（手册写法）', requests.at(-1)?.body?.toparty, 'dept-1');
    }

    {
        // 42001：刷新令牌 + 重试一次 → 成功。
        const { requests, impl } = fakeFetch((record) => {
            if (record.url.includes('/gettoken'))
                return tokenOk(`TOKEN-${requests.filter(r => r.url.includes('/gettoken')).length}`);
            return requests.filter(r => r.url.includes('/message/send')).length === 1
                ? json({ errcode: 42001, errmsg: 'access_token expired' })
                : json({ errcode: 0, errmsg: 'ok', msgid: 'MSG-3' });
        });
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '过期令牌' });
        eq('42001 后重试成功', sent.ok, true);
        eq('重试标记 retried', sent.retried, true);
        eq('重试说明是第二次尝试', sent.attempts, 2);
        eq('42001 后刷新了令牌（取令牌两次）',
            requests.filter(r => r.url.includes('/gettoken')).length, 2);
        eq('发了两次消息', requests.filter(r => r.url.includes('/message/send')).length, 2);
        eq('重试计入 stats.retries', adapter.status().stats.retries, 1);
    }

    {
        // 42001 一直回：只重试一次，绝不循环。
        const { requests, impl } = fakeFetch((record) => record.url.includes('/gettoken')
            ? tokenOk() : json({ errcode: 42001, errmsg: 'access_token expired' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '一直过期' });
        eq('两次都 42001 时最终失败', sent.ok, false);
        eq('最终失败的 errcode 是 42001', sent.errcode, 42001);
        eq('一共只发两次（不循环）', requests.filter(r => r.url.includes('/message/send')).length, 2);
    }

    {
        // 非令牌类错误码：不重试，直接报。
        const { requests, impl } = fakeFetch((record) => record.url.includes('/gettoken')
            ? tokenOk() : json({ errcode: 60020, errmsg: 'not allow to access from your ip' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: 'IP 不在白名单' });
        eq('非令牌类错误码不重试', sent.reason, 'errcode');
        eq('只发一次', requests.filter(r => r.url.includes('/message/send')).length, 1);
        contains('detail 带上 errcode 与 errmsg', sent.detail, 'errcode=60020');
    }

    {
        const { impl } = fakeFetch(() => ({ ok: false, status: 500, json: async () => ({}) }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '网关挂了' });
        eq('非 2xx 单独报 http-status', sent.reason, 'http-status');
        eq('http-status 带回状态码', sent.status, 500);
    }

    {
        const { impl } = fakeFetch(() => { throw new Error('ECONNRESET'); });
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '连不上' });
        eq('网络异常单独报 network', sent.reason, 'network');
        contains('网络异常的 detail 保留原始错误', String(sent.detail), 'ECONNRESET');
    }

    {
        const { impl } = fakeFetch(() => json({ errcode: 40013, errmsg: 'invalid corpid' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const sent = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: 'corpid 错了' });
        eq('取令牌失败单独报 auth-failed', sent.reason, 'auth-failed');
        eq('取令牌失败回带 errcode', sent.errcode, 40013);
    }

    {
        const { requests, impl } = fakeFetch(() => tokenOk());
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        const empty = await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: '   ' });
        eq('空正文不发请求', empty.reason, 'empty-text');
        eq('空正文时一次请求都没发', requests.length, 0);
        const foreign = await adapter.send('qq:bot-self:private:1', { text: '串台' });
        eq('别人的 threadKey 拒发', foreign.reason, 'bad-thread-key');
        const broken = await adapter.send(undefined, undefined);
        eq('参数全缺也不抛', broken.reason, 'bad-thread-key');
    }

    {
        const { requests, impl } = fakeFetch((record) => record.url.includes('/gettoken')
            ? tokenOk() : json({ errcode: 0, errmsg: 'ok', msgid: 'MSG-4' }));
        const adapter = new adapterMod.WecomAdapter({ settings: configOf(), log: SILENT, fetchImpl: impl, now: () => 0 });
        await adapter.send(`wecom:${CORP_ID}:private:zhangsan`, { text: 'x' });
        eq('令牌不出现在请求头里（企业微信只认 query）',
            JSON.stringify(requests[1]?.init?.headers ?? {}).includes('TOKEN-1'), false);
        check('status() 不含令牌明文',
            !JSON.stringify(adapter.status()).includes('TOKEN-1'), JSON.stringify(adapter.status()));
        check('status() 带令牌指纹以外的自检面',
            adapter.status().tokenCached === true && adapter.status().aesKeyReady === true,
            JSON.stringify(adapter.status()));
    }
}

// ── §7 apply：注册 / 卸载 / 边界 ────────────────────────────────────────
{
    const silent = { lines: [], info(...a) { this.lines.push(['info', a.join(' ')]); },
        warn(...a) { this.lines.push(['warn', a.join(' ')]); },
        error(...a) { this.lines.push(['error', a.join(' ')]); }, debug() {} };
    const provided = new Map();
    const effects = [];
    const ctx = {
        get: (key) => provided.get(key),
        logger: () => silent,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => effects.push(fn),
    };
    const adapter = mod.apply(ctx, { corpId: CORP_ID, corpSecret: SECRET, token: CALLBACK_TOKEN, agentId: 1 });
    check('apply 返回适配器实例', adapter !== undefined && adapter.platform === 'wecom');
    eq('apply 只注册一项 effect', effects.length, 1);
    for (const fn of effects)
        fn();
    eq('ctx.effect 里 provide 了自己的服务键', provided.get(mod.BOT_WECOM_SERVICE_KEY) === adapter, true);
    contains('核心缺席时只 warn 不抛', silent.lines.map(([, line]) => line).join('\n'), 'bot-core 未装载');

    const disposers = [];
    const home = mkdtempSync(join(tmpdir(), 'ondra-bot-wecom-apply-'));
    const core = new coreMod.BotCore({
        log: { info() {}, warn() {}, error() {}, debug() {} }, settings: {}, dialogue: () => undefined,
        gateway: () => undefined, path: () => undefined, identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'), auditFile: join(home, 'rate-audit.jsonl'),
    });
    const ctx2 = {
        get: (key) => (key === 'ondra-bot-core' ? core : provided.get(key)),
        logger: () => silent,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); },
    };
    mod.apply(ctx2, { corpId: CORP_ID, corpSecret: SECRET, token: CALLBACK_TOKEN, agentId: 1 });
    eq('核心在场时适配器被 core 收下', core.status().adapters.length, 1);
    eq('注册过去的 botId 是 corpId', core.status().adapters[0]?.botId, CORP_ID);
    for (const dispose of disposers)
        dispose();
    eq('撤销后适配器从 core 里摘掉', core.status().adapters.length, 0);
    eq('撤销后服务键也撤了', provided.has(mod.BOT_WECOM_SERVICE_KEY), false);

    const disabledEffects = [];
    const disabled = mod.apply({
        get: () => undefined, logger: () => silent, provide: () => () => {},
        effect: (fn) => disabledEffects.push(fn),
    }, { enable: false });
    eq('enable=false 时不注册适配器', disabled, undefined);
    eq('enable=false 时不注册 effect', disabledEffects.length, 0);
    contains('enable=false 时日志说清是关闭', silent.lines.map(([, line]) => line).join('\n'), '关闭');

    const shorter = mod.apply({ get: () => undefined, logger: () => silent,
        provide: () => () => {}, effect: () => {} }, { corpId: 'ww1', corpSecret: 'short', token: 't' });
    contains('corpSecret 太短时加载期就 warn（不等第一包回调才发现）',
        silent.lines.map(([, line]) => line).join('\n'), '32 字节');

    const started = await shorter.start();
    eq('start() 后自检面 started=true', started.started, true);
    eq('start() 的环境里 AES 密钥不可用', started.aesKeyReady, false);
    await shorter.stop();
    await shorter.stop();
    eq('stop() 幂等', shorter.status().started, false);
    eq('stop() 后令牌缓存被清', shorter.status().tokenCached, false);
}

// ── 汇总 ────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL bot-wecom 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK bot-wecom 适配器门禁通过（${ok.length} 项断言，覆盖 §17.10 P6 的企业微信行）`);
process.exit(0);
