import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { apply as firstMeet } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-first-meet/lib/index.js';
import { apply as lexicon } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-lexicon/lib/index.js';
import { boundaryUnit, pack, relationUnit } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-persona-assemble/lib/sections.js';
import { watchDesktopTurns } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-dialogue/lib/desktop_turn.js';

function host(directory) {
    const sessions = new Map();
    const services = new Map();
    const listeners = new Map();
    const cleanups = [];
    const log = { info() {}, warn() {}, debug() {}, error() {} };
    let persona = 'first-role';
    let render;
    services.set('ondra-persona-loader', { active: () => ({ id: persona }) });
    services.set('ondra-path-layout', {
        fileIn: (_, name) => join(directory, name),
        prepareFile: path => path,
    });
    services.set('systemPrompt', { section: spec => { render = spec.text; } });
    const ctx = {
        get: key => services.get(key),
        provide: (key, value) => { services.set(key, value); },
        logger: () => log,
        inject: (_, callback) => callback(ctx),
        effect: fn => { const dispose = fn(); if (typeof dispose === 'function') cleanups.push(dispose); },
        on: (type, callback) => { listeners.set(type, callback); },
    };
    firstMeet(ctx, {});
    lexicon(ctx, {});
    watchDesktopTurns(ctx, log);
    return {
        get: ctx.get,
        switchTo: id => { persona = id; },
        close: () => cleanups.reverse().forEach(fn => fn()),
        begin(id, turn, messageId, text) {
            const agent = sessions.get(id) ?? { session: { id } };
            sessions.set(id, agent);
            listeners.get('agent/inbox/claimed')({ agent, turn, message: {
                id: messageId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }],
            } });
            return render({ agent });
        },
        finish(id, turn, reason = 'completed') {
            const session = sessions.get(id).session;
            const emit = listeners.get('session/event');
            emit(session, { type: 'assistant/message', data: { turn, message: {
                role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '回复' }],
            } } });
            emit(session, { type: 'turn/end', data: { turn, reason: { kind: reason } } });
        },
    };
}

test('desktop completion belongs to the role at admission and stays idempotent across restart', t => {
    const directory = mkdtempSync(join(tmpdir(), 'ondra-role-'));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    let runtime = host(directory);
    const first = 'A';
    const second = 'B';
    const text = '两个角色收到相同的样本文字。';
    assert.match(runtime.begin(first, 1, 'same-id', text), /不许先要名字/);
    runtime.switchTo('second-role');
    assert.match(runtime.begin(second, 1, 'same-id', text), /不许先要名字/);
    runtime.finish(second, 1, 'aborted');
    assert.equal(runtime.get('ondra-lexicon').stats().samples, 0);
    assert.equal(runtime.get('ondra-first-meet').snapshot().position, 0);
    runtime.finish(first, 1);
    assert.equal(runtime.get('ondra-first-meet').snapshot().position, 0);
    assert.equal(runtime.get('ondra-lexicon').forPersona('first-role').stats().samples, 1);
    runtime.begin(second, 2, 'retry-id', text);
    runtime.finish(second, 2);
    runtime.close();
    runtime = host(directory);
    assert.equal(runtime.get('ondra-first-meet').snapshot().position, 1);
    assert.doesNotMatch(runtime.begin(first, 1, 'same-id', text), /不许先要名字/);
    runtime.finish(first, 1);
    assert.equal(runtime.get('ondra-lexicon').stats().samples, 1);
    runtime.begin(first, 2, 'different-message', text);
    runtime.finish(first, 2);
    assert.equal(runtime.get('ondra-lexicon').stats().samples, 2);
    assert.equal(runtime.get('ondra-first-meet').snapshot().position, 2);
    for (let turn = 3; turn <= 5; turn++) {
        runtime.begin(first, turn, 'distinct-' + turn, text);
        runtime.finish(first, turn);
    }
    assert.equal(runtime.get('ondra-first-meet').snapshot().done, true);
    runtime.switchTo('second-role');
    assert.equal(runtime.get('ondra-first-meet').snapshot().position, 1);
    assert.equal(runtime.get('ondra-lexicon').stats().samples, 1);
    runtime.close();
});

test('an exhausted packing budget retains every persona boundary', () => {
    const rules = ['保留甲角色的第一条边界', '保留甲角色的第二条边界'];
    const units = [relationUnit('本轮容不下的关系说明'), ...rules.map((line, index) =>
        boundaryUnit(String(index), line, index, true))];
    const packed = pack(units, 1, false);
    assert.deepEqual(packed.kept.get('boundaries').map(unit => unit.text), rules);
    assert.deepEqual(packed.kept.get('relation'), []);
});
