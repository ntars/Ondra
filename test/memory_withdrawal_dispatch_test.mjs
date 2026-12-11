// Run with the release Node: node test/memory_withdrawal_test.mjs <dsh> <profile>.
// All SDK traffic ends at the in-process Pi/OpenAI receiver. Only synthetic data is used.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const [dsh, profile] = process.argv.slice(2).map(value => path.resolve(value));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-withdrawal-'));
let dbPath = path.join(root, 'memory.db');
let sessionRoot = path.join(root, 'history');
const original = '兰纸工作坊约定使用紫藤票根。';
const revised = '兰纸工作坊改用青岩票根。';
const latest = '兰纸工作坊最终定为银叶票根。';
const allowed = '公开园艺展提供琥珀票根。';
const model = 'local-fixture';
const wire = [];
let failExtract = false;
let beforeFallback;
const importAt = file => import(pathToFileURL(file).href);
const sdk = name => importAt(path.join(dsh, 'node_modules/@deepseek-ai', name, 'lib/index.js'));
const plugin = name => importAt(path.join(profile, 'node_modules/@ondra/cordis-plugin-ondra-' + name, 'lib/index.js'));
const has = (body, text) => JSON.stringify(body).includes(text);

globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.hostname, 'withdrawal-fixture.invalid');
    const route = url.pathname.split('/')[1];
    const body = await request.json();
    wire.push({ route, body });
    if (route === 'extract' && failExtract) {
        return Response.json({ error: { message: 'synthetic source unavailable', type: 'invalid_request_error' } }, { status: 400 });
    }
    const extracting = route === 'extract' || route === 'fallback';
    const facts = has(body, original) ? [{
        kind: 'fact', category: 'event', subject: 'user', text: original,
        evidence: [{ source: 'USER', messageIndex: 0, quote: original }],
    }] : [];
    const reply = extracting ? JSON.stringify({ facts }) :
        route === 'summary' ? '公开摘要已保存。' : '收到这条虚构记录。';
    const chunk = (delta, finish_reason) => 'data: ' + JSON.stringify({ id: 'offline', object: 'chat.completion.chunk',
        created: 1, model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n';
    return new Response(chunk({ role: 'assistant', content: reply }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } });
};

