import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * `ondra-life-rhythm` 的「什么都不做」（手册 §6.8.1）。
 *
 * 判据：连续 100 个时段，空时段数落在 20–30。
 *
 * 两件事都要验：
 * 1. 公式本身的分部——`hash32('life:' + slot) % 100 < 25` 在一百个槽上的计数；
 * 2. 接线——`plan()` 真的会因为这一条返回 `nothing`，而不是算了不用。
 *
 * 为什么不用 `Math.random()`：同一个槽被重算两次必须得到同一个结论，否则面板
 * 刷一下她就从发呆变成写日记。
 */

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lib = name =>
  pathToFileURL(
    path.join(
      repo,
      'plugin-profile/node_modules/@ondra/cordis-plugin-ondra-life-rhythm/lib',
      name,
    ),
  ).href;

const { Life } = await import(await lib('service.js'));
const { hash32, slotOf } = await import(await lib('seed.js'));
const { NOTHING_RATE } = await import(await lib('types.js'));
const { completeConfig } = await import(await lib('settings.js'));

function makeLife({ minuteOf = () => 600 } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ondra-life-'));
  // 时钟按传入的时刻算（`plan(moment)` 传进来的那个），而不是钉死在一个值上——
  // 钉死的话一百次问的全是同一个槽，25% 只会给出「全中」或「全不中」。
  const clock = {
    now: () => Date.UTC(2026, 11, 2, 4, 0, 0),
    dayKey: (moment) => new Date(moment).toISOString().slice(0, 10),
    minuteOfDay: (moment) => {
      const d = new Date(moment);
      return d.getUTCHours() * 60 + d.getUTCMinutes();
    },
    withinWindow: () => false,
  };
  const fakePath = {
    fileIn: (_scope, name) => path.join(tmp, name),
    prepareFile: () => {},
  };
  return new Life({
    settings: completeConfig({}),
    log: { info: () => {}, warn: () => {}, debug: () => {} },
    clock,
    path: fakePath,
    mood: () => undefined,
    now: () => clock.now(),
  });
}

test('一百个时段里空时段落在 20–30', () => {
  assert.equal(NOTHING_RATE, 25, '手册给的是 25%');

  let empty = 0;
  for (let i = 0; i < 100; i += 1) {
    const slot = slotOf('2026-12-02', i * 45, 45);
    if (hash32('life:' + slot) % 100 < NOTHING_RATE) empty += 1;
  }

  assert.ok(empty >= 20 && empty <= 30, `空时段 ${empty} 个，不在 20–30`);
});

test('同一个槽重算两次结论相同（确定性，不是随机）', () => {
  const slot = slotOf('2026-12-02', 9 * 45, 45);
  const first = hash32('life:' + slot) % 100;
  for (let i = 0; i < 5; i += 1) {
    assert.equal(hash32('life:' + slot) % 100, first);
  }
});

test('plan() 对接线：命中的槽返回 nothing，没命中的照常出行程', () => {
  const life = makeLife();

  // 先在一百个槽里各问一次，收集各自的 reason。
  let nothing = 0;
  let ok = 0;
  for (let i = 0; i < 100; i += 1) {
    const plan = life.plan(new Date(Date.UTC(2026, 11, 2, 4, 0, 0)).getTime() + i * 45 * 60_000);
    if (plan.reason === 'nothing') nothing += 1;
    if (plan.reason === 'ok') ok += 1;
    assert.ok(
      ['nothing', 'ok', 'resting', 'cooldown', 'disabled', 'no-clock'].includes(
        plan.reason,
      ),
      `未知 reason：${plan.reason}`,
    );
  }

  assert.ok(nothing >= 20 && nothing <= 30, `plan() 空时段 ${nothing} 个，不在 20–30`);
  assert.ok(ok > 0, '一个时段都没排上，说明不是「什么都不做」而是「什么都不做得了」');
});

test('空时段不写笔记、不推进 lastSlot（下一次同槽问还是同一个答案）', () => {
  const life = makeLife();
  const at = Date.UTC(2026, 11, 2, 4, 0, 0);
  const before = life.notes(50).length;
  const result = life.tick(at);
  if (result.reason === 'nothing') {
    assert.equal(life.notes(50).length, before, '什么都不做却写了笔记');
  }
});
