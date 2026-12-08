#!/usr/bin/env node
/**
 * W02 门禁：停止指令必须说清「停的是哪一轮」。
 *
 * 台账现象：窗口把 `/cancel-turn` 从内核普通查询入口发出，该入口只识别少数内置命令；
 * 原回答显示「已完成」，停止指令写入历史并进入下一次模型请求；等待会话空闲失败后断开。
 *
 * 根因是**停止指令没有身份**：只按会话 id 停的接口，在「那一轮已经说完」和
 * 「用户已经发了下一轮」两种情况下都会杀错人 —— 前者让已完成的回答显示成
 * 「已中止」，后者把新一轮掐断。
 *
 * 验收：`cancel({conversationId, turn})` 迟到/重复指令只回报状态、不动手；
 * 空闲时报 idle 而不是 cancelled；真停到了才报 cancelled。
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

/** 造一个带会话的 dialogue 实例（不跑真实模型）。 */
function makeDialogue() {
  const dialogue = Object.create(Dialogue.prototype);
  dialogue.conversations = new Map();
  dialogue.frames = 0;
  dialogue.aborted = 0;
  dialogue.errors = 0;
  dialogue.discarded = 0;
  dialogue.compactions = 0;
  dialogue.deps = {
    settings: { enable: true, maxTurns: 40, maxHistoryChars: 8000, minTailConfidence: 0.5, maxConversations: 20 },
    log: { info() {}, warn() {}, debug() {}, error() {} },
    now: () => 5000,
  };
  dialogue.pick = (id) => dialogue.conversations.get(id);
  return dialogue;
}

const makeController = () => {
  const controller = new AbortController();
  return controller;
};

/** 放一个「正在跑第二轮」的会话。 */
function seeded(dialogue, { busy = true, turnSeq = 2 } = {}) {
  const controller = makeController();
  dialogue.conversations.set('c1', {
    id: 'c1',
    system: '',
    hash: 0,
    parts: [],
    history: [{ role: 'user', content: '第一句' }, { role: 'assistant', content: '第一答' }],
    createdAt: 1000,
    lastActive: 4000,
    busy,
    controller: busy ? controller : undefined,
    turnSeq,
    activeTurn: busy ? turnSeq : 0,
  });
  return controller;
}

// ── §1 真停到：报 cancelled 并带轮次 ────────────────────────────────────
const d1 = makeDialogue();
const c1 = seeded(d1);
const cancelled = d1.cancel({ conversationId: 'c1', turn: 2 });
eq('停当前轮 → cancelled', cancelled.action, 'cancelled');
eq('报出停的是第几轮', cancelled.turn, 2);
eq('控制器真的被 abort', c1.signal.aborted, true);

// ── §2 迟到的指令：只回报状态，不动手 ──────────────────────────────────
const d2 = makeDialogue();
const c2 = seeded(d2);
const stale = d2.cancel({ conversationId: 'c1', turn: 1 });
eq('目标轮次不是正在跑的那轮 → stale', stale.action, 'stale');
eq('stale 报出实际在跑哪一轮', stale.current, 2);
eq('stale 不许 abort（否则掐断的是新一轮）', c2.signal.aborted, false);

// ── §3 已经说完：报 idle，不报 cancelled ───────────────────────────────
const d3 = makeDialogue();
seeded(d3, { busy: false });
const idle = d3.cancel({ conversationId: 'c1', turn: 2 });
eq('没在生成 → idle', idle.action, 'idle');
eq('idle 报出最后完成的轮次', idle.current, 2);
check('idle 与 cancelled 是两个不同的动作（界面提示不同）', idle.action !== cancelled.action, '混成一个了');

// ── §4 重复指令：第二次已经是 idle ─────────────────────────────────────
const d4 = makeDialogue();
const c4 = seeded(d4);
d4.cancel({ conversationId: 'c1', turn: 2 });
// 模拟 finally：busy 归零
d4.conversations.get('c1').busy = false;
d4.conversations.get('c1').activeTurn = 0;
const repeat = d4.cancel({ conversationId: 'c1', turn: 2 });
eq('重复指令只回报 idle', repeat.action, 'idle');
check('第一次是真停', c4.signal.aborted, true);

// ── §5 省略 turn 表示「停当前这一轮」 ──────────────────────────────────
const d5 = makeDialogue();
const c5 = seeded(d5);
const byDefault = d5.cancel({ conversationId: 'c1' });
eq('不指定轮次也能停当前轮', byDefault.action, 'cancelled');
eq('停的就是 activeTurn', byDefault.turn, 2);
eq('真的 abort 了', c5.signal.aborted, true);

// ── §6 未知会话 ─────────────────────────────────────────────────────────
const d6 = makeDialogue();
eq('未知会话如实报', d6.cancel({ conversationId: 'nope', turn: 1 }).action, 'unknown-conversation');
eq('空入参也如实报', d6.cancel(undefined).action, 'unknown-conversation');

// ── §7 老接口照样在（不破坏已有调用方） ────────────────────────────────
const d7 = makeDialogue();
const c7 = seeded(d7);
eq('abort(id) 仍返回 true', d7.abort('c1'), true);
eq('abort 真的停住了', c7.signal.aborted, true);

// ── §8 轮次号在会话上、turn 结束时清掉 activeTurn ──────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const src = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dialogue/lib/service.js'), 'utf8');
check('会话有 turnSeq / activeTurn 字段', /turnSeq: 0,\s*\n\s*activeTurn: 0,/.test(src), '没有');
check('每轮开始领号', /conversation\.turnSeq \+= 1;/.test(src), '没有');
check('每轮结束清 activeTurn（避免下轮被误判成同一轮）', /conversation\.activeTurn = 0;/.test(src), '没有');
check('cancel 是独立方法（不是塞进 abort）', /    cancel\(input\) \{/.test(src), '没有');

if (fails.length > 0) {
  console.error(`FAIL W02 停止生成（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W02 停止生成门禁通过（${ok} 项断言：迟到不动手、空闲不冒充中止、重复只回报状态）`);
