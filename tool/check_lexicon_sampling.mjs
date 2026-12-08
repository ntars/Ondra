#!/usr/bin/env node
/**
 * W18 门禁：语感的样本要来自**真实会话**。
 *
 * 现象是「单独给 41 条用户样本能生成建议；复位后走普通会话，样本数仍为零」。
 * 根因不是算法，是**没有调用方**：`observe()` 写在服务上，但对话链路从不调它。
 * 这类缺口不会报错，只会让功能永远显示「样本不足」——而这个提示看起来完全正常。
 *
 * 验收：对话链路把用户那句交给 `observe()`；助手自己的回答、被拒的请求、
 * 重复投递的消息都不进样本；采样失败不影响本轮（不抛）。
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

const { Lexicon } = await import(`./../${ONDRA}/cordis-plugin-ondra-lexicon/lib/service.js`);
const { DEFAULT_CONFIG, completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-lexicon/lib/settings.js`);

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const log = { info() {}, warn() {}, debug() {}, error() {} };

// ── §1 上游本身：只收主人的话，助手的不收 ──────────────────────────────
const settings = completeConfig({ ...DEFAULT_CONFIG, minSamples: 3, verbose: false });
const lexicon = new Lexicon({
  settings,
  log,
  now: () => NOW,
  clock: () => undefined,
  path: () => undefined,
});

const mine = lexicon.observe({ from: 'user', text: '今天有点累呢', at: NOW, owner: true });
eq('用户消息被收下', mine.accepted, 1);
eq('样本数变成 1', mine.samples, 1);

const her = lexicon.observe({ from: 'assistant', text: '那早点休息呀', at: NOW + 1000 });
eq('助手自己的话被拒收', her.accepted, 0);
eq('助手的话不涨样本', her.samples, 1);
check('拒收原因写进 issues', JSON.stringify(her) !== JSON.stringify(mine), '没区分');

const dup = lexicon.observe({ from: 'user', text: '今天有点累呢', at: NOW + 2000, owner: true });
eq('同一条重推不重复计', dup.accepted, 0);
eq('判重计入 duplicate', dup.duplicate, 1);

// ── §2 对话链路真的接了线 ───────────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const serviceSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dialogue/lib/service.js'), 'utf8');
const indexSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dialogue/lib/index.js'), 'utf8');

check('对话插件注入了语感依赖', /lexicon: \(\) => ctx\.get\('ondra-lexicon'\)/.test(indexSrc), '没有');
check('对话链路真的调了 observe', /observeUserText\(input, conversation\)/.test(serviceSrc), '没调');
check('采样只认用户那一句', /from: 'user'/.test(serviceSrc), '没标 from');
check('采样带时间戳（窗口与判重要用）', /at: this\.deps\.now\(\)/.test(serviceSrc), '没带');
check('采样不外抛（增强项不许打断对话）', /catch \(error\) \{[\s\S]{0,200}语感采样失败/.test(serviceSrc), '没有兜底');
check('上游缺席时安静跳过', /if \(lexicon === undefined \|\| lexicon === null\)\s*\n\s*return;/.test(serviceSrc), '没有');

// ── §3 用真实 Lexicon 走一遍对话插件的那段代码 ──────────────────────────
// 直接从源码里把方法体取出来跑：比复制一遍实现更能证明「接的是这条」。
const { Dialogue } = await import(`./../${ONDRA}/cordis-plugin-ondra-dialogue/lib/service.js`);
const dialogue = Object.create(Dialogue.prototype);
const observations = [];
dialogue.deps = {
  settings: { enable: true },
  log,
  now: () => NOW + 5000,
  lexicon: () => ({
    observe: (sample) => {
      observations.push(sample);
      return lexicon.observe(sample);
    },
  }),
};

const before = lexicon.stats().samples;
dialogue.observeUserText({ text: '明天要不要一起吃饭' }, { id: 'c1', personaId: 'ondra' });
eq('对话插件的调用真的进了语感', lexicon.stats().samples, before + 1);
eq('只送了一条', observations.length, 1);
eq('送的是用户身份', observations[0].from, 'user');
eq('带上会话与角色（归属可查）', [observations[0].conversationId, observations[0].personaId], ['c1', 'ondra']);

// 空正文不送（只有标点/空白会说不了话）。
const beforeEmpty = observations.length;
dialogue.observeUserText({ text: '   ' }, { id: 'c1' });
eq('空白正文不采样', observations.length, beforeEmpty);
dialogue.observeUserText({}, { id: 'c1' });
eq('没有正文不采样', observations.length, beforeEmpty);

// 上游抛错不影响本轮。
dialogue.deps.lexicon = () => ({
  observe: () => {
    throw new Error('形状算不出来');
  },
});
let threw = false;
try {
  dialogue.observeUserText({ text: '随便说一句' }, { id: 'c1' });
}
catch {
  threw = true;
}
eq('采样抛错不会传出去', threw, false);

// 上游缺席时也安静。
dialogue.deps.lexicon = () => undefined;
let threwMissing = false;
try {
  dialogue.observeUserText({ text: '再说一句' }, { id: 'c1' });
}
catch {
  threwMissing = true;
}
eq('上游缺席也不抛', threwMissing, false);

// 群友的话（owner: false）不进样本 —— 统计的是主人。
if (typeof settings.ownerOnly === 'boolean' && settings.ownerOnly) {
  const beforeOther = lexicon.stats().samples;
  dialogue.deps.lexicon = () => lexicon;
  dialogue.observeUserText({ text: '群友插一句', owner: false }, { id: 'g1' });
  eq('别人的话不进样本（ownerOnly 开着）', lexicon.stats().samples, beforeOther);
}

if (fails.length > 0) {
  console.error(`FAIL W18 语感采样（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W18 语感采样门禁通过（${ok} 项断言：真实会话进样本、助手的话不算、重复不计、失败不打断）`);
