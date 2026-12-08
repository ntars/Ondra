#!/usr/bin/env node
/**
 * W17 门禁：初见引导的水位要跟「用户真看到了什么」对齐。
 *
 * 现象是「普通聊天开始后引导仍停第一步；单独调用引导服务能推进；正常会话事件里
 * 记忆收集已计数，初见进度为零」——和 W18 同一个形状：服务在，没人推它。
 *
 * 但这里比 W18 多一层要求：**只在整轮提交之后推**。放错位置的表现是
 * 「模型报错 / 用户按停止 / 空流也推进水位」，而界面上看到的还是第一步，
 * 两边对不上；更糟的是重启后水停在第二拍，用户第一次看到的是第二段台词，
 * 中间那句永远丢了。
 *
 * 验收：第一轮成功提交才推一拍；历史里已有多轮就不再推；剧本走完/水位不一致
 * 只记 debug 不外抛；上游缺席安静跳过。
 */
const ONDRA = 'plugin-profile/node_modules/@ondra';
let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};
const eq = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  check(label, same, same ? undefined : `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};

const { Dialogue } = await import(`./../${ONDRA}/cordis-plugin-ondra-dialogue/lib/service.js`);

/** 造一个可记录推进的假初见服务。 */
function makeFirstMeet(overrides = {}) {
  const calls = [];
  const service = {
    calls,
    plan: () => ({ current: { id: 'hello' }, beats: [], snapshot: {}, note: '' }),
    advance: (id) => {
      calls.push(id);
      return { current: null };
    },
    ...overrides,
  };
  return service;
}

const makeDialogue = (deps) => {
  const dialogue = Object.create(Dialogue.prototype);
  dialogue.deps = {
    settings: { enable: true },
    log: { info() {}, warn() {}, debug() {}, error() {} },
    now: () => 1000,
    ...deps,
  };
  return dialogue;
};

// ── §1 第一轮推进一拍 ───────────────────────────────────────────────────
const firstMeet = makeFirstMeet();
const dialogue = makeDialogue({ firstMeet: () => firstMeet });
dialogue.settleFirstMeet({ history: [{ role: 'user', content: '你好' }, { role: 'assistant', content: '你好呀' }] });
eq('第一轮推了一拍', firstMeet.calls.length, 1);
eq('推的是当前那一拍', firstMeet.calls[0], 'hello');

// ── §2 已经聊过多轮：不再推 ─────────────────────────────────────────────
const laterMeet = makeFirstMeet();
const later = makeDialogue({ firstMeet: () => laterMeet });
later.settleFirstMeet({
  history: [
    { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' },
    { role: 'user', content: 'c' }, { role: 'assistant', content: 'd' },
  ],
});
eq('聊到第三轮不再推进（否则整段剧本会在用户没看时走完）', laterMeet.calls.length, 0);

// ── §3 剧本已走完 / 水位不一致：只记 debug，不外抛 ──────────────────────
const doneMeet = makeFirstMeet({
  advance: () => {
    throw new Error('初见已经走完，再推进没有意义');
  },
});
const doneDialogue = makeDialogue({ firstMeet: () => doneMeet });
let threw = false;
try {
  doneDialogue.settleFirstMeet({ history: [{ role: 'user', content: 'x' }] });
}
catch {
  threw = true;
}
eq('剧本走完时不外抛', threw, false);

// plan 里没有 current（已走完 / 自动初见关闭）也不推。
const noCurrent = makeFirstMeet({ plan: () => ({ current: null, beats: [], note: '自动初见已关闭' }) });
makeDialogue({ firstMeet: () => noCurrent }).settleFirstMeet({ history: [{ role: 'user', content: 'x' }] });
eq('没有当前拍就不推', noCurrent.calls.length, 0);

// ── §4 上游缺席 / 形状异常都安静 ────────────────────────────────────────
makeDialogue({ firstMeet: () => undefined }).settleFirstMeet({ history: [{ role: 'user', content: 'x' }] });
makeDialogue({}).settleFirstMeet({ history: [{ role: 'user', content: 'x' }] });
const weird = makeFirstMeet({ plan: () => ({ current: { id: 42 } }) });
makeDialogue({ firstMeet: () => weird }).settleFirstMeet({ history: [{ role: 'user', content: 'x' }] });
eq('当前拍 id 不是字符串时不推', weird.calls.length, 0);

// ── §5 接线位置：必须在整轮提交分支里 ──────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const serviceSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dialogue/lib/service.js'), 'utf8');
const indexSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dialogue/lib/index.js'), 'utf8');

check('对话插件注入了初见依赖', /firstMeet: \(\) => ctx\.get\('ondra-first-meet'\)/.test(indexSrc), '没有调用');

// 位置判定：`settleFirstMeet` 的调用必须出现在 `stop === 'stop' || stop === 'length'` 之后，
// 而且要在 `else { this.discarded += 1 }`（作废分支）之前。
const commitAt = serviceSrc.indexOf("if (stop === 'stop' || stop === 'length')");
const settleAt = serviceSrc.indexOf('this.settleFirstMeet(conversation)');
const discardAt = serviceSrc.indexOf('this.discarded += 1');
check('提交分支存在', commitAt > 0, '没找到');
check('推进调用在提交分支之内（作废分支之前）', settleAt > commitAt && settleAt < discardAt, `commit=${commitAt} settle=${settleAt} discard=${discardAt}`);
check('有第一轮判定', /userTurns > 1/.test(serviceSrc), '没有');
check('推进不外抛', /catch \(error\) \{[\s\S]{0,120}初见进度未推进/.test(serviceSrc), '没有兜底');

// ── §6 作废的轮次不推进（模拟：不进入提交分支就不该调） ─────────────────
// 直接验行为：上面 §1 里 advance 被调用一次；若把 history 设为空（不可能到达）
// 或轮次 > 1，就不再调 —— 已在 §2 覆盖。这里补一条「历史不是数组也不崩」。
const oddDialogue = makeDialogue({ firstMeet: () => makeFirstMeet() });
let oddThrew = false;
try {
  oddDialogue.settleFirstMeet({});
  oddDialogue.settleFirstMeet(undefined);
}
catch {
  oddThrew = true;
}
eq('历史形状不对时不崩', oddThrew, false);

if (fails.length > 0) {
  console.error(`FAIL W17 初见引导（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W17 初见引导门禁通过（${ok} 项断言：提交后才推、只在第一轮、走完不外抛、接线位置可判）`);