async function start() {
    const { Context } = await sdk('cordis');
    const { HarnessSdkJsonRpcServer } = await sdk('dsh-sdk-jsonrpc-server');
    const ctx = new Context();
    const routes = ['chat', 'summary', 'extract', 'fallback'];
    for (const name of ['dsh-session-projection', 'dsh-session-persistence-jsonl', 'dsh-session', 'dsh-llm',
        'dsh-system-prompt', 'dsh-tools', 'dsh-tool-executor-native', 'dsh-agent', 'dsh-agent-loop',
        'dsh-token-meter', 'dsh-compaction-basic', 'dsh-llm-pi-ai']) {
        const entry = await sdk(name);
        const configs = {
            'dsh-session-persistence-jsonl': { root: sessionRoot, compression: 'none' },
            'dsh-system-prompt': { includeHarnessIdentity: false, includeRuntimeContext: false },
            'dsh-compaction-basic': { auto: false, headroomTokens: 400, retainTokens: 96, maxTokens: 256,
                summarizationProvider: 'summary', summarizationModel: model },
            'dsh-llm-pi-ai': { providers: Object.fromEntries(routes.map(route => [route, {
                api: 'openai-completions', baseURL: 'https://withdrawal-fixture.invalid/' + route + '/v1',
                headers: { Authorization: 'Bearer fictional' }, models: [{ id: model, name: model, contextWindow: 32768, maxTokens: 512, input: ['text'] }],
            }])) },
        };
        await ctx.plugin(entry.default ?? entry, configs[name] ?? {});
    }
    for (const name of ['store-sqlite', 'memory-core', 'memory-dedupe', 'memory-audit', 'diary', 'forget-right']) {
        await ctx.plugin(await plugin(name), name === 'store-sqlite' ? { path: dbPath } : {});
    }
    await ctx.plugin(await plugin('memory-recall'), { historyWindow: true });
    // Only the two model services are synthetic. Selection and retries use
    // the same Magpie service as the installed desktop application.
    const { MagpieService } = await importAt(path.join(profile, 'node_modules/@ondra/cordis-plugin-ondra-magpie/lib/service.js'));
    const { DEFAULT_CONFIG } = await importAt(path.join(profile, 'node_modules/@ondra/cordis-plugin-ondra-magpie/lib/settings.js'));
    const branches = Object.fromEntries(['llamacpp', 'ofm'].map((key, i) => [key, {
        available: true,
        async complete(req) {
            wire.push({ route: i ? 'fallback' : 'extract', body: req });
            if (!i && failExtract) {
                beforeFallback?.();
                beforeFallback = undefined;
                throw new Error('synthetic model unavailable');
            }
            return { text: JSON.stringify({ facts: [] }), model };
        },
    }]));
    ctx.provide('magpie', new MagpieService({
        settings: { ...DEFAULT_CONFIG, mode: 'builtin', maxAttempts: 1 },
        getBranch: key => branches[key],
        projectRequest: req => ctx.get('ondra-memory-core').projectModelRequest(req),
    }));
    await ctx.plugin(await plugin('memory-extract'), {});
    ctx.provide('ondra-path-layout', { fileIn: (_, file) => path.join(path.dirname(dbPath), file) });
    await ctx.plugin(await plugin('memory-intake'), { batchSize: 12, idleMinutes: 20 });
    const events = [];
    const server = new HarnessSdkJsonRpcServer(ctx, {
        notify(method, data) { if (method === 'session.event') events.push(data); },
        request() { throw new Error('unexpected request'); },
    });
    await server.handleRequest('initialize', { cwd: root, provider: 'chat', model });
    const db = new DatabaseSync(dbPath);
    return {
        ctx, db, server, events,
        async send(sessionId, text) {
            const at = events.length;
            const receipt = await server.handleRequest('session/prompt', { sessionId, contentBlocks: [{ type: 'text', text }] });
            await server.handleRequest('session/wait', { sessionId });
            const end = events.slice(at).findLast(row => row.sessionId === sessionId && row.event.type === 'turn/end');
            assert.equal(end?.event.data.reason.kind, 'completed', JSON.stringify(end));
            return receipt.messageId;
        },
        async close() { db.close(); await server.handleRequest('shutdown', {}); await ctx.fiber.dispose(); },
    };
}


function check(calls, route) {
    const received = calls.filter(call => call.route === route);
    assert.ok(received.length, 'No request received by ' + route);
    for (const { body } of received) {
        assert.ok(!has(body, original) && !has(body, revised) && !has(body, latest));
    }
    assert.ok(received.some(({ body }) => has(body, allowed)));
}

