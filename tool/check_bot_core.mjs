#!/usr/bin/env node
/**
 * bot-core 门禁（手册 §17.6.1 五个必须 / §17.10 P5 退出标准①–⑤）。
 *
 * 平台和模型服务使用隔离替身；另用实际 Dialogue 验证多轮消息送达与历史归属。
 * 假平台只负责把平台原值推进来、把出站记下来；事件归一、threadKey、双侧幂等、
 * 分平台令牌桶与重连骨架都由 bot-core 自己完成，所以这里测的是契约本身。
 *
 * 用法：node tool/check_bot_core.mjs
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ONDRA = join(ROOT, 'plugin-profile', 'node_modules', '@ondra');
const CORE_DIR = join(ONDRA, 'cordis-plugin-ondra-bot-core');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

const {
    BotCore, apply, BOT_CORE_SERVICE_KEY, threadKeyOf, outboxKeyOf,
    backoffDelay, DROP_STATUS, BACKOFF_BASE_MS, BACKOFF_CAP_MS,
} = await import(pathToFileURL(join(CORE_DIR, 'lib/index.js')));
const { FakeBotPlatform } = await import(pathToFileURL(join(ROOT, 'test/support/fake_bot_platform.mjs')));

/** 日志夹具。 */
function makeLog() {
    const lines = [];
    const push = (level) => (...args) => lines.push(`${level}: ${args.map(String).join(' ')}`);
    return { lines, info: push('info'), warn: push('warn'), error: push('error'), debug: () => {} };
}

/** 独立临时目录：case 之间不串场。 */
function fresh(tag) {
    return mkdtempSync(join(tmpdir(), `ondra-bot-${tag}-`));
}

/** 假 dialogue：记录每次入参，产出正文帧 + 终帧（形状与真 Dialogue 一致）。 */
function makeDialogue(turn) {
    const calls = [];
    const service = {
        calls,
        async *turn(input) {
            calls.push(input);
            if (turn === undefined) {
                yield { type: 'text-delta', seq: 1, delta: `回声:${input.text}` };
                yield { type: 'done', seq: 2, stopReason: 'stop' };
                return;
            }
            yield* turn(input);
        },
    };
    return service;
}

/** 一套隔离的 core + 假平台。 */
function makeRig({ dir, log = makeLog(), dialogue, platform = 'qq', botId = 'bot-fake',
    rateLimits = {}, connectFailures = 0, baseMs = 5 } = {}) {
    const home = dir ?? fresh('rig');
    const adapter = new FakeBotPlatform({ platform, botId, log, connectFailures, baseMs });
    const core = new BotCore({
        log,
        settings: {},
        dialogue: () => dialogue,
        gateway: () => undefined,
        path: () => undefined,
        identity: () => undefined,
        ledgerFile: join(home, 'outbox.json'),
        auditFile: join(home, 'rate-audit.jsonl'),
        rateLimits,
    });
    return { home, log, adapter, core, dialogue };
}

/** 入站原值：刻意不带 threadKey（那是 core 的职责）。 */
function inbound(messageId, chatId, senderId = 'u-1', over = {}) {
    return {
        messageId,
        chatType: 'private',
        chatId,
        sender: { id: senderId, name: '甲' },
        text: '你好',
        ...over,
    };
}

const evidence = {};

