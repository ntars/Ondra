#!/usr/bin/env node
/**
 * W16 门禁：情绪总开关必须**一个**，所有表达插件读同一个。
 *
 * 官方审查的实测：「关掉情绪总开关后，某个表达插件照样注入」。根因是三处口径不一：
 * 1. `ondra-emotion` 只暴露动作（`state`/`set`/`express`…），下游拿不到「总开关关没关」；
 * 2. `ondra-emotion-core` 的 `available` 是**构造期快照**，运行期改配置不跟；
 * 3. `ondra-emotion-express` / `emotion-project` 只读自己的 `enable`；而
 *    `ondra-emotion-diffuse` 读的是 `emotion.available` —— 那个成员此前**根本不存在**，
 *    `undefined` 当假处理，于是那个插件永远不可用。
 *
 * 验收：关掉总开关后，表情、投影、扩散、阶段**一个都不出**；重开立刻恢复。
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

const log = { info() {}, warn() {}, debug() {} };
const clock = () => Date.UTC(2026, 11, 8, 8, 0, 0);

const { EmotionService } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion/lib/service.js`);
const { completeConfig: emotionConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion/lib/settings.js`);
const { EmotionRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-core/lib/service.js`);
const { completeConfig: coreConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-core/lib/settings.js`);
const { ExpressRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-express/lib/service.js`);
const { completeConfig: expressConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-express/lib/settings.js`);
const { ProjectRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-project/lib/service.js`);
const { completeConfig: projectConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-project/lib/settings.js`);
const { DiffuseRepository } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-diffuse/lib/service.js`);
const { completeConfig: diffuseConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion-diffuse/lib/settings.js`);

// ── §1 `ondra-emotion` 真的把总开关暴露出来 ──────────────────────────────
const core = new EmotionService(emotionConfig({ enable: true, expressLevel: 'subtle' }));
// createApi 是模块私有：走 apply 拿它 provide 出来的那份。
const emotionPlugin = await import(`./../${ONDRA}/cordis-plugin-ondra-emotion/lib/index.js`);
let api;
const fakeCtx = {
  get: (key) => (key === 'ondra-config-schema' ? undefined : undefined),
  logger: () => log,
  effect: (fn) => {
    fn();
    return () => {};
  },
  provide: (key, value) => {
    api = value;
    return () => {};
  },
  inject: (_deps, fn) => {
    fn(fakeCtx);
    return () => {};
  },
};
emotionPlugin.apply(fakeCtx, { enable: true, expressLevel: 'subtle', breath: true, awayAfterMs: 60000 });
check('情绪插件 provide 了服务', api !== undefined);
eq('服务暴露 enabled', api.enabled, true);
eq('服务暴露 available', api.available, true);

// 运行期关掉：`configure()` 之后必须立刻反映（getter，不是快照）。
api.configure(emotionConfig({ enable: false }));
eq('configure 关掉后 enabled 变假', api.enabled, false);
eq('configure 关掉后 available 变假', api.available, false);
eq('关掉后 express() 返回 none', api.express(), 'none');
eq('关掉后 breath() 返回 null', api.breath(), null);
api.configure(emotionConfig({ enable: true, expressLevel: 'subtle' }));
eq('重开立刻恢复', api.enabled, true);

// ── §2 `emotion-core.available` 不再是快照 ───────────────────────────────
const onCore = new EmotionRepository(coreConfig({ enable: true }), log, clock, undefined, undefined);
eq('core 打开时可用', onCore.available, true);
onCore.settings = coreConfig({ enable: false });
eq('运行期改配置后 core 立刻不可用（不是快照）', onCore.available, false);
onCore.settings = coreConfig({ enable: true });

// ── §3 表情跟随上游 ─────────────────────────────────────────────────────
const offCore = new EmotionRepository(coreConfig({ enable: false }), log, clock, undefined, undefined);
const expressOff = new ExpressRepository(emotionConfig({ enable: true }), log, clock, () => offCore, undefined);
eq('自身开着但上游关 → 表情不可用', expressOff.available, false);
eq('原因是上游被关', expressOff.reason, 'upstream-disabled');
eq('不可用时给平静基线', expressOff.stateOf(clock()).state, 'calm');

const expressOn = new ExpressRepository(emotionConfig({ enable: true }), log, clock, () => onCore, undefined);
eq('上游开着 → 表情可用', expressOn.available, true);
const expressNoUpstream = new ExpressRepository(emotionConfig({ enable: true }), log, clock, () => undefined, undefined);
eq('上游缺席不阻断（没装≠关了）', expressNoUpstream.available, true);
const expressSelfOff = new ExpressRepository(emotionConfig({ enable: false }), log, clock, () => onCore, undefined);
eq('自身关掉优先回答 disabled', expressSelfOff.reason, 'disabled');

// ── §4 投影跟随表情 ─────────────────────────────────────────────────────
const projectOff = new ProjectRepository(projectConfig({ enable: true }), log, clock, () => expressOff);
eq('表情关 → 投影也不可用', projectOff.available, false);
eq('投影原因是上游被关', projectOff.reason, 'upstream-disabled');
const projectOn = new ProjectRepository(projectConfig({ enable: true }), log, clock, () => expressOn);
eq('表情开 → 投影可用', projectOn.available, true);

// ── §5 扩散：`emotion.available` 这个成员必须真的存在 ────────────────────
const diffuseOn = new DiffuseRepository(diffuseConfig({ enable: true }), log, clock, () => onCore, undefined, undefined);
eq('扩散在情绪可用时可用（此前恒 false）', diffuseOn.available, true);
const diffuseOff = new DiffuseRepository(diffuseConfig({ enable: true }), log, clock, () => offCore, undefined, undefined);
eq('情绪关掉后扩散不可用', diffuseOff.available, false);

// ── §6 静态判据：不许再有构造期快照 ─────────────────────────────────────
const { readFileSync } = await import('node:fs');
const { join } = await import('node:path');
const read = (rel) => readFileSync(join(import.meta.dirname, '..', ONDRA, rel), 'utf8');
const codeOnly = (source) => source
  .split('\n')
  .filter((line) => {
    const trimmed = line.trim();
    return !trimmed.startsWith('*') && !trimmed.startsWith('//') && !trimmed.startsWith('/*');
  })
  .join('\n');

const emotionIndex = codeOnly(read('cordis-plugin-ondra-emotion/lib/index.js'));
check('情绪服务暴露 enabled', /get enabled\(\)/.test(emotionIndex), '没有 enabled getter');
check('情绪服务暴露 available', /get available\(\)/.test(emotionIndex), '没有 available getter');

const coreService = codeOnly(read('cordis-plugin-ondra-emotion-core/lib/service.js'));
check('core 的 available 是 getter', /get available\(\)/.test(coreService), '还是字段');
check('core 不再在构造里写 available', !/this\.available = /.test(coreService), '还有赋值');

const expressService = codeOnly(read('cordis-plugin-ondra-emotion-express/lib/service.js'));
check('表情的 available 是 getter', /get available\(\)/.test(expressService), '还是字段');
check('表情不再在构造里写 available', !/this\.available = /.test(expressService), '还有赋值');

const projectService = codeOnly(read('cordis-plugin-ondra-emotion-project/lib/service.js'));
check('投影的 available 是 getter', /get available\(\)/.test(projectService), '还是字段');
check('投影不再在构造里写 available', !/this\.available = /.test(projectService), '还有赋值');

const diffuseService = codeOnly(read('cordis-plugin-ondra-emotion-diffuse/lib/service.js'));
check('扩散读上游 available', /emotion\.available/.test(diffuseService), '没读');

if (fails.length > 0) {
  console.error(`FAIL W16 情绪开关共用（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W16 情绪开关共用门禁通过（${ok} 项断言：总开关有出口、快照全改 getter、表情/投影/扩散逐级跟随、上游缺席不误伤）`);
