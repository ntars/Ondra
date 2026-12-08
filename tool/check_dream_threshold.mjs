#!/usr/bin/env node
/**
 * W19 门禁：浅睡门槛要**一处**生效，叫醒失败要重试。
 *
 * 官方审查的实测：「改浅睡门槛只改了一处，另一处不跟」。原因是两边各有一份配置 ——
 * `dream-scheduler.shallowMs/deepMs` 与 `memory-dream.idleShallowMs/idleDeepMs`，
 * 而真正判门槛的是 scheduler，于是 memory-dream 那份是**死配置**：改了没反应，
 * 界面上却看得见。
 *
 * 第二条实测是「叫醒失败之后，这段空闲里再也不叫」。第一版失败就把 `fired` 置真，
 * 而失败往往是暂时的（网关刚起、库被占、插件晚装载）。
 *
 * 验收：只改 memory-dream 的门槛，scheduler 的判定跟着变；失败后到点重试，
 * 成功即停；重试次数有上限。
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

const { SchedulerService, decide } = await import(`./../${ONDRA}/cordis-plugin-ondra-dream-scheduler/lib/service.js`);
const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-dream-scheduler/lib/settings.js`);
const { DREAM_KEYS, MAX_RETRIES_PER_IDLE } = await import(`./../${ONDRA}/cordis-plugin-ondra-dream-scheduler/lib/types.js`);

const logs = [];
const log = {
  info: (t, ...rest) => logs.push(['info', t, rest]),
  warn: (t, ...rest) => logs.push(['warn', t, rest]),
  debug() {},
};

const settings = completeConfig({
  enable: true,
  tickMs: 1000,
  shallowMs: 120000,
  deepMs: 300000,
  gateAfterMs: 300000,
  surrealAfterMs: 300000,
});

let clock = Date.UTC(2026, 11, 8, 0, 0, 0);
const now = () => clock;

/** 假做梦服务：`thresholds()` 给共享门槛，`run()` 可在测试里改成败。 */
function makeDream() {
  const dream = {
    sharedShallow: settings.shallowMs,
    sharedDeep: settings.deepMs,
    mode: 'lightweight',
    reports: [],
    fail: false,
    thresholds() {
      return { shallowMs: this.sharedShallow, deepMs: this.sharedDeep };
    },
    async run(input) {
      this.reports.push(input);
      if (this.fail)
        throw new Error('网关还没就绪');
      return { ok: true, written: ['一条'], cards: [], talk: [] };
    },
  };
  return dream;
}

const makeScheduler = (dream) => new SchedulerService({
  settings,
  log,
  now,
  dream: () => dream,
  material: () => [],
  keys: DREAM_KEYS,
});

// ── §1 门槛只有一处生效 ─────────────────────────────────────────────────
clock = Date.UTC(2026, 11, 8, 0, 0, 0);
const dream1 = makeDream();
const scheduler1 = makeScheduler(dream1);
// 空闲 130 秒：按本地门槛（120 秒）该叫浅睡了。
const wait130 = 130_000;
eq('按定时器门槛 130 秒该叫', decide(wait130, { shallow: false, deep: false, gate: false, surreal: false }, settings).stage, 'shallow');

// 只改**做梦那一侧**的门槛到 10 分钟：scheduler 必须跟着不叫。
dream1.sharedShallow = 600_000;
dream1.sharedDeep = 900_000;
eq('共享门槛生效：130 秒不再够', await scheduler1.tick(clock + wait130), null);

// 再改回 2 分钟：立刻恢复。
dream1.sharedShallow = 120_000;
dream1.sharedDeep = 300_000;
const fired1 = await scheduler1.tick(clock + wait130);
eq('改回 2 分钟后 130 秒又叫了', fired1?.branch, 'light');
eq('叫的是浅睡（浅睡标记已置真）', scheduler1.fired.shallow, true);

// ── §2 上游门槛不可用时退回本地，不误伤 ─────────────────────────────────
const dreamBroken = makeDream();
dreamBroken.thresholds = () => ({ shallowMs: -1, deepMs: 0 });
const scheduler2 = makeScheduler(dreamBroken);
const fallbackResult = await scheduler2.tick(Date.UTC(2026, 11, 8, 0, 0, 0) + 130_000);
eq('上游门槛非法时退回本地门槛（130 秒仍叫）', fallbackResult?.branch, 'light');
eq('退回本地后浅睡标记置真', scheduler2.fired.shallow, true);

