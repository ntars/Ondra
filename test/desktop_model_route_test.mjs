// Run with the packaged Node: node test/desktop_model_route_test.mjs <runtime-root>
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

const model = 'fixture-model';
const prompt = 'What is the route test result?';
const answer = 'The copper notebook is ready.';
const setupMessage = /设置.*模型连接/;

// Keep the bundled child offline except for the two sockets owned by this test.
// Unix sockets and Windows named pipes do not leave the machine.
function limitChildNetwork(ports) {
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const target = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (typeof target === 'string' && !/^\d+$/.test(target) || target?.path && !target.port) {
      return connect.apply(this, args);
    }
    const port = Number(target?.port ?? target);
    const host = target?.host ?? target?.hostname ?? args[1];
    if (!ports.includes(port) || !['127.0.0.1', '::1', 'localhost'].includes(host)) {
      throw new Error('Route test only allows its local HTTP servers');
    }
    return connect.apply(this, args);
  };
}

function userOverlay(url, credential) {
  return [
    {
      id: 'llm-magpie', name: '@deepseek-ai/dsh-llm-pi-ai',
      config: { providers: { 'magpie-user-api': {
        displayName: 'Route fixture', api: 'openai-completions', baseURL: url,
        apiKeyEnv: credential, defaultContextWindow: 32768, defaultMaxTokens: 4096,
        models: [{ id: model }],
      } } },
    },
    { insert: [{
      id: 'magpie-user-api', name: '@ondra/cordis-plugin-ondra-magpie/user-api',
      inject: ['llm', 'magpie'], config: { model },
    }] },
  ];
}

async function exercise(runtime, root, upstreamPort, configured) {
  const home = path.join(root, configured ? 'custom' : 'blank');
  const dsh = path.join(home, '.ondra', 'dsh');
  const profile = path.join(dsh, 'profiles', 'ondra');
  fs.cpSync(path.join(runtime, 'profile'), profile, { recursive: true });
  const sdk = path.join(profile, 'node_modules', '@deepseek-ai');
  if (!fs.existsSync(sdk)) {
    fs.symlinkSync(path.join(runtime, 'dsh', 'node_modules', '@deepseek-ai'), sdk,
      process.platform === 'win32' ? 'junction' : 'dir');
  }
  let overlay = path.join(profile, 'desktop-model.patch.yml');
  const url = 'http://127.0.0.1:' + upstreamPort + '/v1';
  const credential = 'ONDRA_MODEL_API_' + createHash('sha256').update(url).digest('hex').toUpperCase();
  if (configured) {
    overlay = path.join(dsh, 'magpie-user-api.patch.yml');
    fs.writeFileSync(overlay, JSON.stringify(userOverlay(url, credential)));
  }
  const env = {
    HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: home,
    TMP: home, TEMP: home, ONDRA_HOME: path.join(home, '.ondra'), DSH_HOME: dsh,
    ONDRA_ACTIVE_PROFILE: profile, ONDRA_WORKSPACE_ROOT: home,
    ONDRA_RUNTIME_ROOT: path.dirname(runtime), ONDRA_DESKTOP_IN_PROCESS: '1',
    ONDRA_ROUTE_TEST_PORT: String(upstreamPort), MAGPIE_API_KEY: 'ondra-local',
    PATH: [runtime, ...(process.platform === 'win32' ? [path.join(process.env.SystemRoot, 'System32')]
      : ['/usr/bin', '/bin'])].join(path.delimiter),
    ...(configured ? { [credential]: 'test-only' } : {}),
  };
  if (process.platform === 'win32') {
    env.SystemRoot = process.env.SystemRoot;
    env.WINDIR = process.env.SystemRoot;
    env.ComSpec = path.join(process.env.SystemRoot, 'System32', 'cmd.exe');
  }
  const executable = path.join(runtime, process.platform === 'win32' ? 'node.exe' : 'node');
  const child = spawn(executable, [
    '--import', import.meta.url, path.join(runtime, 'dsh', 'lib', 'bin.js'),
    '--profile', 'ondra', '--patch', path.join(runtime, 'security.patch.yml'), '--patch', overlay,
  ], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  const closed = once(child, 'close');
  const session = 'ondra-route-check';
  let stderr = '';
  const completion = Promise.withResolvers();
  const messages = [];
  const pending = new Map();
  function fail(error) {
    completion.reject(error);
    for (const call of pending.values()) call.reject(error);
  }
  completion.promise.catch(() => {});
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stderr.on('data', bytes => { stderr = (stderr + bytes).slice(-3000); });
  child.on('close', code => fail(new Error('Kernel exited (' + code + '): ' + stderr)));
  const timer = setTimeout(() => fail(new Error('Kernel route check timed out: ' + stderr)), 60000);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    let frame;
    try { frame = JSON.parse(line); } catch { return; }
    if (pending.has(frame.id)) {
      pending.get(frame.id).resolve(frame);
      pending.delete(frame.id);
    }
    if (frame.method !== 'session.event' || frame.params?.sessionId !== session) return;
    const event = frame.params.event;
    if (event.type === 'assistant/message') messages.push(event.data.message);
    if (event.type === 'turn/end') completion.resolve(event.data.reason);
  });
  function call(id, method, params) {
    const reply = Promise.withResolvers();
    pending.set(id, reply);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return reply.promise;
  }
  try {
    const init = await call(1, 'initialize', { cwd: home, provider: 'magpie', model: 'group/ntars' });
    assert.ok(init.result, JSON.stringify(init.error));
    const warmup = await call(2, 'ondra/model/warmup', {});
    const sent = await call(3, 'session/prompt', { sessionId: session, contentBlocks: [{ type: 'text', text: prompt }] });
    assert.ok(sent.result, JSON.stringify(sent.error));
    const reason = await completion.promise;
    if (configured) {
      assert.equal(warmup.result?.ready, true, JSON.stringify(warmup.error));
      assert.equal(reason.kind, 'completed', JSON.stringify(reason));
      assert.ok(messages.some(message => message.content.some(block => block.type === 'text' && block.text.includes(answer))));
    } else {
      assert.match(warmup.error?.message ?? '', setupMessage);
      assert.equal(reason.kind, 'error');
      assert.match(reason.error.message, setupMessage);
    }
  } finally {
    clearTimeout(timer);
    lines.close();
    child.kill();
    await closed;
  }
}

