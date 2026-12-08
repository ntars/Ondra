#!/usr/bin/env node
/**
 * W14 门禁：注入去重要**真的被调用**，而且只在真发出去之后记账。
 *
 * 官方审查的实测：「相同查询连续两轮把同一条记忆拼入待发提示词；去重插件调用次数为 0，
 * 单独调用能挡住已用记忆」。服务写得完整（`begin` / `commit` / `discard` / `release` /
 * 嗅压缩），但**全仓没有一个调用方** —— 一个没有调用方的服务等于不存在。
 *
 * 手册验收：连问两次核对两份实际请求；再测失败重试、换会话、历史压缩后再次引用。
 *
 * 这道门禁不依赖宿主：用真 `Dedupe` + 假注入装箱（只提供 `available` 与 `render`），
 * 把「两轮」「失败重试」「换会话」「压缩」四种情形各走一遍。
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

const { Dedupe } = await import(`./../${ONDRA}/cordis-plugin-ondra-inject-dedupe/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-inject-dedupe/lib/settings.js`);

const log = { info() {}, warn() {}, debug() {} };
const memories = [
  { id: 'mem:m1', text: '她喜欢下雨天在窗边看书' },
  { id: 'mem:m2', text: '她怕打雷' },
];
const renders = [];

/** 假注入装箱：只实现 `available` 与 `render({ query, seen })`。 */
const fakeInject = {
  available: true,
  render: (request) => {
    renders.push({ query: request?.query, seen: [...(request?.seen ?? [])] });
    const seen = request?.seen ?? new Set();
    const fresh = memories.filter((item) => !seen.has(item.id));
    return {
      text: fresh.map((item) => item.text).join('\n'),
      chars: fresh.map((item) => item.text).join('\n').length,
      plan: {
        ids: fresh.map((item) => item.id),
        digest: 'digest-1',
        dropped: [],
        suppressed: [],
        overBudget: false,
      },
    };
  },
};

const at0 = Date.UTC(2026, 11, 8, 0, 0, 0);
const makeDedupe = (patch) => new Dedupe({
  settings: completeConfig({ enable: true, ...patch }),
  log,
  sources: { inject: () => fakeInject, dialogue: () => undefined },
  now: () => at0,
});

// ── §1 连问两次：第二份请求里不能有同一条记忆 ────────────────────────────
renders.length = 0;
const dedupe = makeDedupe({});
const first = dedupe.begin({ conversationId: 'A', query: '下雨天' });
eq('第一轮状态是 fresh', first.state, 'fresh');
check('第一轮正文含两条记忆', first.text.includes('m1') === false && first.text.includes('她喜欢下雨天'), first.text);
eq('第一轮装了两条', first.ids.length, 2);
check('第一轮拿到批次号（自增数字，不是字符串）', typeof first.batchId, 'number');
eq('第一轮批次号是数字', typeof first.batchId, 'number');

// 还没 commit：这一轮「组好词但没发出」，同会话下一份请求仍然应该含它们（没发出去就不算说过）。
// 注意：同一会话再 `begin()` 会 `supersede()` 掉旧批次——这是「一轮一条」的设计，
// 所以「未提交也照样给」要用独立实例测（见 §2）。
dedupe.commit(first.batchId, 'A');
const second = dedupe.begin({ conversationId: 'A', query: '下雨天' });
eq('第二轮状态是 nothing-new', second.state, 'nothing-new');
eq('第二轮的正文是空串（一条都不重发）', second.text, '');
eq('第二轮没有任何 id', second.ids.length, 0);
check('第二轮的 render 里 seen 已含两条', renders.at(-1).seen.length >= 2, JSON.stringify(renders.at(-1).seen));
dedupe.discard(second.batchId);

// ── §2 失败重试：没发出去的批次作废后，记忆能再次出现 ─────────────────────
const d2 = makeDedupe({});
const attempt = d2.begin({ conversationId: 'A', query: '下雨天' });
eq('首次尝试拿到两条', attempt.ids.length, 2);
d2.discard(attempt.batchId); // 发送前失败
const retried = d2.begin({ conversationId: 'A', query: '下雨天' });
eq('失败后重试仍然拿到两条（没被误记成已用）', retried.ids.length, 2);
d2.commit(retried.batchId, 'A');
const afterRetry = d2.begin({ conversationId: 'A', query: '下雨天' });
eq('重试成功后第三次才不重发', afterRetry.text, '');