// ── ① 假平台入站 → dialogue → 出站闭环 + kind 归一 + raw 原样 + threadKey ──
{
    const dialogue = makeDialogue();
    const rig = makeRig({ dialogue });
    rig.core.registerAdapter(rig.adapter);
    const started = await rig.core.start();
    check(rig.adapter.status().connected === true, '假平台 start() 后已连接', '假平台 start() 后未连接');

    const raw = {
        messageId: 'm-1', chat_type: 'group', chat_id: 'g-1',
        sender: { user_id: 'u-1', nickname: '甲' }, msg_type: 'TEXT',
        content: '你好', note: 'keep-me-as-is',
    };
    await rig.adapter.emit(raw);
    check(dialogue.calls.length === 1, '入站触发 dialogue 一轮', `dialogue 调用了 ${dialogue.calls.length} 次`);
    check(dialogue.calls[0]?.text === '你好', '归一化后的正文进入 dialogue', `入参 text=${dialogue.calls[0]?.text}`);
    check(dialogue.calls[0]?.threadKey === 'qq:bot-fake:group:g-1#u-1',
        '群聊 threadKey 含 #sender.id', `实际 ${dialogue.calls[0]?.threadKey}`);
    check(dialogue.calls[0]?.raw === raw, 'raw 是同一个对象引用（原样保留）', 'raw 被复制或改写');
    check(dialogue.calls[0]?.kind === 'text', 'TEXT 归一为 text', `实际 ${dialogue.calls[0]?.kind}`);
    check(rig.adapter.sent.length === 1, '闭环产出一次出站', `出站 ${rig.adapter.sent.length} 次`);
    check(rig.adapter.sent[0]?.text === '回声:你好', 'dialogue 正文进入出站', `出站正文 ${rig.adapter.sent[0]?.text}`);
    check(rig.adapter.sent[0]?.threadKey === 'qq:bot-fake:group:g-1#u-1', '出站沿用同一 threadKey', '出站 threadKey 不一致');

    await rig.adapter.emit(inbound('m-2', 'p-1', 'u-1'));
    check(dialogue.calls[1]?.threadKey === 'qq:bot-fake:private:p-1',
        '私聊 threadKey 不带 #sender', `实际 ${dialogue.calls[1]?.threadKey}`);
    check(!String(dialogue.calls[1]?.threadKey).includes('#'), '私聊 threadKey 无 # 片段', '私聊 threadKey 含 #');

    await rig.adapter.emit(inbound('m-3', 'p-1', 'u-1', { msg_type: 2, content: '图片' }));
    await rig.adapter.emit(inbound('m-4', 'p-1', 'u-1', { msg_type: 'VOICE' }));
    await rig.adapter.emit(inbound('m-5', 'p-1', 'u-1', { msg_type: 'not-a-kind' }));
    check(dialogue.calls[2]?.kind === 'image', 'ClawBot 数字 2 归一为 image', `实际 ${dialogue.calls[2]?.kind}`);
    check(dialogue.calls[3]?.kind === 'voice', '大写 VOICE 归一为 voice', `实际 ${dialogue.calls[3]?.kind}`);
    check(dialogue.calls[4]?.kind === 'unsupported', '未知种类归一为 unsupported', `实际 ${dialogue.calls[4]?.kind}`);
    check(dialogue.calls[2]?.raw?.content === '图片', '归一过程不改 raw 内容', 'raw 内容被改写');
    check(started.adapters[0]?.connected === true, 'core.status() 可读适配器连接态', 'core.status() 不可读');

    evidence.closedLoop = {
        threadKey: dialogue.calls[0]?.threadKey,
        kind: dialogue.calls.slice(2, 5).map((c) => c.kind),
        sent: rig.adapter.sent.map((s) => s.text),
    };
    await rig.core.stop();
}

// ── ② 同一 messageId 重推只处理一次 ───────────────────────────────────
{
    const dialogue = makeDialogue();
    const rig = makeRig({ dialogue });
    rig.core.registerAdapter(rig.adapter);
    const first = inbound('dup-1', 'p-9');
    await rig.adapter.emit(first);
    await rig.adapter.emit({ ...first, text: '重推的同 ID 消息' });
    const result = await rig.adapter.emit({ ...first });
    check(dialogue.calls.length === 1, '同一 messageId 重推只进 dialogue 一次', `dialogue 调用了 ${dialogue.calls.length} 次`);
    check(rig.adapter.sent.length === 1, '重推没有产生第二条出站', `出站 ${rig.adapter.sent.length} 次`);
    check(rig.core.status().stats.inbound === 3, '三次入站都被计数', `inbound=${rig.core.status().stats.inbound}`);
    check(rig.core.status().stats.inboundDuplicates === 2, '两次重推被标为重复', `重复=${rig.core.status().stats.inboundDuplicates}`);
    check(result[0]?.status === 'duplicate', '重推返回 duplicate', `返回 ${result[0]?.status}`);
    evidence.inboundDedupe = rig.core.status().stats;
    await rig.core.stop();
}