const dreamNoMethod = makeDream();
delete dreamNoMethod.thresholds;
const scheduler3 = makeScheduler(dreamNoMethod);
eq('上游没有 thresholds() 时也能工作', (await scheduler3.tick(Date.UTC(2026, 11, 8, 0, 0, 0) + 130_000))?.branch, 'light');

const dreamThrows = makeDream();
dreamThrows.thresholds = () => {
  throw new Error('服务已释放');
};
const scheduler4 = makeScheduler(dreamThrows);
eq('上游 thresholds() 抛错时也能工作', (await scheduler4.tick(Date.UTC(2026, 11, 8, 0, 0, 0) + 130_000))?.branch, 'light');

// ── §3 失败退避重试 ─────────────────────────────────────────────────────
clock = Date.UTC(2026, 11, 8, 0, 0, 0);
const dream5 = makeDream();
dream5.fail = true;
const scheduler5 = makeScheduler(dream5);
const t0 = clock + 130_000;
const attempt1 = await scheduler5.tick(t0);
eq('第一次叫醒失败', attempt1?.ok, false);
eq('失败后不推进到深睡（浅睡标记已回滚）', scheduler5.fired.shallow, false);
check('排了重试窗口', scheduler5.retry.at > t0, JSON.stringify(scheduler5.retry));
eq('第一次重试计数是 1', scheduler5.retry.count, 1);

// 窗口内：不再叫。
eq('退避窗口内不重复叫', await scheduler5.tick(t0 + 100), null);

// 窗口外：再叫一次，仍失败 → 计数 2。
const attempt2 = await scheduler5.tick(scheduler5.retry.at);
eq('窗口外再试一次', attempt2?.ok, false);
eq('计数累加到 2', scheduler5.retry.count, 2);

// 上游恢复：成功即清窗口。
dream5.fail = false;
const attempt3 = await scheduler5.tick(scheduler5.retry.at);
eq('上游恢复后这次成功', attempt3?.ok, true);
eq('成功后清掉重试窗口', scheduler5.retry.count, 0);
eq('成功后不再退避', scheduler5.retry.at, 0);

// 重试上限：一直失败时最多 MAX_RETRIES_PER_IDLE 次。
clock = Date.UTC(2026, 11, 8, 0, 0, 0);
const dream6 = makeDream();
dream6.fail = true;
const scheduler6 = makeScheduler(dream6);
await scheduler6.tick(clock + 130_000);
let guard = 0;
while (scheduler6.retry.count > 0 && guard < 20) {
  await scheduler6.tick(scheduler6.retry.at);
  guard += 1;
}
eq('重试次数有上限', dream6.reports.length, MAX_RETRIES_PER_IDLE + 1);
eq('放弃后不再排窗口', scheduler6.retry.count, 0);
check('放弃之后留一条 warn', logs.some((row) => row[0] === 'warn' && String(row[1]).includes('不再重试')), '没有 warn');

// 有人说话：重试窗口清空（新的一段空闲重新开始）。
scheduler6.noteActivity(clock + 500_000);
eq('活动后重试窗口清零', scheduler6.retry.count, 0);

// ── §4 契约面 ───────────────────────────────────────────────────────────
const { DreamRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-dream/lib/service.js`);
check('做梦服务暴露 thresholds()', typeof DreamRepository.prototype.thresholds === 'function', '没有这个方法');
const { completeConfig: dreamConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-dream/lib/settings.js`);
// 不构造完整实例（它要存储、图、去重等一整套依赖）；直接把 `this.settings`
// 喂给原型方法 —— 这个方法只读配置，正是「门槛真源」的全部内容。
const settingsOnly = dreamConfig({});
const shared = DreamRepository.prototype.thresholds.call({ settings: settingsOnly });
eq('thresholds() 给浅睡 2 分钟', shared.shallowMs, 120000);
eq('thresholds() 给深睡 5 分钟', shared.deepMs, 300000);

const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const schedulerSrc = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-dream-scheduler/lib/service.js'), 'utf8');
check('tick 用共享门槛判', /decide\(idleMs, this\.fired, this\.effectiveThresholds\(\)\)/.test(schedulerSrc), '没接共享门槛');
check('失败会排重试', /scheduleRetry\(wake, at\)/.test(schedulerSrc), '没排');

if (fails.length > 0) {
  console.error(`FAIL W19 浅睡门槛（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W19 浅睡门槛门禁通过（${ok} 项断言：门槛以做梦侧为准、上游坏了退回本地、失败退避重试、成功即停、次数有上限）`);