async function main() {
  if (!process.argv[2]) throw new Error('Expected the packaged runtime root');
  const runtime = path.resolve(process.argv[2]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-model-route-'));
  const received = [];
  let occupiedHits = 0;
  const occupied = http.createServer((_req, res) => { occupiedHits++; res.writeHead(404).end(); });
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({ path: req.url, authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const [delta, finish_reason] of [[{ role: 'assistant', content: answer }, null], [{}, 'stop']]) {
      res.write('data: ' + JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1,
        model, choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
    }
    res.end('data: [DONE]\n\n');
  });
  try {
    // Only start a kernel after we own port 3425, so an unrelated local service cannot see test prompts.
    await once(occupied.listen(3425, '127.0.0.1'), 'listening');
    await once(upstream.listen(0, '127.0.0.1'), 'listening');
    const port = upstream.address().port;
    await exercise(runtime, root, port, false);
    assert.equal(received.length, 0);
    assert.equal(occupiedHits, 0);
    await exercise(runtime, root, port, true);
    assert.equal(received.length, 2);
    for (const request of received) {
      assert.equal(request.path, '/v1/chat/completions');
      assert.equal(request.authorization, 'Bearer test-only');
      assert.equal(request.body.model, model);
    }
    assert.ok(JSON.stringify(received[0].body.messages).includes('"."'));
    assert.ok(JSON.stringify(received[1].body.messages).includes(prompt));
    assert.equal(occupiedHits, 0);
    console.log('Verified blank and configured profiles: warmup, first reply, and zero requests to occupied port 3425.');
  } finally {
    for (const server of [upstream, occupied]) {
      if (!server.listening) continue;
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (process.env.ONDRA_ROUTE_TEST_PORT && process.argv[1] !== import.meta.filename) {
  limitChildNetwork([3425, Number(process.env.ONDRA_ROUTE_TEST_PORT)]);
} else {
  await main();
}