// ── ③ 同一 threadKey 串行、不同 threadKey 并行 ─────────────────────────
{
    function blockingDialogue() {
        let releaseGate;
        const gate = new Promise((resolve) => { releaseGate = resolve; });
        const trace = [];
        let active = 0;
        let peak = 0;
        const service = makeDialogue(async function* (input) {
            active += 1;
            peak = Math.max(peak, active);
            trace.push(`enter:${input.messageId}`);
            await gate;
            trace.push(`exit:${input.messageId}`);
            active -= 1;
            yield { type: 'message', text: 'ok' };
            yield { type: 'done', stopReason: 'stop' };
        });
        return { service, trace, gate, release: () => releaseGate(), get peak() { return peak; } };
    }

    const serial = blockingDialogue();
    const rigA = makeRig({ dialogue: serial.service });
    rigA.core.registerAdapter(rigA.adapter);
    const p1 = rigA.adapter.emit(inbound('s-1', 'same-chat'));
    const p2 = rigA.adapter.emit(inbound('s-2', 'same-chat'));
    await Promise.resolve();
    await Promise.resolve();
    check(serial.trace.filter((x) => x.startsWith('enter:')).length === 1,
        '同 threadKey 只启动一轮，第二轮在排队', `实际 trace=${serial.trace.join(',')}`);
    serial.release();
    await Promise.all([p1, p2]);
    check(serial.trace.join(',') === 'enter:s-1,exit:s-1,enter:s-2,exit:s-2',
        '同 threadKey 严格按入队顺序执行', `实际 trace=${serial.trace.join(',')}`);
    check(serial.peak === 1, '同 threadKey 并发上限为 1', `峰值 ${serial.peak}`);

    const parallel = blockingDialogue();
    const rigB = makeRig({ dialogue: parallel.service });
    rigB.core.registerAdapter(rigB.adapter);
    const q1 = rigB.adapter.emit(inbound('p-1', 'chat-A'));
    const q2 = rigB.adapter.emit(inbound('p-2', 'chat-B'));
    await Promise.resolve();
    await Promise.resolve();
    check(parallel.trace.filter((x) => x.startsWith('enter:')).length === 2,
        '不同 threadKey 两轮同时进入（并行）', `实际 trace=${parallel.trace.join(',')}`);
    check(parallel.peak === 2, '不同 threadKey 并发峰值达到 2', `峰值 ${parallel.peak}`);
    parallel.release();
    await Promise.all([q1, q2]);
    check(rigB.adapter.sent.length === 2, '两条并行线程各自完成出站', `出站 ${rigB.adapter.sent.length} 次`);

    check(serial.service.calls[0].conversationId === serial.service.calls[1].conversationId &&
        /^bot-[a-f0-9]{60}$/.test(serial.service.calls[0].conversationId),
        '同一聊天稳定使用合法的专属对话编号', '专属编号无效或不稳定');
    check(parallel.service.calls[0].conversationId !== parallel.service.calls[1].conversationId,
        '不同聊天交给不同模型会话', '两个聊天共用了模型会话');
    evidence.ordering = { serial: serial.trace, parallel: parallel.trace, parallelPeak: parallel.peak };
    await rigA.core.stop();
    await rigB.core.stop();
}

// ── ④ 出站同 clientToken 只发一次（含重启后从账本读回）─────────────────
{
    const dir = fresh('outbox');
    const threadKey = 'qq:bot-fake:private:outbox-1';
    const key = outboxKeyOf(threadKey, 'token-A');
    const rig1 = makeRig({ dir });
    rig1.core.registerAdapter(rig1.adapter);
    const first = await rig1.core.send(threadKey, { text: '只发一次', clientToken: 'token-A' });
    const second = await rig1.core.send(threadKey, { text: '只发一次', clientToken: 'token-A' });
    check(first.status === 'sent', '首次投递为 sent', `实际 ${first.status}`);
    check(second.status === 'duplicate', '同 token 再投为 duplicate', `实际 ${second.status}`);
    check(rig1.adapter.sent.length === 1, '假平台只收到一条', `收到 ${rig1.adapter.sent.length} 条`);
    check(second.key === key && /^[a-f0-9]{64}$/.test(key), '键是 sha256(threadKey + clientToken)', `键 ${key}`);

    const ledgerPath = join(dir, 'outbox.json');
    check(existsSync(ledgerPath), '投递账本已落盘', '账本文件不存在');
    const onDisk = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    check(onDisk.keys?.includes(key), '磁盘账本含该 sha256 键', '磁盘账本缺键');
    check(readdirSync(dir).filter((name) => name.includes('.tmp')).length === 0, 'tmp 文件已 rename，无残片', '发现 .tmp 残片');

    const rig2 = makeRig({ dir });
    rig2.core.registerAdapter(rig2.adapter);
    const afterRestart = await rig2.core.send(threadKey, { text: '只发一次', clientToken: 'token-A' });
    check(afterRestart.status === 'duplicate', '重启后同 token 仍为 duplicate', `实际 ${afterRestart.status}`);
    check(rig2.adapter.sent.length === 0, '重启后没有再发给假平台', `发出 ${rig2.adapter.sent.length} 条`);
    const freshToken = await rig2.core.send(threadKey, { text: '第二条', clientToken: 'token-B' });
    check(freshToken.status === 'sent' && rig2.adapter.sent.length === 1, '不同 token 照常放行', `实际 ${freshToken.status}`);

    evidence.outbox = { key, onDiskKeys: onDisk.keys?.length, afterRestart: afterRestart.status };
    await rig1.core.stop();
    await rig2.core.stop();
}