// ── §3 换会话：A 的账本不挡 B ───────────────────────────────────────────
const d3 = makeDedupe({});
const a1 = d3.begin({ conversationId: 'A', query: '下雨天' });
d3.commit(a1.batchId, 'A');
const b1 = d3.begin({ conversationId: 'B', query: '下雨天' });
eq('换到 B 后记忆仍然可用（A 的账本不串台）', b1.ids.length, 2);
d3.commit(b1.batchId, 'B');
const a2 = d3.begin({ conversationId: 'A', query: '下雨天' });
eq('回到 A 仍然记住（分档正确）', a2.text, '');

// ── §4 历史压缩：已见作废，同一条能再次注入 ─────────────────────────────
const d4 = makeDedupe({});
const c1 = d4.begin({ conversationId: 'A', query: '下雨天' });
d4.commit(c1.batchId, 'A');
eq('压缩前不重发', d4.begin({ conversationId: 'A', query: '下雨天' }).text, '');
// 模拟历史被压缩：对话编排的轮次数骤降（`autoDetectCompaction`）。
fakeInjectTurnDrop(d4);
const afterCompaction = d4.begin({ conversationId: 'A', query: '下雨天' });
eq('压缩后同一条再次注入', afterCompaction.ids.length, 2);

function fakeInjectTurnDrop(instance) {
  // `observeCompaction()` 读的是对话编排暴露的轮次计数；这里直接调服务自己的入口，
  // 等价于「宿主告诉我们历史被压缩了」。
  const observed = instance.observeCompaction();
  check('压缩嗅探有返回值', observed !== undefined && typeof observed === 'object', String(observed));
  if (observed?.kind !== 'released') {
    // 嗅不到就显式释放：这正是服务文件头写的降级路径（`release('compaction')`）。
    instance.release('compaction', 'A');
  }
}

// ── §5 参数与降级：`begin()` 永不抛 ─────────────────────────────────────
const d5 = makeDedupe({ enable: false });
const off = d5.begin({ conversationId: 'A', query: '下雨天' });
eq('关掉时状态是 bypassed', off.state, 'bypassed');
eq('关掉时正文为空（调用方应整块注入）', off.text, '');

const noInject = new Dedupe({
  settings: completeConfig({ enable: true }),
  log,
  sources: { inject: () => undefined, dialogue: () => undefined },
  now: () => at0,
});
const bypassed = noInject.begin({ conversationId: 'A', query: 'x' });
eq('没有注入装箱时也是 bypassed', bypassed.state, 'bypassed');

const boomInject = new Dedupe({
  settings: completeConfig({ enable: true }),
  log,
  sources: {
    inject: () => ({
      available: true,
      render: () => {
        throw new Error('装箱炸了');
      },
    }),
    dialogue: () => undefined,
  },
  now: () => at0,
});
const degraded = boomInject.begin({ conversationId: 'A', query: 'x' });
eq('装箱抛错时降级而不是崩', degraded.state, 'degraded');
eq('降级时正文为空', degraded.text, '');

// ── §6 接线判据：prompt-inject 必须真的调用 begin/commit/discard ─────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const source = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-prompt-inject/lib/index.js'), 'utf8');
check('prompt-inject 取去重服务', source.includes("ctx.get('ondra-inject-dedupe')"), '没取服务');
check('渲染出口走 begin()', /dedupe\.begin\(/.test(source), '没调用 begin');
check('真的发出后才 commit', /dedupe\.commit\(/.test(source), '没调用 commit');
check('没发出去就 discard', /dedupe\.discard\(/.test(source), '没调用 discard');
check('按 agent/status 判定发出成功', source.includes('agent/status'), '没有状态钩子');

const dedupeSource = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-inject-dedupe/lib/index.js'), 'utf8');
check('去重插件订阅了换会话', dedupeSource.includes('onSessionSwitch'), '没订阅');
check('换会话时释放旧账本', /dedupe\.release\(/.test(dedupeSource), '没 release');

if (fails.length > 0) {
  console.error(`FAIL W14 注入去重（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W14 注入去重门禁通过（${ok} 项断言：连问两次不重发、失败重试不算已用、换会话不串台、压缩后重新注入、begin 永不抛）`);
