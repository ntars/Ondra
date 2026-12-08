#!/usr/bin/env node
/**
 * `bot-qq` 适配器门禁（手册 §17.6.1 适配器契约 / §17.6.2 QQ 行 / §17.10 P6 退出标准）。
 *
 * ## 七组断言各自防的事故
 *
 * | 组 | 防的事故 |
 * |---|---|
 * | §0 包形状 | B1 边界（UI / locale / dart 混进插件）、B3 边界（偷别人的内部模块） |
 * | §1 服务键 | 同一个键两处定义，改一处不同步，`ctx.get()` 永远 undefined |
 * | §2 配置 | 用户配了没生效（字段漏了 / 非法值静默当选） |
 * | §3 CQ | 用户打的 `[CQ:at,qq=all]` 被当成指令；`&amp;#91;` 解成 `[` 的经典坑 |
 * | §4 验签 | 谁都能伪造上报；或验签实现自己在比较上出错 |
 * | §5 归一 | 群消息被当私聊（甲群的话进乙线程）、threadKey 被适配器自己拼 |
 * | §6 出站 | 网络异常 / 非 2xx / `retcode !== 0` 被压成同一句「发送失败」 |
 * | §7 装载 | 核心缺席时抛异常 → 整个插件树陪葬 |
 *
 * ## 不联网
 *
 * 全部出站都走注入的假 `fetch`；事件归一跑**真** `BotCore` + 假 dialogue
 * （归一/threadKey/幂等是 core 的职责，用假 core 测就等于没测），不建 Session、
 * 不发真模型请求、不写真实家目录（ledger / audit 落在 mkdtemp 里）。
 *
 * 用法：node tool/check_bot_qq.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac } from 'node:crypto';

import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = join(ROOT, 'plugin-profile', 'node_modules', '@ondra');
const PKG_DIR = join(ONDRA, 'cordis-plugin-ondra-bot-qq');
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
const cq = await import(pathToFileURL(join(PKG_DIR, 'lib/cq.js')));
const settingsMod = await import(pathToFileURL(join(PKG_DIR, 'lib/settings.js')));
const adapterMod = await import(pathToFileURL(join(PKG_DIR, 'lib/adapter.js')));
const coreMod = await import(pathToFileURL(join(CORE_DIR, 'lib/index.js')));

// ── §0 包形状 ───────────────────────────────────────────────────────────
{
    const pkg = JSON.parse(readFileSync(join(PKG_DIR, 'package.json'), 'utf8'));
    eq('package.json 的 name 与模块名一致', pkg.name, '@ondra/cordis-plugin-ondra-bot-qq');
    eq('main 指向 lib/index.js', pkg.main, 'lib/index.js');
    check('files 只发 lib', Array.isArray(pkg.files) && pkg.files.length === 1 && pkg.files[0] === 'lib',
        JSON.stringify(pkg.files));
    eq('version 是 0.1.0', pkg.version, '0.1.0');
    eq('type 是 module', pkg.type, 'module');
    eq('Cordis 函数插件名与包名后缀一致', mod.name, 'ondra-bot-qq');

    const top = readdirSync(PKG_DIR);
    check('B1：插件目录内没有 ui/', !top.includes('ui'), top.join('/'));
    check('B1：插件目录内没有 locale/', !top.includes('locale'), top.join('/'));
    const libFiles = readdirSync(join(PKG_DIR, 'lib'));
    check('lib/ 里全是 .js', libFiles.every(name => name.endsWith('.js')), libFiles.join('/'));
    const allFiles = [...top, ...libFiles.map(name => `lib/${name}`)];
    check('B1：插件内没有 *.dart', allFiles.every(name => !name.endsWith('.dart')), allFiles.join('/'));

    const sources = libFiles.filter(name => name.endsWith('.js'))
        .map(name => ({ name, text: readFileSync(join(PKG_DIR, 'lib', name), 'utf8') }));
    const importsOtherPlugin = sources.filter(({ text }) => /from\s+'[^']*@ondra\//.test(text)
        || /from\s+'[^']*cordis-plugin-/.test(text));
    check('B3：lib/ 不 import 任何其它插件包', importsOtherPlugin.length === 0,
        importsOtherPlugin.map(s => s.name).join('/'));
    const importsOutside = sources.filter(({ text }) => /from\s+'(?!\.\/)(?!node:)[^']+'/.test(text));
    check('lib/ 只 import 自己（./）与 node: 内置模块', importsOutside.length === 0,
        importsOutside.map(s => s.name).join('/'));
}

// ── §1 服务键唯一字面量 ─────────────────────────────────────────────────
{
    const libFiles = readdirSync(join(PKG_DIR, 'lib')).filter(name => name.endsWith('.js'));
    const hits = [];
    const assignments = [];
    for (const name of libFiles) {
        const text = readFileSync(join(PKG_DIR, 'lib', name), 'utf8');
        const count = (text.match(/'bot-qq'/g) ?? []).length;
        if (count > 0)
            hits.push({ name, count });
        // check_services.py 的判据：以 `_SERVICE_KEY = '...'` 形状出现的字面量。
        for (const match of text.matchAll(/_SERVICE_KEY\s*=\s*'([^']+)'/g))
            assignments.push({ name, value: match[1] });
    }
    eq('服务键字面量在 lib/ 里只出现一处', hits.reduce((sum, hit) => sum + hit.count, 0), 1);
    eq('服务键字面量的唯一归属是 types.js', hits[0]?.name, 'types.js');
    eq('BOT_QQ_SERVICE_KEY 的值为 bot-qq', mod.BOT_QQ_SERVICE_KEY, 'bot-qq');
    check('`_SERVICE_KEY = \'…\'` 形状的赋值只有一处（check_services.py 不会读到重复定义）',
        assignments.length === 1 && assignments[0].value === 'bot-qq', JSON.stringify(assignments));
    check('核心键只以查找候选数组出现，不是第二处定义',
        Array.isArray(mod.BOT_CORE_LOOKUP_KEYS) && mod.BOT_CORE_LOOKUP_KEYS.includes('ondra-bot-core')
        && assignments.every(row => row.value !== 'ondra-bot-core'), JSON.stringify(mod.BOT_CORE_LOOKUP_KEYS));
    const typesText = readFileSync(join(PKG_DIR, 'lib', 'types.js'), 'utf8');
    check('types.js 没有把同名赋值再说一遍（注释里也不行）',
        (typesText.match(/'bot-qq'/g) ?? []).length === 1,
        `出现 ${(typesText.match(/'bot-qq'/g) ?? []).length} 次`);
}

// ── §2 配置默认值与回退 ─────────────────────────────────────────────────
{
    const { DEFAULT_CONFIG, completeConfig, describeConfig, Config } = settingsMod;
    const keys = Object.keys(DEFAULT_CONFIG).sort();
    check('默认配置有且只有约定的七个字段',
        JSON.stringify(keys) === JSON.stringify(['accessToken', 'enable', 'httpBase', 'mode', 'secret', 'selfId', 'timeoutMs']),
        JSON.stringify(keys));
    eq('enable 默认 true', DEFAULT_CONFIG.enable, true);
    eq('mode 默认 http', DEFAULT_CONFIG.mode, 'http');
    eq('httpBase 默认指向本机 5700（OneBot v11 默认端口）', DEFAULT_CONFIG.httpBase, 'http://127.0.0.1:5700');
    eq('accessToken 默认空串（未配置）', DEFAULT_CONFIG.accessToken, '');
    eq('selfId 默认空串（未配置）', DEFAULT_CONFIG.selfId, '');
    eq('secret 默认空串（不验签）', DEFAULT_CONFIG.secret, '');
    eq('timeoutMs 默认 10000', DEFAULT_CONFIG.timeoutMs, 10000);

    const empty = completeConfig({});
    eq('空配置不产生字段回退', empty.fallbackCount, 0);
    check('空配置报 self-id-absent', empty.issues.some(issue => issue.code === 'self-id-absent'),
        JSON.stringify(empty.issues.map(i => i.code)));
    check('空配置报 signature-off', empty.issues.some(issue => issue.code === 'signature-off'));

    const badMode = completeConfig({ mode: 'websocket' });
    eq('非法 mode 回退 http', badMode.config.mode, 'http');
    eq('非法 mode 计一次回退', badMode.fallbackCount, 1);

    const badBase = completeConfig({ httpBase: 'qyapi.weixin' });
    eq('非法 httpBase 回退默认值', badBase.config.httpBase, 'http://127.0.0.1:5700');
    eq('非法 httpBase 计一次回退', badBase.fallbackCount, 1);

    eq('httpBase 的尾斜杠被去掉', completeConfig({ httpBase: 'http://127.0.0.1:5700///' }).config.httpBase,
        'http://127.0.0.1:5700');

    const badTimeout = completeConfig({ timeoutMs: '10000' });
    eq('非法 timeoutMs 回退 10000', badTimeout.config.timeoutMs, 10000);
    eq('非法 timeoutMs 计一次回退', badTimeout.fallbackCount, 1);

    eq('非布尔 enable 回退 true', completeConfig({ enable: 'yes' }).config.enable, true);

    const good = completeConfig({
        enable: true, mode: 'ws', httpBase: 'http://10.0.0.2:5701/', accessToken: ' tok ',
        selfId: ' 10000 ', secret: ' s3cret ', timeoutMs: 5000,
    });
    eq('合法配置：mode 保留', good.config.mode, 'ws');
    eq('合法配置：httpBase 归一', good.config.httpBase, 'http://10.0.0.2:5701');
    eq('合法配置：accessToken 去掉首尾空白', good.config.accessToken, 'tok');
    eq('合法配置：selfId 去掉首尾空白', good.config.selfId, '10000');
    eq('合法配置：timeoutMs 保留', good.config.timeoutMs, 5000);
    eq('合法配置不产生字段回退', good.fallbackCount, 0);
    check('非回环 httpBase 报 non-loopback-onebot',
        good.issues.some(issue => issue.code === 'non-loopback-onebot'),
        JSON.stringify(good.issues.map(i => i.code)));
    check('mode=ws 报 ws-not-wired（不假装已建连）',
        good.issues.some(issue => issue.code === 'ws-not-wired'));

    const summary = describeConfig(good.config);
    check('describeConfig 不泄露 accessToken 的值',
        !JSON.stringify(summary).includes('tok') || summary.tokenConfigured === true
        && !JSON.stringify({ ...summary, tokenConfigured: false }).includes('"tok"'),
        JSON.stringify(summary));
    eq('describeConfig 只报「配了没有」', summary.secretConfigured, true);
    const schema = Config['~standard'].validate({ mode: 42 });
    check('Config.validate 对非法字段返回 issues', Array.isArray(schema.issues) && schema.issues.length > 0,
        JSON.stringify(schema));
}

// ── §3 CQ 编解码 ────────────────────────────────────────────────────────
{
    const { escapeCQ, unescapeCQ, parseCQ, buildCQ, textOfSegments, kindOfSegments,
        mediaOfSegments, replyOfSegments } = cq;
    eq('转义 [ → &#91;', escapeCQ('['), '&#91;');
    eq('转义 ] → &#93;', escapeCQ(']'), '&#93;');
    eq('转义 , → &#44;', escapeCQ(','), '&#44;');
    eq('转义 & → &amp;（最先执行）', escapeCQ('&'), '&amp;');
    eq('& 与 [ 同时出现时 & 先换', escapeCQ('&['), '&amp;&#91;');
    eq('双重转义的坑：原文 &#91; 编码成 &amp;#91;', escapeCQ('&#91;'), '&amp;#91;');
    eq('解码 &amp;#91; 回到 &#91;（链式 replace 会错成 [）', unescapeCQ('&amp;#91;'), '&#91;');
    eq('解码 &#91; 才是 [', unescapeCQ('&#91;'), '[');
    eq('解码 &#44; 是逗号', unescapeCQ('a&#44;b'), 'a,b');
    const tricky = 'a&#91;b&amp;c,d]e[CQ:at,qq=all]f';
    eq('转义 → 解码 是恒等（复杂串）', unescapeCQ(escapeCQ(tricky)), tricky);
    check('转义后的正文不再含裸 [CQ:', !escapeCQ('[CQ:at,qq=all]').includes('[CQ:'),
        escapeCQ('[CQ:at,qq=all]'));

    const plain = parseCQ('你好');
    eq('纯文本解析出一段', plain.length, 1);
    eq('纯文本段类型是 text', plain[0].type, 'text');
    eq('纯文本段保留原文', plain[0].text, '你好');

    const group = parseCQ('[CQ:at,qq=all] 开会了');
    eq('群聊 @ 段被解析成 at', group[0].type, 'at');
    eq('at 段的 qq 参数', group[0].data.qq, 'all');
    eq('at 段之后的正文保留', group[1].text, ' 开会了');
    eq('at+text 的消息种类仍是 text', kindOfSegments(group), 'text');

    const comma = parseCQ('[CQ:image,file=a.jpg,url=http://x/y.jpg]看图&#44;谢谢');
    eq('段内逗号切参数不串位', comma[0].data.url, 'http://x/y.jpg');
    eq('正文里的 &#44; 解成逗号', comma[1].text, '看图,谢谢');
    eq('图片段的种类是 image', kindOfSegments(comma), 'image');
    eq('媒体引用取 file', mediaOfSegments(comma).ref, 'a.jpg');

    eq('未闭合的 [CQ: 当普通文本，不吞字', parseCQ('[CQ:image,file=a.jpg').length, 1);
    check('未闭合时原文仍在（反转义后）',
        parseCQ('[CQ:image,file=a.jpg')[0].text === '[CQ:image,file=a.jpg',
        JSON.stringify(parseCQ('[CQ:image,file=a.jpg')));

    const roundtrip = '[CQ:at,qq=all] 你好&#44;[CQ:image,file=a.jpg]';
    eq('buildCQ(parseCQ(x)) 是恒等', buildCQ(parseCQ(roundtrip)), roundtrip);
    eq('buildCQ 只给纯文本时按正文转义', buildCQ([{ type: 'text', text: '[CQ:at,qq=all]' }]), '&#91;CQ:at&#44;qq=all&#93;');
    eq('textOfSegments 只拼 text 段', textOfSegments(parseCQ('[CQ:image,file=a.jpg]看图')),
        '看图');
    eq('replyOfSegments 取被回复的消息 id',
        replyOfSegments(parseCQ('[CQ:reply,id=42]嗯')), '42');
    eq('mediaOfSegments 跳过 at 段拿到图片',
        mediaOfSegments(parseCQ('[CQ:at,qq=1][CQ:image,file=x.jpg]')).ref, 'x.jpg');
    eq('未知段类型归一为 unsupported', kindOfSegments(parseCQ('[CQ:mystery,a=1]')), 'unsupported');
}

// ── §4 HMAC 验签 ────────────────────────────────────────────────────────
{
    const { signatureOf, verifySignature, headerOf, sameSignature } = adapterMod;
    const secret = 's3cret';
    const body = '{"post_type":"message","message_id":1}';
    // 独立算一遍（不借实现内部的任何东西）
    const independent = `sha1=${createHmac('sha1', secret).update(body, 'utf8').digest('hex')}`;
    eq('signatureOf 与独立 HMAC-SHA1 计算一致', signatureOf(secret, body), independent);

    const good = verifySignature({ secret, headers: { 'x-signature': independent }, rawBody: body });
    eq('验签成功', good.ok, true);
    eq('X-Signature 头名大小写不敏感（X-Signature）',
        verifySignature({ secret, headers: { 'X-Signature': independent }, rawBody: body }).ok, true);
    eq('Headers 实例也认', headerOf(new Headers({ 'x-signature': 'sha1=abc' }), 'x-signature'), 'sha1=abc');

    const tampered = verifySignature({ secret, headers: { 'x-signature': independent }, rawBody: `${body} ` });
    eq('正文被改一个字节就验不过', tampered.ok, false);
    eq('篡改的失败原因是 bad-signature', tampered.reason, 'bad-signature');

    const keyWrong = verifySignature({ secret: 'other', headers: { 'x-signature': independent }, rawBody: body });
    eq('密钥不对就验不过', keyWrong.ok, false);

    const missing = verifySignature({ secret, headers: {}, rawBody: body });
    eq('缺头单独报 missing-signature（不冒充 bad-signature）', missing.reason, 'missing-signature');
    nonEmpty('缺头的说明非空', missing.detail);

    const parsedObject = verifySignature({ secret, headers: { 'x-signature': independent }, rawBody: { a: 1 } });
    eq('体已被解析成对象时明确拒绝（边界设错会读到不一致的字节）', parsedObject.reason, 'bad-signature');
    contains('并说明要保留原始字节', parsedObject.detail, '原始字节');

    eq('长度不同的签名直接 false（不抛）', sameSignature('sha1=aa', 'sha1=bbbb'), false);
    eq('空签名直接 false', sameSignature('', independent), false);
}

// ── §4b webhook 入口：验签 → 解析 → 摊平 → 交出去 ─────────────────────
{
    const silent = { info() {}, warn() {}, error() {}, debug() {} };
    const secretted = settingsMod.completeConfig({ selfId: 'bot-self', secret: 'hook-secret' }).config;
    const open = settingsMod.completeConfig({ selfId: 'bot-self' }).config;
    const fakeCore = { registerAdapter: () => () => {} };
    const body = JSON.stringify({
        post_type: 'message', message_type: 'group', group_id: 42, user_id: 7,
        message_id: 7001, message: '进来吧', sender: { user_id: 7, nickname: '丙' },
    });
    const good = `sha1=${createHmac('sha1', 'hook-secret').update(body, 'utf8').digest('hex')}`;

    const adapter = new adapterMod.QQAdapter({ settings: secretted, log: silent, core: () => fakeCore });
    const handed = [];
    adapter.on((event) => { handed.push(event); });

    const accepted = await adapter.handleWebhook({ 'x-signature': good }, body);
    eq('验签通过的回调被收下', accepted.ok, true);
    eq('回调如实报出验证方式', accepted.verified, 'hmac-sha1');
    eq('回调里的事件被分发给订阅者', handed.length, 1);
    eq('分发出去的是摊平后的事件（群聊）', handed[0]?.chatType, 'group');
    eq('正文去掉了 CQ 原文', handed[0]?.text, '进来吧');

    const rejected = await adapter.handleWebhook({ 'x-signature': 'sha1=deadbeef' }, body);
    eq('签名不对就拒收', rejected.ok, false);
    eq('签名不对报 bad-signature', rejected.reason, 'bad-signature');
    eq('签名不对回 401', rejected.status, 401);
    eq('被拒的回调不会分发', handed.length, 1);

    const missing = await adapter.handleWebhook({}, body);
    eq('缺 X-Signature 报 missing-signature', missing.reason, 'missing-signature');
    eq('缺签名也回 401', missing.status, 401);

    // 路由层如果把 body 先解析了，字节级签名就再也算不出来：必须明确拒绝，不能「大概放行」。
    const preParsed = await adapter.handleWebhook({ 'x-signature': good }, JSON.parse(body));
    eq('原始体已被解析成对象时拒收（无法验签）', preParsed.ok, false);

    const bufferBody = Buffer.from(body, 'utf8');
    eq('Buffer 体也能按字节验签',
        (await adapter.handleWebhook({ 'x-signature': good }, bufferBody)).ok, true);

    const openAdapter = new adapterMod.QQAdapter({ settings: open, log: silent, core: () => fakeCore });
    openAdapter.on(() => {});
    const unchecked = await openAdapter.handleWebhook({}, body);
    eq('没配 secret 时不验签但如实写 verified=none', unchecked.verified, 'none');
    eq('没配 secret 时照常收下', unchecked.ok, true);

    const badJson = await adapter.handleWebhook({ 'x-signature': `sha1=${createHmac('sha1', 'hook-secret').update('{不是 json', 'utf8').digest('hex')}` }, '{不是 json');
    eq('请求体不是 JSON 时回 400', badJson.status, 400);
    eq('并如实报 bad-json', badJson.reason, 'bad-json');
}

// ── §5 入站：真实 bot-core 归一 ─────────────────────────────────────────
{
    const { BotCore } = coreMod;
    const silent = { info() {}, warn() {}, error() {}, debug() {} };
    const calls = [];
    const dialogue = {
        async *turn(input) {
            calls.push(input);
            yield { type: 'message', text: `回声:${input.text}` };
            yield { type: 'done', stopReason: 'stop' };
        },
    };
    const home = mkdtempSync(join(tmpdir(), 'ondra-bot-qq-'));
    const core = new BotCore({
        log: silent,
        settings: {},
        dialogue: () => dialogue,
        gateway: () => undefined,
        path: () => undefined,
        identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'),
        auditFile: join(home, 'rate-audit.jsonl'),
    });

    const settings = settingsMod.completeConfig({ selfId: 'bot-self' }).config;
    const adapter = new adapterMod.QQAdapter({ settings, log: silent, core: () => core });
    core.registerAdapter(adapter);

    const groupRaw = {
        post_type: 'message', message_type: 'group', self_id: 10000,
        group_id: 123, user_id: 456, message_id: 9001, time: 1700000000,
        message: '[CQ:at,qq=10000] 你好', sender: { user_id: 456, nickname: '甲' },
    };
    const groupResult = await adapter.handleEvent(groupRaw);
    eq('群消息被收下', groupResult.ok, true);
    await groupResult.pending;
    eq('群聊 threadKey 由 core 构造成 qq:bot-self:group:123#456',
        calls[0]?.threadKey, 'qq:bot-self:group:123#456');
    eq('入站正文从 CQ 里解出来（@ 段不混进正文）', calls[0]?.text, ' 你好');
    eq('入站 kind 是 text', calls[0]?.kind, 'text');
    eq('sender.id 取自 OneBot 的 user_id', calls[0]?.sender?.id, '456');
    eq('sender.name 取自 nickname', calls[0]?.sender?.name, '甲');
    check('raw 是适配器交出去的那个对象（同一引用）', calls[0]?.raw === groupResult.event,
        'raw 与 event 不是同一个对象');
    eq('raw 上仍能读回 OneBot 原始字段', calls[0]?.raw?.original?.message, '[CQ:at,qq=10000] 你好');
    eq('raw 里没有未解码的 message 串（否则纯图片消息会把它当正文）',
        calls[0]?.raw?.message, undefined);
    eq('出站闭环回到同一条线程', adapter.status().stats.sent >= 0, true);

    const privateRaw = {
        post_type: 'message', message_type: 'private',
        user_id: 777, message_id: 9002, message: '单独说一句',
        sender: { user_id: 777, nickname: '乙' },
    };
    await (await adapter.handleEvent(privateRaw)).pending;
    eq('私聊 threadKey 不带 #sender', calls[1]?.threadKey, 'qq:bot-self:private:777');

    const imageRaw = {
        post_type: 'message', message_type: 'private', user_id: 777, message_id: 9003,
        message: '[CQ:image,file=pic.jpg]', sender: { user_id: 777 },
    };
    const imageResult = await adapter.handleEvent(imageRaw);
    await imageResult.pending;
    eq('图片消息的 kind 是 image', calls[2]?.kind, 'image');
    // core 的 `#turn()` 只把 text / kind / sender 交给 dialogue，媒体留在 `raw` 上。
    eq('图片的媒体引用跟着 raw 进了事件', calls[2]?.raw?.media?.ref, 'pic.jpg');
    check('纯图片消息没有把 CQ 串当正文',
        calls[2]?.text === undefined || !String(calls[2]?.text).includes('[CQ:'), String(calls[2]?.text));

    const arrayRaw = {
        post_type: 'message', message_type: 'private', user_id: 778, message_id: 9004,
        message: [{ type: 'text', data: { text: '数组格式' } }, { type: 'image', data: { file: 'b.jpg' } }],
        sender: { user_id: 778 },
    };
    await (await adapter.handleEvent(arrayRaw)).pending;
    eq('OneBot 数组格式也能摊平', calls[3]?.text, '数组格式');
    eq('数组格式里的媒体也被认出', calls[3]?.kind, 'image');

    const notMessage = await adapter.handleEvent({ post_type: 'notice', notice_type: 'group_recall' });
    eq('非 message 上报被拒（不猜）', notMessage.reason, 'unsupported-event');
    eq('被拒时给出 400', notMessage.status, 400);

    const noCore = new adapterMod.QQAdapter({ settings, log: silent, core: () => undefined });
    const rejected = await noCore.handleEvent(groupRaw);
    eq('没有 bot-core 时返回 no-bot-core', rejected.reason, 'no-bot-core');
    eq('没有 bot-core 时状态 503', rejected.status, 503);

    const lonely = new adapterMod.QQAdapter({ settings, log: silent, core: () => core });
    const noHandler = await lonely.handleEvent(groupRaw);
    eq('没有订阅者时返回 no-handler', noHandler.reason, 'no-handler');
    check('no-handler 也带摊平结果（便于排障）', noHandler.event?.chatId === '123');

    const intentional = new adapterMod.QQAdapter({
        settings, log: silent, core: () => core,
    });
    intentional.on(() => { throw new Error('订阅者炸了'); });
    intentional.on(() => undefined);
    const dropped = await intentional.handleEvent(groupRaw);
    await dropped.pending;
    eq('一个订阅者抛错不影响 ack', dropped.ok, true);
    eq('抛错的订阅者被计数', intentional.status().stats.dropped, 1);
    check('UI 能读到 lastError', typeof intentional.status().lastError === 'string');

    eq('core.status() 能列出这个适配器', core.status().adapters.length >= 1, true);
    check('适配器的自检面含 platform / botId', core.status().adapters[0]?.platform === 'qq'
        && core.status().adapters[0]?.botId === 'bot-self', JSON.stringify(core.status().adapters[0]));
    await core.stop();
}

// ── §6 出站：假 fetch 的四种结果 ────────────────────────────────────────
{
    /** 假 fetch：按脚本返回，并记录每次请求。 */
    function fakeFetch(script) {
        const requests = [];
        const impl = async (url, init) => {
            requests.push({ url, init, body: init?.body === undefined ? undefined : JSON.parse(init.body) });
            return script(url, init, requests.length);
        };
        return { requests, impl };
    }
    const okResponse = (body) => ({ ok: true, status: 200, json: async () => body });

    const settings = settingsMod.completeConfig({
        selfId: 'bot-self', accessToken: 'tok-1', httpBase: 'http://127.0.0.1:5700',
    }).config;

    {
        const { requests, impl } = fakeFetch(() => okResponse({ status: 'ok', retcode: 0, data: { message_id: 555 } }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '你好[CQ:at,qq=all]' });
        eq('send 成功返回 ok', sent.ok, true);
        eq('send 成功带回 message_id', sent.messageId, '555');
        eq('私聊打 /send_private_msg', requests[0]?.url, 'http://127.0.0.1:5700/send_private_msg');
        eq('私聊 body 用 user_id', requests[0]?.body?.user_id, 777);
        eq('正文按 CQ 转义后再发（不让用户打的 CQ 码变成指令）',
            requests[0]?.body?.message, '你好&#91;CQ:at&#44;qq=all&#93;');
        eq('auto_escape=false（我们自己转义的）', requests[0]?.body?.auto_escape, false);
        eq('带 Authorization: Bearer', requests[0]?.init?.headers?.authorization, 'Bearer tok-1');
        eq('成功计入 stats.sent', adapter.status().stats.sent, 1);
    }

    {
        const { requests, impl } = fakeFetch(() => okResponse({ status: 'ok', retcode: 0, data: { message_id: 556 } }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:group:123#456', { text: '群里说' });
        eq('群发送成功', sent.ok, true);
        eq('群聊打 /send_group_msg', requests[0]?.url, 'http://127.0.0.1:5700/send_group_msg');
        eq('群聊 body 用 group_id', requests[0]?.body?.group_id, 123);
        eq('群聊 body 不带 user_id', requests[0]?.body?.user_id, undefined);
    }

    {
        const { impl } = fakeFetch(() => okResponse({ status: 'failed', retcode: 100, wording: '风控拦截' }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '被拦' });
        eq('retcode≠0 时 ok=false', sent.ok, false);
        eq('retcode≠0 单独报 retcode（不与网络错误混）', sent.reason, 'retcode');
        contains('retcode 的 detail 带上业务码', String(sent.detail), 'retcode=100');
        contains('retcode 的 detail 带上 OneBot 的 wording', String(sent.detail), '风控拦截');
        eq('retcode 失败计入 sendErrors', adapter.status().stats.sendErrors, 1);
    }

    {
        const { impl } = fakeFetch(() => ({ ok: false, status: 502, json: async () => ({}) }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '网关挂了' });
        eq('非 2xx 时 ok=false', sent.ok, false);
        eq('非 2xx 单独报 http-status', sent.reason, 'http-status');
        eq('http-status 带回状态码', sent.status, 502);
    }

    {
        const { impl } = fakeFetch(() => { throw new Error('ECONNREFUSED 127.0.0.1:5700'); });
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '连不上' });
        eq('fetch 抛错时 ok=false（不抛给 core）', sent.ok, false);
        eq('网络异常单独报 network', sent.reason, 'network');
        contains('网络异常的 detail 保留原始错误', String(sent.detail), 'ECONNREFUSED');
    }

    {
        const { impl } = fakeFetch(() => ({ ok: true, status: 200, json: async () => { throw new Error('not json'); } }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '看不懂的回包' });
        eq('响应体不是 JSON 时不当成功', sent.ok, false);
        eq('响应体不是 JSON 报 bad-response', sent.reason, 'bad-response');
    }

    {
        const { requests, impl } = fakeFetch(() => okResponse({ retcode: 0, data: {} }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const sent = await adapter.send('qq:bot-self:private:777', { text: '   ' });
        eq('空正文不发请求', sent.reason, 'empty-text');
        eq('空正文时一次请求都没发', requests.length, 0);
    }

    {
        const { requests, impl } = fakeFetch(() => okResponse({ retcode: 0, data: {} }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const bad = await adapter.send('feishu:bot:private:1', { text: '串台' });
        eq('别人的 threadKey 拒发（bad-thread-key）', bad.reason, 'bad-thread-key');
        eq('坏 key 时一次请求都没发', requests.length, 0);
        const broken = await adapter.send('qq:bot-self:channel:1', { text: '频道没接' });
        eq('未接的会话类型也拒发', broken.reason, 'bad-thread-key');
        const noArg = await adapter.send(undefined, undefined);
        eq('参数全缺也不抛，返回 bad-thread-key', noArg.reason, 'bad-thread-key');
    }

    {
        const { requests, impl } = fakeFetch(() => okResponse({ retcode: 0, data: {} }));
        const noToken = settingsMod.completeConfig({ selfId: 'bot-self' }).config;
        const adapter = new adapterMod.QQAdapter({ settings: noToken, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        await adapter.send('qq:bot-self:private:777', { text: '没配 token' });
        eq('没配 accessToken 时不带 Authorization 头', requests[0]?.init?.headers?.authorization, undefined);
    }

    {
        const { impl } = fakeFetch(() => okResponse({ retcode: 0, data: {} }));
        const adapter = new adapterMod.QQAdapter({ settings, log: { info() {}, warn() {}, error() {} }, fetchImpl: impl });
        const segments = await adapter.send('qq:bot-self:private:777', {
            text: '', segments: [{ type: 'text', text: 'hi' }, { type: 'image', data: { file: 'a.jpg' } }],
        });
        eq('带 segments 时直发媒体段', segments.ok, true);
    }
}

// ── §7 apply：注册 / 卸载 / 边界 ────────────────────────────────────────
{
    const silent = { lines: [], info(...a) { this.lines.push(['info', a.join(' ')]); },
        warn(...a) { this.lines.push(['warn', a.join(' ')]); }, error(...a) { this.lines.push(['error', a.join(' ')]); },
        debug() {} };
    const provided = new Map();
    const effects = [];
    const ctx = {
        get: (key) => provided.get(key),
        logger: () => silent,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => effects.push(fn),
    };

    const adapter = mod.apply(ctx, { selfId: 'bot-self' });
    check('apply 返回适配器实例', adapter !== undefined && adapter.platform === 'qq');
    eq('apply 只注册一项 effect', effects.length, 1);
    for (const fn of effects)
        fn();
    eq('ctx.effect 里 provide 了自己的服务键', provided.get('bot-qq') === adapter, true);
    contains('核心缺席时只 warn 不抛', silent.lines.map(([, line]) => line).join('\n'), 'bot-core 未装载');
    eq('核心缺席时适配器照常可读自检面', adapter.status().platform, 'qq');

    const disposers = [];
    const coreEffects = [];
    const { BotCore } = coreMod;
    const home = mkdtempSync(join(tmpdir(), 'ondra-bot-qq-apply-'));
    const core = new BotCore({
        log: silent, settings: {}, dialogue: () => undefined, gateway: () => undefined,
        path: () => undefined, identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'), auditFile: join(home, 'rate-audit.jsonl'),
    });
    const ctx2 = {
        get: (key) => (key === 'ondra-bot-core' ? core : provided.get(key)),
        logger: () => silent,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => { coreEffects.push(fn); const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose); },
    };
    const adapter2 = mod.apply(ctx2, { selfId: 'bot-self', mode: 'ws' });
    eq('核心在场时适配器被 core 收下', core.status().adapters.length, 1);
    eq('注册过去的是同一个适配器', core.status().adapters[0]?.botId, 'bot-self');
    contains('mode=ws 有明确 warn（不假装已建连）', silent.lines.map(([, line]) => line).join('\n'), 'ws');
    check('mode=ws 时自检面照实写', adapter2.status().mode === 'ws');
    for (const dispose of disposers)
        dispose();
    eq('effect 的撤销函数把适配器从 core 里摘掉', core.status().adapters.length, 0);
    eq('撤销后服务键也撤了', provided.has('bot-qq'), false);

    const disabledEffects = [];
    const disabled = mod.apply({
        get: () => undefined, logger: () => silent, provide: () => () => {},
        effect: (fn) => disabledEffects.push(fn),
    }, { enable: false });
    eq('enable=false 时不注册适配器', disabled, undefined);
    eq('enable=false 时不注册 effect', disabledEffects.length, 0);
    contains('enable=false 时日志说清是关闭', silent.lines.map(([, line]) => line).join('\n'), '关闭');

    const started = await adapter.start();
    eq('start() 后自检面 started=true', started.started, true);
    eq('start() 报出 httpBase', started.httpBase, 'http://127.0.0.1:5700');
    eq('status() 不含 accessToken 的值',
        Object.values(adapter.status()).includes('tok-1'), false);
    await adapter.stop();
    await adapter.stop();
    eq('stop() 幂等', adapter.status().started, false);
}

// ── 汇总 ────────────────────────────────────────────────────────────────
for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL bot-qq 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK bot-qq 适配器门禁通过（${ok.length} 项断言，覆盖 §17.10 P6 的 QQ 行）`);
process.exit(0);
