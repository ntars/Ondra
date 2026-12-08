#!/usr/bin/env node
/**
 * 门禁：作者不留「一律她」，归属证明不许用「未知数为零」（手册实测表第 4 项）。
 *
 * 原稿 08 册 §2.2 的毛病是：给作者不明的条目一律填「她」，然后用
 * 「未知作者数为零」证明归属干净——即使全填错也能通过。
 *
 * 代码里的等价缺陷是 `asBy(undefined) → 'model'`：它把「没写作者」
 * 悄悄变成「模型说的」，而写入后谁也分不清两者。
 *
 * 修法不是改默认值（那会让注入面突然空掉），而是**把兜底这件事如实记下来**：
 * 每条事实多一列 `by_source`，`declared` 是调用方真给了依据，`defaulted` 是兜底；
 * `stats().attribution` 把两者分开报，「未知=0」不再是证明。
 *
 * 用法：node tool/check_attribution_honesty.mjs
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

const { MemoryStore } = await import(`./../${ONDRA}/cordis-plugin-ondra-store-memory/lib/port.js`);
const { MemoryRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);
const { readFileSync } = await import('node:fs');

const NOW = Date.UTC(2026, 0, 5, 4, 0, 0);
const log = { info() {}, warn() {}, debug() {}, error() {} };
const store = new MemoryStore(5000);
store.exec = () => undefined; // 本门禁测归属口径，不测建表方言。
const core = new MemoryRepository(store, completeConfig({}), log, () => NOW);
core.ensure();

function addFact(id, text, options = {}) {
  core.addFact({ id, text, category: 'event', kind: 'fact', subject: 'user', at: NOW, ...options });
}

// ── §1 兜底必须被认出来 ────────────────────────────────────────────────
{
  const before = core.stats().attribution;
  check('stats 里有归属口径（不再只报「未知=0」）', before !== undefined, JSON.stringify(core.stats()));

  addFact('f-default', '这条没有给作者');
  addFact('f-declared', '这条明确是用户说的', { by: 'user' });

  const after = core.stats().attribution;
  check('兜底的被记成 defaulted', after.defaulted >= 1, JSON.stringify(after));
  check('有依据的被记成 declared', after.declared >= 1, JSON.stringify(after));
  check('两者加起来才是总数', after.defaulted + after.declared === 2, JSON.stringify(after));
}

// ── §2 `by` 的显示值不变，注入面不塌 ──────────────────────────────────
{
  const row = store.get('memory_fact', { id: 'f-default' });
  check('兜底那条仍写 by=model（不破坏既有注入面）', row?.['by'] === 'model', String(row?.['by']));
  check('但来源标记是 defaulted，不是冒充已核实', row?.['by_source'] === 'defaulted', String(row?.['by_source']));
  const declared = store.get('memory_fact', { id: 'f-declared' });
  check('显式署名那条是 declared', declared?.['by_source'] === 'declared', String(declared?.['by_source']));
}

// ── §3 源码层面不能再把「未知为零」写成通过条件 ──────────────────────
{
  const src = readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`, 'utf8');
  check('asBy 的注释承认兜底不是「已经确认」', /不静默当作 model 就算完/.test(src));
  check('stats 明示「未知=0 不是证明」', /未知=0.*不再是证明|未知作者数为零/.test(src));
  check('列默认值是 defaulted（存量行不冒充已核实）', /default: "'defaulted'"/.test(src));
}

if (fails.length > 0) {
  console.error(`FAIL 归属诚实（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 归属诚实门禁通过（${ok} 项断言：兜底与已核实分开记账、显示值不变不破坏注入面、存量行不冒充）`);