// ── ⑤ 限流按平台各自令牌桶；命中落审计而非静默丢 ───────────────────────
{
    const dir = fresh('rate');
    const log = makeLog();
    const limits = {
        qq: { capacity: 1, refillMs: 600_000 },
        feishu: { capacity: 1, refillMs: 600_000 },
    };
    const rig = makeRig({ dir, log, rateLimits: limits });
    const feishu = new FakeBotPlatform({ platform: 'feishu', botId: 'bot-f', baseMs: 5, log });
    rig.core.registerAdapter(rig.adapter);
    rig.core.registerAdapter(feishu);
    await rig.core.start();

    const longText = '这是一段专门用来核对原文长度是否落进审计的正文';
    const allowed = await rig.core.send('qq:bot-fake:private:rate-1', { text: longText, clientToken: 'r-1' });
    const dropped = await rig.core.send('qq:bot-fake:private:rate-1', { text: longText, clientToken: 'r-2' });
    check(allowed.status === 'sent', '桶内有令牌时放行', `实际 ${allowed.status}`);
    check(dropped.status === DROP_STATUS, '令牌耗尽返回 dropped:rate', `实际 ${dropped.status}`);
    check(rig.adapter.sent.length === 1, '限流命中没有真的投递', `投递 ${rig.adapter.sent.length} 次`);
    check(rig.core.status().stats.droppedRate === 1, '限流命中被计数', `计数 ${rig.core.status().stats.droppedRate}`);

    const auditPath = join(dir, 'rate-audit.jsonl');
    check(existsSync(auditPath), '限流审计文件已落盘', '审计文件不存在');
    const lines = readFileSync(auditPath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    check(lines.length === 1, '一次命中落一行审计', `审计 ${lines.length} 行`);
    check(lines[0]?.threadKey === 'qq:bot-fake:private:rate-1', '审计含 threadKey', `实际 ${lines[0]?.threadKey}`);
    check(lines[0]?.reason === 'rate' && lines[0]?.status === DROP_STATUS, '审计含原因与 dropped:rate', `实际 ${JSON.stringify(lines[0])}`);
    check(lines[0]?.textLength === longText.length, '审计含原文长度', `实际 ${lines[0]?.textLength} / ${longText.length}`);

    const feishuResult = await rig.core.send('feishu:bot-f:private:rate-1', { text: '飞书照发', clientToken: 'f-1' });
    check(feishuResult.status === 'sent' && feishu.sent.length === 1, 'QQ 桶耗尽不影响飞书（分平台）', `飞书 ${feishuResult.status}`);
    const buckets = rig.core.status().rate;
    check(buckets.qq?.tokens === 0 && buckets.feishu?.tokens === 0, '两个平台各有独立桶', JSON.stringify(buckets));
    check(log.lines.some((line) => line.includes('限流命中')), '限流同时写日志，不静默', '日志无限流记录');

    evidence.rate = { audit: lines[0], buckets };
    await rig.core.stop();
}

// ── ⑥ 断连后指数退避重连；status() 全程可读；成功清零 ───────────────────
{
    const log = makeLog();
    const adapter = new FakeBotPlatform({ platform: 'qq', botId: 'bot-r', connectFailures: 2, baseMs: 5, capMs: 60, log });
    const snapshots = [];
    const snap = () => { const state = adapter.status(); snapshots.push(state); return state; };
    const s0 = snap();
    check(s0.connected === false && s0.attempts === 0, '未启动时 status() 已可读', JSON.stringify(s0));

    await adapter.start();
    const s1 = snap();
    check(s1.connected === false && s1.attempts === 1, '首次建连失败后 attempts=1', JSON.stringify(s1));
    check(typeof s1.lastError === 'string' && s1.lastError.length > 0, '失败原因可读', String(s1.lastError));
    const s2 = await adapter.waitConnected(1000);
    snap();
    check(s2.connected === true && s2.attempts === 0, '重连成功后 attempts 清零', JSON.stringify(s2));
    check(typeof s2.since === 'number' && s2.lastError === undefined, 'connected 与 since/lastError 一致', JSON.stringify(s2));
    check(JSON.stringify(adapter.controller.delays.slice(0, 2)) === '[5,10]',
        '退避按 1×→2× 递增（注入基线 5ms）', `实际 ${JSON.stringify(adapter.controller.delays)}`);
    check(BACKOFF_BASE_MS === 1000 && BACKOFF_CAP_MS === 60_000, '默认基线 1s、上限 60s', `${BACKOFF_BASE_MS}/${BACKOFF_CAP_MS}`);
    check(backoffDelay(1) === 1000 && backoffDelay(2) === 2000 && backoffDelay(3) === 4000,
        '默认退避 1s→2s→4s', `${backoffDelay(1)}/${backoffDelay(2)}/${backoffDelay(3)}`);
    check(backoffDelay(7) === 60_000 && backoffDelay(30) === 60_000, '60s 封顶不再增长', `${backoffDelay(7)}/${backoffDelay(30)}`);

    adapter.disconnect('fake boom');
    const s3 = snap();
    check(s3.connected === false && s3.attempts === 1, '掉线后 attempts 从 1 重新累加', JSON.stringify(s3));
    check(String(s3.lastError).includes('fake boom'), '掉线原因进入 status()', String(s3.lastError));
    const s4 = await adapter.waitConnected(1000);
    snap();
    check(s4.connected === true && s4.attempts === 0, '再次重连成功又清零', JSON.stringify(s4));
    check(adapter.controller.delays[2] === 5, '清零后下一次退避回到 1×', `实际 ${JSON.stringify(adapter.controller.delays)}`);
    check(snapshots.every((s) => ['connected', 'since', 'lastError', 'attempts'].every((k) => k in s)),
        'status() 全程四字段齐全（UI 可直接渲染）', '某阶段 status 字段缺失');

    await adapter.stop();
    const stopCallsAfterFirst = adapter.status().disconnectCalls;
    await adapter.stop();
    const stopCallsAfterSecond = adapter.status().disconnectCalls;
    check(stopCallsAfterFirst === 1 && stopCallsAfterSecond === 1, 'stop() 幂等：连续两次只断连一次', `${stopCallsAfterFirst}/${stopCallsAfterSecond}`);
    check(adapter.status().connected === false, 'stop() 后 connected=false', JSON.stringify(adapter.status()));

    evidence.reconnect = { delays: adapter.controller.delays, snapshots: snapshots.map((s) => ({ connected: s.connected, attempts: s.attempts })) };
}

// ── ⑦ apply 注册、依赖取值函数、路径降级、B1 目录约束 ────────────────────
{
    const log = makeLog();
    const provided = new Map();
    const effects = [];
    const ctx = {
        get: (key) => provided.get(key),
        logger: () => log,
        provide: (key, value) => { provided.set(key, value); return () => provided.delete(key); },
        effect: (fn) => effects.push(fn),
    };
    apply(ctx, {});
    check(effects.length === 1, 'apply 只注册一项服务', `effect 数 ${effects.length}`);
    for (const fn of effects)
        fn();
    const service = provided.get(BOT_CORE_SERVICE_KEY);
    check(service instanceof BotCore, 'ctx.effect(() => ctx.provide(KEY, service)) 注册成功', '服务键下不是 BotCore');
    check(service?.status().dialogueReady === false, 'dialogue 缺席时可读为 false', '缺席状态不可读');
    const dialogue = makeDialogue();
    provided.set('ondra-dialogue', dialogue);
    check(service.status().dialogueReady === true, '取值函数让晚装载的上游自愈', '晚装载未被感知');
    check(service.ledgerFile.endsWith(join('bot-core', 'outbox.json')), '路径服务缺席时降级到 ~/.ondra 约定', service.ledgerFile);

    const indexSrc = readFileSync(join(CORE_DIR, 'lib', 'index.js'), 'utf8');
    check(indexSrc.includes("ctx.effect(() => ctx.provide(BOT_CORE_SERVICE_KEY, service)"),
        '服务注册是 ctx.effect(() => ctx.provide(...)) 单点形式', '注册形式不符');
    check(indexSrc.includes("dialogue: () => ctx.get('ondra-dialogue')"), 'dialogue 依赖是取值函数', '未用取值函数');
    check(indexSrc.includes("gateway: () => ctx.get('magpie')"), 'magpie 依赖是取值函数（仅上报可用性）', '未用取值函数');
    check(indexSrc.includes("path: () => ctx.get('ondra-path-layout')"), '路径依赖是取值函数', '未用取值函数');

    const libFiles = readdirSync(join(CORE_DIR, 'lib'));
    const allJs = libFiles.filter((name) => name.endsWith('.js'))
        .map((name) => readFileSync(join(CORE_DIR, 'lib', name), 'utf8')).join('\n');
    const definitions = [...allJs.matchAll(/_SERVICE_KEY\s*=\s*'([^']+)'/g)].map((m) => m[1]);
    check(definitions.length === 1 && definitions[0] === 'ondra-bot-core', '服务键只在 types.js 定义一处', `定义 ${JSON.stringify(definitions)}`);
    const topEntries = readdirSync(CORE_DIR);
    check(!topEntries.includes('ui') && !topEntries.includes('locale')
        && !topEntries.some((name) => name.endsWith('.dart'))
        && !libFiles.some((name) => name.endsWith('.dart')),
    'B1：插件目录内无 ui/ locale/ *.dart', `实际 ${topEntries.join('/')}`);
    check(threadKeyOf({ platform: 'qq', botId: 'b', chatType: 'group', chatId: 'g', sender: { id: 'u' } }) === 'qq:b:group:g#u',
        'threadKey 构造：群聊追加 sender.id', '群聊构造不符');
    check(threadKeyOf({ platform: 'feishu', botId: 'b', chatType: 'channel', chatId: 'c', sender: { id: 'u' } }) === 'feishu:b:channel:c',
        'threadKey 构造：channel 不追加', 'channel 构造不符');
}

// Two peers reuse platform message IDs. Exercise the real conversation
// history and inspect precisely what is sent to the model on their next turn.
{
    const { Dialogue } = await import(pathToFileURL(join(ONDRA, 'cordis-plugin-ondra-dialogue/lib/service.js')));
    const { DEFAULT_CONFIG } = await import(pathToFileURL(join(ONDRA, 'cordis-plugin-ondra-dialogue/lib/settings.js')));
    const requests = [];
    let firstMeetChecks = 0;
    const gateway = { available: true, async *stream({ messages }) {
        requests.push(messages.map(m => m.content));
        yield { type: 'text-delta', text: 'reply-' + messages.at(-1).content };
        yield { type: 'finish', reason: { kind: 'stop' } };
    } };
    const dialogue = new Dialogue({ settings: { ...DEFAULT_CONFIG, includePersona: false, includeWorldbook: false },
        now: Date.now, log: makeLog(), gateway: () => gateway, protocol: () => undefined,
        firstMeet: () => { firstMeetChecks++; return undefined; } });
    dialogue.begin({ id: 'desktop' });
    const rig = makeRig({ dialogue });
    rig.core.registerAdapter(rig.adapter);
    await rig.core.start();
    for (const [peer, n] of [['alice', 1], ['bob', 1], ['alice', 2], ['bob', 2]]) {
        await rig.adapter.emit(inbound(String(n), peer, peer, { text: peer + n }));
    }
    if (!requests.length) console.error(rig.log.lines, dialogue.lastError);
    const expected = [['alice1'], ['bob1'], ['alice1', 'reply-alice1', 'alice2'], ['bob1', 'reply-bob1', 'bob2']];
    check(JSON.stringify(requests) === JSON.stringify(expected), '真实 Dialogue 中两人的第二轮只带各自第一轮的历史', JSON.stringify(requests));
    check(rig.adapter.sent.map(row => row.text).join() === 'reply-alice1,reply-bob1,reply-alice2,reply-bob2', '四轮真实回复帧均送达对应平台', JSON.stringify(rig.adapter.sent));
    check(dialogue.defaultId === 'desktop' && !dialogue.historyOf('desktop').length && firstMeetChecks === 0,
        '机器人不会改桌面默认聊天、填入历史或推进主人的初见', JSON.stringify({ defaultId: dialogue.defaultId, firstMeetChecks }));
    await rig.core.stop();
}

// ── 汇总 ────────────────────────────────────────────────────────────────
if (fail.length > 0) {
    console.error(`FAIL bot-core 门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK bot-core 门禁通过（${ok.length} 项断言）`);
for (const line of ok)
    console.log(`  · ${line}`);
console.log('实测输出（关键证据）：');
console.log(JSON.stringify(evidence, null, 2));
process.exit(0);
