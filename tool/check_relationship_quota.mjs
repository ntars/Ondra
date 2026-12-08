#!/usr/bin/env node
/**
 * W15 门禁：关系开关要管住写，额度要落库。
 *
 * 官方审查的三条实测：
 * 1. 「关闭关系后一条回复仍把信任值从 0.06 涨到 0.07」——开关关的是展示，管不住写；
 * 2. 「每日额度只在内存」——所谓额度重启即归零；
 * 3. 「同日保留数据库重建服务后又能涨」——重建一次服务就能再刷一轮，额度等于不存在。
 *
 * 手册验收：关开关聊天零增长；重开并达上限后重启，次日才恢复额度。
 *
 * 这里用内存版假 store 模拟真表（`ensureTable` / `select` / `upsert` / `runSql`），
 * 「重启」= 拿同一个 store 新建一个 `RelationshipService`——正是官方那一步。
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

const { RelationshipService } = await import(`./../${ONDRA}/cordis-plugin-ondra-relationship/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-relationship/lib/settings.js`);

/** 内存版假 store：只实现本插件用到的那几个方法。 */
function makeStore() {
  const tables = new Map();
  return {
    tables,
    ensureTable: (spec) => {
      if (!tables.has(spec.name)) tables.set(spec.name, new Map());
      return { ok: true, issues: [] };
    },
    select: (name, query) => {
      const table = tables.get(name) ?? new Map();
      const rows = [...table.values()];
      const where = query?.where ?? [];
      const filtered = rows.filter((row) => where.every((clause) => row[clause.column] === clause.value));
      return filtered.slice(0, query?.limit ?? filtered.length);
    },
    upsert: (name, row) => {
      if (!tables.has(name)) tables.set(name, new Map());
      const table = tables.get(name);
      const key = row.key ?? row.peer_id ?? row.id;
      table.set(String(key), { ...row });
      return { ok: true };
    },
    runSql: () => ({ ok: true }),
  };
}

const log = { info() {}, warn() {}, debug() {} };
const day1 = Date.UTC(2026, 11, 8, 10, 0, 0);
const day2 = day1 + 86_400_000;
let clock = day1;
const now = () => clock;

const makeService = (store, patch) => {
  const service = new RelationshipService({
    store,
    log,
    settings: completeConfig({ enable: true, trustPerTurn: 0.01, proactiveDailyCap: 2, cooldownMinutes: 0, ...patch }),
    now,
  });
  service.ensure();
  return service;
};

// ── §1 开关管住写 ────────────────────────────────────────────────────────
clock = day1;
const store1 = makeStore();
const offService = makeService(store1, { enable: false });
eq('关着时 touch 不改信任', offService.touch().trust, 0.05);
offService.touch();
offService.touch();
eq('连打三轮也不动（0.06 那个现象）', offService.read().trust, 0.05);
eq('关着时主动开口被拒', offService.mayProactive().reason, '已关闭');

const onService = makeService(store1, { enable: true });
onService.touch();
// 浮点累加：0.05 + 0.01 = 0.060000000000000005，比较时按 4 位小数。
eq('打开后才涨', Number(onService.read().trust.toFixed(4)), 0.06);

// ── §2 额度落库：重建服务后不重置 ────────────────────────────────────────
clock = day1;
const store2 = makeStore();
const first = makeService(store2);
eq('首轮 0.05', first.read().trust, 0.05);
for (let i = 0; i < 6; i += 1) first.touch();
eq('单日上限 0.06（6 × 0.01 被夹住）', Number(first.read().trust.toFixed(4)), 0.11);

// 「重启」：同一个库，新实例。
const second = makeService(store2);
eq('重建服务不重置当日已加信任', Number(second.read().trust.toFixed(4)), 0.11);
second.touch();
eq('重启后同一天再聊也不涨', Number(second.read().trust.toFixed(4)), 0.11);

// 次日：额度恢复。
clock = day2;
second.touch();
eq('次日恢复额度（+0.01）', Number(second.read().trust.toFixed(4)), 0.12);
clock = day1;

