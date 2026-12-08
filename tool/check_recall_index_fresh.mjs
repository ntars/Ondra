#!/usr/bin/env node
/**
 * 门禁：更正之后立刻能搜到（手册实测表第 2 项）。
 *
 * 实测现象：搜到「北门」后把地点改成「紫藤馆」，事实表已经是紫藤馆；
 * 按模拟时钟第 1 秒搜「紫藤馆」得 **0 条**，第 31 秒才找到（100 条与 2000 条库均复现）。
 *
 * 根因不是慢，是**失效判据少了一条**：索引只按「范围 + 条数 + 30 秒有效期」
 * 判还能不能用。更正不改变条数，于是索引被判成「还能用」，而它里面
 * 还存着更正前的倒排表。用户刚改完，转头搜不到自己改的东西。
 *
 * 修法是给缓存加一条内容指纹（语料本来就是每轮新读的，指纹不需要额外查询）。
 * 这里钉四件事：
 * 1. 条数不变、内容变了 → 索引必须重建；
 * 2. 什么都没变 → 索引必须复用（别把指纹变成每次都重建）；
 * 3. 有效期到了 → 仍然重建（原有行为不能丢）；
 * 4. 范围不同 → 不复用（原有行为不能丢）。
 */
const ONDRA = 'plugin-profile/node_modules/@ondra';
const LIB = `${ONDRA}/cordis-plugin-ondra-memory-recall/lib`;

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

const mod = await import(`./../${LIB}/service.js`);
const { completeConfig } = await import(`./../${LIB}/settings.js`);

const Recall = mod.MemoryRecallService ?? mod.RecallService ?? Object.values(mod).find(
  (value) => typeof value === 'function' && /Recall/.test(value.name) && value.prototype?.ensureIndex,
);
check('找到索引服务类', typeof Recall === 'function', Object.keys(mod).join(','));

const settings = completeConfig({ enable: true });
const log = { info() {}, warn() {}, debug() {}, error() {} };
const HOUR = 60 * 60 * 1000;

let clock = Date.UTC(2026, 0, 5, 4, 0, 0);

/** 假记忆内核：一张可改的表 + 分页 `listFacts`。 */
function makeCore() {
  const rows = [
    { id: 'm-1', text: '读书会在北门集合', state: 'active', category: 'event', kind: 'fact', subject: 'user', timesSaid: 1, revisions: 0, createdAt: 0, stabilityHours: 8000, importance: 0.6, lastAt: 0 },
    { id: 'm-2', text: '她喜欢喝不加糖的豆浆', state: 'active', category: 'preference', kind: 'fact', subject: 'user', timesSaid: 1, revisions: 0, createdAt: 0, stabilityHours: 8000, importance: 0.6, lastAt: 0 },
  ];
  return {
    available: true,
    rows,
    listFacts(query) {
      const offset = typeof query?.offset === 'number' ? query.offset : 0;
      const limit = typeof query?.limit === 'number' ? query.limit : rows.length;
      const filtered = query?.state === undefined ? rows : rows.filter((r) => r.state === query.state);
      return filtered.slice(offset, offset + limit);
    },
    tombstoned() {
      return false;
    },
    relatedness() {
      return new Map();
    },
    neighbors() {
      return [];
    },
  };
}

function makeRecall() {
  const core = makeCore();
  const service = new Recall(core, undefined, undefined, undefined, settings, log, () => clock, () => undefined);
  return { core, service };
}

/** 请求契约：`text` 是查询原文，`scope` 是**窗口字符串**（不是对象）。 */
const baseRequest = (text, scope = 'private') => ({ text, scope, limit: 5 });

// ── §1 更正之后立刻能搜到（本项的核心）─────────────────────────────────
{
  const { core, service } = makeRecall();
  const before = service.search(baseRequest('北门'));
  check('更正前能搜到「北门」', before.hits.length > 0, JSON.stringify(before.hits.map((h) => h.id)));

  // 用户在同一个「现在」把地点改成紫藤馆：条数不变，正文变。
  core.rows[0].text = '读书会在紫藤馆集合';
  core.rows[0].revisions = 1;

  const after = service.search(baseRequest('紫藤馆'));
  check('更正后第 1 秒就能搜到「紫藤馆」', after.hits.length > 0, `hits=${after.hits.length}，indexState=${JSON.stringify(service.indexState?.() ?? {})}`);
  check('命中的是更正过的那条', after.hits.some((h) => h.id === 'm-1'), JSON.stringify(after.hits.map((h) => h.id)));

  const stale = service.search(baseRequest('北门'));
  check('旧地点不再命中（索引确实重建了，不是两份都留着）',
    !stale.hits.some((h) => h.id === 'm-1'),
    JSON.stringify(stale.hits.map((h) => h.id)));
}

// ── §2 什么都没变：索引必须复用 ────────────────────────────────────────
{
  const { service } = makeRecall();
  const first = service.search(baseRequest('豆浆'));
  const builtAtFirst = service.cache?.builtAt;
  clock += 1000;
  const second = service.search(baseRequest('豆浆'));
  check('两次查询都命中同一批', JSON.stringify(first.hits.map((h) => h.id)) === JSON.stringify(second.hits.map((h) => h.id)));
  check('内容没变时复用索引（没有每次重建）', service.cache?.builtAt === builtAtFirst,
    `builtAt ${builtAtFirst} → ${service.cache?.builtAt}`);
}

// ── §3 有效期到了仍然重建（原有行为不能丢）─────────────────────────────
{
  const { service } = makeRecall();
  service.search(baseRequest('豆浆'));
  const before = service.cache?.builtAt;
  clock += (settings.indexTtlMs ?? 30000) + 1000;
  service.search(baseRequest('豆浆'));
  const after = service.cache?.builtAt;
  check('过期后重建（原有 TTL 行为保留）', before !== after || settings.indexTtlMs === 0, `builtAt ${before} → ${after}`);
}

// ── §4 范围不同不复用（原有行为不能丢）─────────────────────────────────
{
  const { service } = makeRecall();
  service.search(baseRequest('豆浆', 'private'));
  const before = service.cache?.key;
  service.search(baseRequest('豆浆', 'group:group-9'));
  const after = service.cache?.key;
  check('换一个范围不复用旧索引（缓存键必须带 scope）', before !== after && after === 'group:group-9',
    `${before} → ${after}`);
}

// ── §5 指纹覆盖「同长度换字」（只按长度算会漏）─────────────────────────
{
  const { core, service } = makeRecall();
  service.search(baseRequest('北门'));
  core.rows[0].text = '读书会在南门集合'; // 与「北门」同长度
  const hit = service.search(baseRequest('南门'));
  check('同长度换字也能立刻搜到', hit.hits.some((h) => h.id === 'm-1'), `hits=${hit.hits.map((h) => h.id).join(',')}`);
}

if (fails.length > 0) {
  console.error(`FAIL 更正后索引失效（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK 更正后立刻能搜到门禁通过（${ok} 项断言：内容变重建、没变复用、过期重建、换范围不复用）`);
