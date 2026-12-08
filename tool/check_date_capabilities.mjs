#!/usr/bin/env node
/**
 * W23 门禁：拿不到农历/节气时，**事实里要写出来**。
 *
 * 官方审查的实测：「没有农历包时，她照样说农历日期」。根因不是模型爱编，是事实段
 * 只给了「12 月 8 日 星期二」——「今天」这个词天然暗示了全套日历，而「农历不可用」
 * 这件事只写在日志里，模型看不到日志。
 *
 * 验收：`solar-only` 下事实文本明说拿不到什么；农历分支在位时不添这句；
 * 节气缺失时也不冒充；`stats()` 能一眼看出能力边界。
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

const { Live } = await import(`./../${ONDRA}/cordis-plugin-ondra-live/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-live/lib/settings.js`);
const { describeSelection } = await import(`./../${ONDRA}/cordis-plugin-ondra-live/lib/select.js`);

const log = { info() {}, warn() {}, debug() {} };
const AT = Date.UTC(2026, 11, 8, 4, 0, 0);

const makeLive = (patch) => new Live({
  settings: completeConfig(patch),
  log,
  now: () => AT,
  // `clock` 是**延迟取值函数**，返回时钟服务（有 `dayKey()`）；`dayKeyOf()` 会问
  // 它「这一刻算哪一天」。给 `undefined` 就走本机时区那条路。
  clock: () => undefined,
});

// ── §1 只有公历：事实里必须写清 ─────────────────────────────────────────
const solarOnly = makeLive({ enable: true, provider: 'solar-only' });
const solarText = solarOnly.text(AT);
check('公历事实仍在', /12 月 8 日/.test(solarText), solarText);
check('事实里写明拿不到农历', solarText.includes('农历'), solarText);
check('事实里写明拿不到节气', solarText.includes('节气'), solarText);
check('明确要求不要说这两样', /不要说/.test(solarText), solarText);
check('事实里不出现农历日期', !/农历[正一二三四五六七八九十冬腊]/.test(solarText), solarText);
eq('stats 标明农历不可用', solarOnly.stats().lunarReady, false);
eq('stats 标明节气不可用', solarOnly.stats().jieQiReady, false);
eq('选路说明是「只有公历」', describeSelection(solarOnly.selection).startsWith('只有公历'), true);

// ── §2 农历分支在位：不添那句废话 ───────────────────────────────────────
const auto = makeLive({ enable: true, provider: 'auto' });
if (auto.lunarReady) {
  const autoText = auto.text(AT);
  check('农历可用时不写「拿不到」', !/拿不到/.test(autoText), autoText);
  check('农历日期出现在事实里', /农历/.test(autoText), autoText);
  eq('stats 标明农历可用', auto.stats().lunarReady, true);
} else {
  // 环境里没有农历包（正常构建就不带）：此时行为必须与 solar-only 一致。
  const autoText = auto.text(AT);
  check('没有农历包时按 solar-only 处理', /拿不到/.test(autoText), autoText);
  eq('stats 如实说不可用', auto.stats().lunarReady, false);
}

// ── §3 缓存不得把「不可用」冻住 ─────────────────────────────────────────
// 事实按天缓存（`factsCache`）；能力位是选路结果，重新探测后要立刻反映。
const beforeRefresh = makeLive({ enable: true, provider: 'solar-only' });
beforeRefresh.text(AT);
const beforeText = beforeRefresh.text(AT);
eq('同一天第二次读走缓存但内容一致', beforeText, beforeRefresh.text(AT));
check('缓存后的文本仍带边界说明', /拿不到/.test(beforeRefresh.text(AT)), beforeRefresh.text(AT));
beforeRefresh.refresh();
eq('重新探测后仍是只有公历', beforeRefresh.stats().lunarReady, false);

// ── §4 静态判据 ─────────────────────────────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const src = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-live/lib/service.js'), 'utf8');
check('text() 里有能力缺口分支', /missing\.push\('农历'\)/.test(src), '没有');
check('text() 里要求不要说', /不要说这两样/.test(src), '没有');
check('stats() 暴露 lunarReady', /lunarReady: this\.selection\.lunarReady/.test(src), '没有');

if (fails.length > 0) {
  console.error(`FAIL W23 农历节气（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W23 农历节气门禁通过（${ok} 项断言：只有公历时事实里写明、不编农历、stats 能力位、缓存不冻住判据）`);