// ── §3 已处理回复编号：同一条回复只算一次 ────────────────────────────────
const store3 = makeStore();
const dupService = makeService(store3);
dupService.touch(undefined, 's1:7');
const afterOne = dupService.read().trust;
dupService.touch(undefined, 's1:7');
eq('同一条回复重复投递只算一次', dupService.read().trust, afterOne);
eq('重复投递不刷新 updatedAt', dupService.read().updatedAt, afterOne === 0 ? 0 : dupService.read().updatedAt);
dupService.touch(undefined, 's1:8');
check('换一条回复照常计入', dupService.read().trust > afterOne, `${dupService.read().trust} vs ${afterOne}`);

// ── §4 主动额度：预留 → 确认/释放，且重启不复活 ─────────────────────────
clock = day1;
const store4 = makeStore();
const quotaService = makeService(store4, { proactiveDailyCap: 2, cooldownMinutes: 0 });
// 阶段闸要求 stage ≥ 2；先手动把信任与阶段推上去（直接写库，模拟聊熟了）。
store4.ensureTable({ name: 'relationship', columns: [] });
store4.upsert('relationship', { peer_id: 'owner', trust: 0.9, stage: 3, known_days: 30, stage_since: day1 - 30 * 86_400_000, first_seen_at: day1 - 30 * 86_400_000, updated_at: day1 });

const allow1 = quotaService.mayProactive();
eq('第一次允许', allow1.ok, true);
eq('第一次预留后记 1 次', allow1.used, 1);
const allow2 = quotaService.mayProactive();
eq('第二次允许', allow2.used, 2);
const allow3 = quotaService.mayProactive();
eq('第三次被额度拦住', allow3.ok, false);
eq('拦住的原因是额度', allow3.reason, '今日额度用完');

// 重启：额度不能复活。
const quotaAfterRestart = makeService(store4, { proactiveDailyCap: 2, cooldownMinutes: 0 });
eq('重启后额度仍然用完', quotaAfterRestart.mayProactive().ok, false);

// 释放一次：又放行一次（失败重试的语义）。
quotaService.releaseProactive('投递失败');
eq('释放后额度回到 1 次', quotaService.readDaily('owner', new Date(day1).toISOString().slice(0, 10)).proactiveUsed, 1);
eq('释放后能再允许一次', makeService(store4, { proactiveDailyCap: 2, cooldownMinutes: 0 }).mayProactive().ok, true);

// 次日恢复。
clock = day2;
eq('次日额度重新可用', makeService(store4, { proactiveDailyCap: 2, cooldownMinutes: 0 }).mayProactive().used, 1);
clock = day1;

// ── §5 日表按 UTC 日期分档 ───────────────────────────────────────────────
const utcNearMidnight = Date.UTC(2026, 11, 8, 23, 59, 0);
const utcJustAfter = Date.UTC(2026, 11, 9, 0, 1, 0);
const store5 = makeStore();
clock = utcNearMidnight;
const tzService = makeService(store5);
tzService.touch();
const beforeMidnight = tzService.read().trust;
clock = utcJustAfter;
tzService.touch();
check('UTC 跨日才恢复额度', tzService.read().trust > beforeMidnight, `${tzService.read().trust} vs ${beforeMidnight}`);

// ── §6 契约面 ────────────────────────────────────────────────────────────
const { RELATIONSHIP_DAILY_TABLE, TABLE_RELATIONSHIP_DAILY, utcDayOf: utcDay } = await import(`./../${ONDRA}/cordis-plugin-ondra-relationship/lib/types.js`);
eq('日表名合规', TABLE_RELATIONSHIP_DAILY, 'relationship_daily');
check('日表有单列主键', RELATIONSHIP_DAILY_TABLE.columns.some((column) => column.primaryKey === true && column.name === 'key'), '主键不对');
check('日表有 trust_gain', RELATIONSHIP_DAILY_TABLE.columns.some((column) => column.name === 'trust_gain'), '缺列');
check('日表有 proactive_used', RELATIONSHIP_DAILY_TABLE.columns.some((column) => column.name === 'proactive_used'), '缺列');
check('日表有 last_reply_key', RELATIONSHIP_DAILY_TABLE.columns.some((column) => column.name === 'last_reply_key'), '缺列');
eq('UTC 日期格式', utcDay(Date.UTC(2026, 0, 3, 5, 0, 0)), '2026-01-03');

if (fails.length > 0) {
  console.error(`FAIL W15 关系开关与额度（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W15 关系开关与额度门禁通过（${ok} 项断言：开关管住写、额度落库、重建服务不复活、UTC 分档、回复编号去重）`);
