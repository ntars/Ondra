import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {apply as openStore} from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-store-json/lib/index.js';
import {apply as openCore} from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/index.js';

test('a JSONL-only profile can reopen and forget a saved fact', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-jsonl-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  function open() {
    const services = new Map([['ondra-path-layout', {display: root, fileIn: (...parts) => path.join(root, ...parts), ensure: (...parts) => path.join(root, ...parts)}]]);
    const ctx = {
      get: key => services.get(key),
      provide(key, value) { services.set(key, value); return () => services.delete(key); },
      effect: fn => fn(),
      logger: () => ({info() {}, warn() {}, error() {}}),
    };
    openStore(ctx, {enabled: true});
    openCore(ctx, {});
    return {core: services.get('ondra-memory-core'), close: () => services.get('ondra-store-json').close()};
  }
  const first = open();
  const fact = first.core.addFact({text: 'A durable example', category: 'fact'});
  first.close();
  const second = open();
  assert.equal(second.core.getFact(fact.id).text, 'A durable example');
  second.core.forget(fact.id, 'removed', {confirm: 'forget'});
  second.close();
  const third = open();
  assert.equal(third.core.getFact(fact.id).status, 'deleted');
  third.close();
});