let host;
try {
    host = await start();
    const session = 'paper-session';
    await host.send(session, original + allowed);
    assert.ok(wire.some(({ body }) => has(body, original)));
    const core = host.ctx.get('ondra-memory-core');
    const raw = core.appendTurn({ role: 'user', turnId: 'turn-a', text: original + allowed });
    const evidence = [{ source: 'USER', messageIndex: 0, quote: original }];
    const fact = core.addFact({ rawId: raw.id, category: 'event', text: original, evidence });
    core.revise(fact.id, revised);
    core.revise(fact.id, latest);
    const forget = host.ctx.get('ondra-forget-right');
    const plan = forget.plan({ kind: 'fact', values: [fact.id], reason: '合成验收' });
    forget.execute(plan, { confirm: 'forget' });
    const receipt = host.db.prepare('select text, dispatch_fingerprints from memory_tombstone where fact_id=?').get(fact.id);
    assert.equal(receipt.text, null);
    assert.ok(JSON.parse(receipt.dispatch_fingerprints).length >= 3);
    assert.ok(!has(receipt, original));
    const before = wire.length;
    await host.send(session, '继续上一轮的公开话题。');
    check(wire.slice(before), 'chat');
    // Restoring the fact in the recycle bin changes local visibility without
    // granting a second permission to disclose the original utterance.
    assert.equal(core.restore(fact.id, Date.now(), {confirm:'restore'}), true);
    assert.equal(core.getFact(fact.id).status, 'active');
    const afterUndo = wire.length;
    await host.send(session, '再看看公开的活动。');
    check(wire.slice(afterUndo),'chat');
    const history = host.ctx.sessions.get(session).deriveMessages();
    assert.ok(history.some(row => has(row, original)));
    const intake = host.ctx.get('ondra-memory-intake');
    await intake.ingest({ turnId: 'queued-before-restart', lines: [{ role: 'user', text: original + allowed }] });
    assert.ok(fs.readFileSync(path.join(root, 'extract-queue.json'), 'utf8').includes(original));
    await host.close();
    host = undefined;
    delete globalThis.__ondraIntakeQueue;
    host = await start();
    const afterRestart = wire.length;
    failExtract = true;
    await host.ctx.get('ondra-memory-intake').ingest({
        turnId: 'next-day', lines: [{ role: 'user', text: allowed }],
    }, 86400000);
    check(wire.slice(afterRestart), 'extract');
    check(wire.slice(afterRestart), 'fallback');
    const another = '绿萝展的报名号是甲十。';
    const active = host.ctx.get('ondra-memory-core');
    const newFact = active.addFact({ text: another, category: 'event' });
    const first = wire.length;
    beforeFallback = () => active.forget(newFact.id, '合成验收', { confirm: 'forget' });
    await host.ctx.get('ondra-memory-extract').propose({
        turnId: 'during-first-call', messages: [{ role: 'user', text: another + allowed }],
    });
    const after = wire.slice(first);
    assert.ok(after.some(call => call.route === 'extract' && has(call.body, another)));
    assert.ok(after.some(call => call.route === 'fallback' && !has(call.body, another) && has(call.body, allowed)));
    // Real tools registry + native v4 executor: checks the output schema,
    // validates returned values and renders the same blocks sent to the model.
    let currentRole = 'actor-A';
    host.ctx.provide('ondra-persona-loader', {active:() => ({id:currentRole})});
    const tools = host.ctx.get('tools');
    assert.ok(tools.get('read_history'), 'read_history was not registered');
    const withdraw = '撤回的校验号紫树887，约定寄给 fixture@example.invalid。';
    const imported = '旧机撤回的青苗441，转给 archive@example.invalid。';
    const stale = '失效版本不进入模型窗口。';
    const publicFact = text => active.addFact({text,scope:'public',category:'event'});
    const staleFact = publicFact(stale);
    host.db.prepare("UPDATE memory_fact SET status='superseded', archived=0, sealed=0 WHERE id=?").run(staleFact.id);
    const withdrawn = publicFact(withdraw);
    active.forget(withdrawn.id,'fixture',{confirm:'forget'});
    publicFact('另一条仍在的笔记：'+withdraw);
    publicFact(imported+' 可以保留这部分。');
    publicFact('公开联系地址 public@example.invalid。');
    const long = '入库已截短的银枝773，约定寄给 long@example.invalid。' + '测试字'.repeat(90);
    const longFact = publicFact(long);
    active.forget(longFact.id,'fixture',{confirm:'forget'});
    publicFact('另一条长记录：'+long);
    const ownerText = '甲角色看得到这条有出处的私聊。';
    const orphanText = '来源不明的私人记忆。';
    active.addFact({text:orphanText,scope:'owner',category:'event'});
    await host.send('ondra-role-A',ownerText);
    const captured = host.db.prepare('SELECT id,meta FROM memory_raw WHERE text=? ORDER BY created_at DESC LIMIT 1').get(ownerText);
    assert.deepEqual(JSON.parse(captured.meta).historyOwner,{sessionId:'ondra-role-A',personaId:'actor-A'});
    active.addFact({text:ownerText,scope:'owner',category:'event',rawId:captured.id});
    const { fingerprints } = await importAt(path.join(profile,
        'node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/dispatch-withdrawals.js'));
    fs.writeFileSync(path.join(path.dirname(dbPath),'transfer-withdrawals.json'),
        JSON.stringify({version:1,receipts:[fingerprints([imported])]}));
    async function readWindow(scope, limit, sessionId) {
        const agent = sessionId && host.server.sessions.get(sessionId)?.handle.agent;
        const batch = await host.ctx.get('tools').execute({
            agent,
            calls:[{type:'tool-call', id:'fixture-history', name:'read_history', arguments:JSON.stringify({scope,limit})}],
            signal: new AbortController().signal,
        });
        const result = batch.results[0].result;
        assert.ok(!result.isError, JSON.stringify(result));
        assert.equal(result.content.length,1);
        assert.equal(result.content[0].type,'text');
        return result.content[0].text;
    }
    const window = await readWindow('current',100,'ondra-role-A');
    assert.ok(window.includes(ownerText) && !window.includes(orphanText), window);
    assert.ok(window.includes('另一条仍在的笔记：［已忘记］') && window.includes('可以保留这部分。'), window);
    assert.ok(window.includes('***@example.invalid') && !window.includes('public@example.invalid'), window);
    assert.ok(![stale,'紫树887','青苗441','银枝773','约定寄给'].some(term=>window.includes(term)), window);
    currentRole = 'actor-B';
    await host.send('ondra-role-B','独立会话。');
    const otherWindow = await readWindow('current',100,'ondra-role-B');
    assert.ok(otherWindow.includes('可以保留这部分。') && !otherWindow.includes(ownerText), otherWindow);
    await host.send('external-sdk-chat','第三个 SDK 会话。');
    const external = await readWindow('current',100,'external-sdk-chat');
    assert.ok(!external.includes(ownerText) && !external.includes(orphanText),external);
    await host.close();
    host = await start();
    const previousPage = await readWindow('last',1);
    assert.ok(!previousPage.includes('青苗441') && !previousPage.includes('紫树887'), previousPage);
    const known = '旧版记忆还留有出处，校验词是雾蓝星桥。';
    const current = host.ctx.get('ondra-memory-core');
    const knownSource = current.appendTurn({ role:'user', turnId:'legacy-known', text:known });
    const knownFact = current.addFact({ rawId:knownSource.id, category:'event', text:known });
    current.forget(knownFact.id, '合成旧记录', { confirm:'forget' });
    host.db.prepare('UPDATE memory_tombstone SET dispatch_fingerprints=NULL WHERE fact_id=?').run(knownFact.id);
    const beforeKnown = wire.length;
    await host.send('verified-legacy-source', known + allowed);
    assert.ok(wire.slice(beforeKnown).some(call => call.route === 'chat' && has(call.body, allowed)));
    assert.ok(!wire.slice(beforeKnown).some(call => has(call.body, known)));
    host.db.prepare("insert into memory_tombstone(id,fact_id,digest,deleted_at) values('legacy','missing-fact','old-hash',0)").run();
    assert.equal(await readWindow('current',100), '取记录失败，稍后再试');
    const beforeUncertain = wire.length;
    await assert.rejects(host.send('completely-new-chat-in-old-profile', '继续。'), /ONDRA_WITHDRAWAL_SOURCE_MISSING/);
    assert.ok(!wire.slice(beforeUncertain).some(call => call.route === 'chat'));
    await host.close();
    host = undefined;
    delete globalThis.__ondraIntakeQueue;
    const clean = fs.mkdtempSync(path.join(root, 'fresh-profile-'));
    dbPath = path.join(clean,'memory.db');
    sessionRoot = path.join(clean,'history');
    host = await start();
    const cleanCalls = wire.length;
    await host.send('fresh-history','同一用户在独立资料中的全新聊天。');
    assert.ok(wire.slice(cleanCalls).some(call=>call.route==='chat' && !has(call.body,original)));
    console.log('Verified native read_history role ownership and withdrawals, owner-visible restoration, fallback projection, restart, old-profile block and fresh-profile chat.');
} finally {
    await host?.close();
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 }); }
    catch (error) { console.error("Isolated test directory retained:", root, error.code); }
}
