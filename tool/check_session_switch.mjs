#!/usr/bin/env node
/**
 * W05 门禁：换会话要**真的**通知记忆内核。
 *
 * 官方审查的实测：「日志写已通知记忆内核，监听器实收 0 次；直接调用内核方法可收到 1 次」。
 * 也就是说 `notifySessionSwitch()` 一次都没被调用过，而日志说通知了——
 * 日志撒谎比不打日志更坏：现象是「换会话后摘要还带着上一个会话的内容」，
 * 排查时日志却说「已通知」。
 *
 * 验收口径（手册原文）：**A→B 恰好通知一次；刷新 B 不重复通知。**
 *
 * 这道门禁不 mock 那个调用点，而是把 `persona-assemble` 的 `systemPrompt` 段
 * 取出来真跑三遍（A → B → B），数监听器收到几次。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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

try {
  const assemble = await import(`./../${ONDRA}/cordis-plugin-ondra-persona-assemble/lib/index.js`);
  const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);

  // ── §1 真的记忆内核：幂等语义 ──────────────────────────────────────────
  const log = { info() {}, warn() {}, debug() {} };
  const memory = new MemoryRepository({
    store: {
      ready: () => true,
      loadFacts: () => [],
      insertFact() {},
      updateFact() {},
      deleteFact() {},
      allFacts: () => [],
    },
    settings: { enable: true, maxFacts: 1000 },
    log,
    now: () => Date.UTC(2026, 11, 8, 0, 0, 0),
  });
  const heard = [];
  memory.onSessionSwitch((next, previous) => heard.push({ next, previous }));
  eq('空白 sessionId 被拒', memory.notifySessionSwitch('   '), false);
  eq('空白 sessionId 不触发监听器', heard.length, 0);
  eq('首次通知成功', memory.notifySessionSwitch('A'), true);
  eq('监听器收到一次', heard.length, 1);
  eq('首次的 previous 是 null', heard[0].previous, null);
  eq('同一个 id 重放仍返回 true（幂等）', memory.notifySessionSwitch('A'), true);
  eq('重放不再触发监听器', heard.length, 1);
  memory.notifySessionSwitch('B');
  eq('换到 B 又触发一次', heard.length, 2);
  eq('B 的 previous 是 A', heard[1].previous, 'A');

  // ── §2 真切换点：persona-assemble 的 systemPrompt 段 ─────────────────────
  // 日志用可观测的 spy：§3 要靠它判断「日志有没有撒谎」。
  const logs = [];
  const spyLog = {
    info: (template, ...args) => logs.push({ level: 'info', text: String(template) + args.map(String).join(' ') }),
    warn: (template, ...args) => logs.push({ level: 'warn', text: String(template) + args.map(String).join(' ') }),
    debug: () => {},
  };
  const sections = [];
  const provided = new Map();
  const fakeCtx = {
    get: (key) => {
      if (key === 'ondra-memory-core') return memory;
      if (key === 'ondra-filter-chain') return { clearAll: () => 0 };
      if (key === 'systemPrompt') return { section: (definition) => { sections.push(definition); return () => {}; } };
      return undefined;
    },
    logger: () => spyLog,
    effect: (fn) => {
      const dispose = fn();
      return typeof dispose === 'function' ? dispose : () => {};
    },
    provide: (key, value) => {
      provided.set(key, value);
      return () => {};
    },
    inject: (deps, fn) => {
      fn(fakeCtx);
      return () => {};
    },
  };
  assemble.apply(fakeCtx, {});
  eq('persona-assemble 注册了一个 systemPrompt 段', sections.length, 1);
  check('段名是 ondra:persona', sections[0].name === 'ondra:persona', sections[0].name);

  const render = (sessionId) => sections[0].text({ sessionId });

  heard.length = 0;
  memory.lastSessionId = null;

  // 冷启动第一次请求：库里恢复的缓存属于上一个进程，必须作废一次。
  render('A');
  eq('冷启动首个请求通知一次', heard.length, 1);
  eq('通知的是 A', heard[0].next, 'A');

  // 同一会话的后续轮次：不能每次都通知（否则等于没有幂等）。
  render('A');
  render('A');
  eq('同一会话连打三轮不重复通知', heard.length, 1);

  // A → B：恰好一次。
  render('B');
  eq('A→B 恰好通知一次', heard.length, 2);
  eq('通知的是 B', heard[1].next, 'B');
  eq('previous 是 A', heard[1].previous, 'A');

  // 刷新 B：不能重复通知（手册验收的第二句）。
  render('B');
  render('B');
  eq('刷新 B 不重复通知', heard.length, 2);

  // 取不到 sessionId 的调用（例如自检、其它 agent）：不能当成切换。
  render(undefined);
  render({});
  eq('拿不到 sessionId 时不冒充切换', heard.length, 2);

  // B → A 回去：还是一次。
  render('A');
  eq('回到 A 也是一次', heard.length, 3);
  eq('回到 A 的 previous 是 B', heard[2].previous, 'B');

  // ── §3 日志不许撒谎 ───────────────────────────────────────────────────
  // 「成功后才记日志」：内核拒收时不能打「已通知」。
  const rejectedCtx = {
    get: (key) => {
      if (key === 'ondra-memory-core') return { notifySessionSwitch: () => false };
      if (key === 'ondra-filter-chain') return { clearAll: () => 0 };
      if (key === 'systemPrompt') return { section: () => () => {} };
      return undefined;
    },
    logger: () => spyLog,
    effect: (fn) => {
      fn();
      return () => {};
    },
    provide: (key, value) => {
      if (key === 'ondra-prompt-prefix') rejectedPrefix = value;
      return () => {};
    },
    inject: () => () => {},
  };
  let rejectedPrefix = null;
  logs.length = 0; // 只看拒收这一段产生的日志
  assemble.apply(rejectedCtx, {});
  check('拒收场景拿到了前缀服务', rejectedPrefix !== null, String(rejectedPrefix));
  rejectedPrefix.reset('测试拒收', '');
  const afterReject = logs.splice(0, logs.length);
  check(
    '内核拒收时打的是 warn，不谎称已通知',
    afterReject.some((line) => line.level === 'warn' && line.text.includes('拒收')),
    JSON.stringify(afterReject),
  );
  check(
    '内核拒收时没有「已通知」那句',
    !afterReject.some((line) => line.level === 'info' && line.text.includes('已通知')),
    JSON.stringify(afterReject),
  );

  // 接受场景：日志才允许出现「已通知」。
  // 用第一个 ctx 的 prefix 服务（绑定真 memory 与 spyLog）走一次真实切换。
  const acceptedPrefix = provided.get('ondra-prompt-prefix');
  logs.length = 0;
  acceptedPrefix.reset('测试接受', 'Z');
  const afterAccept = logs.splice(0, logs.length);
  check(
    '内核接受后才打「已通知」',
    afterAccept.some((line) => line.level === 'info' && line.text.includes('已通知')),
    JSON.stringify(afterAccept),
  );

  // 直接从源码层钉一句：`notifySessionSwitch` 必须出现在调用位置，
  // 而不是只出现在 `typeof ... === 'function'` 判断里。
  const source = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-persona-assemble/lib/index.js'), 'utf8');
  check(
    '源码里真的调用了 notifySessionSwitch（不只是判断存在）',
    /memory\.notifySessionSwitch\(sessionId\)/.test(source),
    '没找到调用',
  );
  check('日志用调用结果决定内容', /notified/.test(source), '日志没看返回值');
} finally {
  // 无写盘。
}

if (fails.length > 0) {
  console.error(`FAIL W05 换会话通知（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W05 换会话通知门禁通过（${ok} 项断言：A→B 恰好一次、刷新 B 不重复、冷启动算切换、日志看返回值）`);
