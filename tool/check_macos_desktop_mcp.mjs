// Exercise the real stdio client and same-user Unix socket without TCC UI.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { apply as applyMcp } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-desktop-mcp/lib/index.js';
import { apply as applyComputer, ADAPTER_SERVICE_KEY } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/index.js';
import { createPlatformAdapter } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/adapters.js';
import { ownWindowScript } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-computer-use/lib/own-window.js';
import { Sandbox } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-sandbox/lib/service.js';
import { DEFAULT_CONFIG } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-sandbox/lib/settings.js';

const entry = fileURLToPath(new URL('../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-desktop-mcp/lib/cli.js', import.meta.url));
const windowTitle = '空谷 MCP 测试窗口';
const compileDir = mkdtempSync(join(tmpdir(), 'ondra-window-script-'));
const compiled = join(compileDir, 'read-window.scpt');
try {
    execFileSync('/usr/bin/osacompile', ['-o', compiled, '-e', ownWindowScript]);
    unlinkSync(compiled);
} finally {
    rmdirSync(compileDir);
}
const services = new Map();
const disposers = [];
const ctx = {
    get: key => services.get(key), logger: () => console,
    provide: (key, value) => { services.set(key, value); return () => services.delete(key); },
    effect: effect => { const dispose = effect(); if (typeof dispose === 'function') disposers.push(dispose); },
};
services.set('ondra-sandbox', new Sandbox({
    settings: DEFAULT_CONFIG, path: () => undefined, clock: () => undefined, now: Date.now, log: console,
}));
services.set(ADAPTER_SERVICE_KEY, createPlatformAdapter('darwin', { runner: operation => {
    assert.equal(operation, 'title');
    return windowTitle;
} }));
applyComputer(ctx);
applyMcp(ctx);
assert.deepEqual(services.get('ondra-desktop-mcp').toolsList().tools.map(tool => tool.name),
    ['ondra_window_title']);
const client = spawn(process.execPath, [entry, '--pid', String(process.pid)], { stdio: ['pipe', 'pipe', 'inherit'] });
const exited = once(client, 'exit');
const lines = createInterface({ input: client.stdout });
const messages = lines[Symbol.asyncIterator]();
const send = message => client.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const timer = setTimeout(() => { client.kill(); }, 10000);
async function request(id, method, params = {}) {
    send({ id, method, params });
    const next = await messages.next();
    assert.equal(next.done, false, 'MCP client exited before returning a response');
    const response = JSON.parse(next.value);
    assert.equal(response.id, id);
    assert.equal(response.error, undefined);
    return response.result;
}
try {
    assert.equal((await request(1, 'initialize')).serverInfo.name, 'ondra-desktop-mcp');
    send({ method: 'notifications/initialized' });
    const { tools } = await request(2, 'tools/list');
    assert.deepEqual(tools.map(tool => tool.name), ['ondra_window_title']);
    const result = await request(3, 'tools/call', { name: tools[0].name, arguments: {} });
    assert.equal(result.structuredContent.title, windowTitle);
    assert.equal(JSON.parse(result.content[0].text).title, windowTitle);
    console.log('MCP stdio client decoded the window title returned by the selected host.');
} finally {
    client.stdin.end();
    try { await exited; } finally {
        clearTimeout(timer);
        for (const dispose of disposers.reverse()) dispose();
    }
}
