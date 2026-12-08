#!/usr/bin/env node
/**
 * W03 + W13 门禁：**模型侧工具的注册契约**。
 *
 * 两条官方审查现象是同一个坑的两副面孔：
 *
 * - W13 记忆解释工具：直接调用 `explain()` 能查到事实，但**注册工具被内核拒绝**；
 *   而且工具把查询词传成 `query`，服务要的是 `text`。
 * - W03 人设附件工具：单独调用能列出 11 份资料、能读出正文，桌面模型两次都停在
 *   工具返回，报 `blocks is not iterable`。
 *
 * 根因都在 `output`：
 *
 * 1. 宿主 `dsh-tools` 的 register 校验是**必填**——
 *    `typeof output.render !== 'function'` 直接抛 `TypeError`，
 *    工具根本注册不上（见 `dsh-tools/lib/index.js` 的 `must declare output`）。
 * 2. `render()` 的返回值会被下游当**内容块**用。返回普通对象 → `blocks is not iterable`。
 *    所以 render 一律返回**字符串**。
 *
 * 这道门禁把两条都钉住：所有首方工具的 `output` 形状 + render 返回类型 + 参数名映射。
 * 全程假服务、假 tools 端口，不联网、不碰真实数据。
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
  // ── §1 organ-host：器官工具的 output 兜底 ────────────────────────────────
  const { normalizeToolOutput } = await import(`./../${ONDRA}/cordis-plugin-ondra-organ-host/lib/service.js`);

  const noOutput = normalizeToolOutput(undefined);
  eq('器官没声明 output 时补出 schema', noOutput.schema, { type: 'object' });
  eq('器官没声明 output 时补出 render', typeof noOutput.render, 'function');
  eq('兜底 render 返回字符串', typeof noOutput.render({}, { a: 1 }), 'string');

  const onlySchema = normalizeToolOutput({ schema: { type: 'object', properties: { x: { type: 'string' } } } });
  eq('只有 schema 时保留原 schema', onlySchema.schema.properties.x.type, 'string');
  eq('只有 schema 时也补 render', typeof onlySchema.render, 'function');
  check('只有 schema 时 render 仍是字符串', typeof onlySchema.render({}, { x: 1 }) === 'string');

  const full = normalizeToolOutput({ schema: { type: 'object' }, render: () => 'given' });
  eq('器官自己给的 render 不被覆盖', full.render({}, {}), 'given');

  const badRender = normalizeToolOutput({ schema: { type: 'object' }, render: 'not-a-function' });
  eq('render 不是函数时换成兜底', typeof badRender.render, 'function');
  check('坏 render 也不会抛', (() => {
    try {
      badRender.render({}, {});
      return true;
    } catch {
      return false;
    }
  })());

  const long = normalizeToolOutput(undefined).render({}, 'x'.repeat(5000));
  check('兜底 render 会截断超长输出', long.length < 5000 && long.includes('已截断'), `长度 ${long.length}`);

  // ── §2 explain 工具：注册得上、参数名对、render 是字符串 ─────────────────
  const explainMod = await import(`./../${ONDRA}/cordis-plugin-ondra-memory-recall/lib/explain_tool.js`);
  const calls = [];
  const registered = [];
  const fakeCtx = {
    get: () => undefined,
    inject: (_deps, fn) => {
      fn({ tools: { register: (definition) => {
        registered.push(definition);
        return () => {};
      } } });
    },
    effect: (fn) => fn(),
  };
  const fakeService = {
    explain: (id, request) => {
      calls.push({ id, request });
      return { id, found: true, rank: 2, reason: '在候选里，且未被任何过滤条件排除', text: '她喜欢下雨天' };
    },
  };
  const log = { info() {}, warn() {}, debug() {} };
  const didRegister = explainMod.registerRecallExplainTool(fakeCtx, fakeService, log);
  eq('explain 工具注册成功', didRegister, true);
  eq('只注册了一个工具', registered.length, 1);
  const explainTool = registered[0];
  eq('工具名与常量一致', explainTool.name, explainMod.RECALL_EXPLAIN_TOOL);
  check('带 output.schema', typeof explainTool.output?.schema === 'object');
  eq('带 output.render 且是函数（宿主必填）', typeof explainTool.output?.render, 'function');

  const explained = await explainTool.execute({ memoryId: 'm-1', query: '下雨天' });
  eq('执行时把 query 映射成 text（服务要的是 text）', calls[0].request, { text: '下雨天' });
  eq('返回值里 found 透传', explained.found, true);
  check('返回值里有可直接念的 summary', typeof explained.summary === 'string' && explained.summary.length > 0);
  const renderedExplain = explainTool.output.render({ memoryId: 'm-1' }, explained);
  eq('render 返回字符串（不是对象，否则下游 blocks 迭代会炸）', typeof renderedExplain, 'string');
  check('render 文本里带上结论', renderedExplain.includes('候选'), renderedExplain);

  // 省略 query 时不能传 `{ query: undefined }` 之外的怪形状。
  calls.length = 0;
  await explainTool.execute({ memoryId: 'm-2' });
  eq('省略 query 时 text 是空串', calls[0].request, { text: '' });

  // 服务抛错时要如实说「查不了」，不能编一个「不在结果里」。
  const failing = {
    explain: () => {
      throw new Error('recall 请求的 text 必须是字符串');
    },
  };
  registered.length = 0;
  explainMod.registerRecallExplainTool(fakeCtx, failing, log);
  const failedOut = await registered[0].execute({ memoryId: 'm-3' });
  eq('解释失败时 found 为 false', failedOut.found, false);
  check('解释失败时原因里带原始错误', String(failedOut.reason).includes('text 必须是字符串'), failedOut.reason);
  eq('解释失败时 rank 是 null', failedOut.rank, null);

  // ── §3 persona 附件工具：两个 render 都返回字符串 ────────────────────────
  const personaSource = readFileSync(join(import.meta.dirname, '..', ONDRA, 'cordis-plugin-ondra-persona-core/lib/persona_text_tool.js'), 'utf8');
  eq('人设工具里有两个 render', (personaSource.match(/render:/g) ?? []).length, 2);
  check('人设工具不再把对象原样递出去', !personaSource.includes('render: (_args, value) => value'), '还有 render 直传对象');

  // 真跑一遍：用假 tools 端口注册，再取回两个定义验 render 类型。
  const personaRegistered = [];
  const personaCtx = {
    get: () => undefined,
    inject: (_deps, fn) => fn({ tools: { register: (definition) => {
      personaRegistered.push(definition);
      return () => {};
    } } }),
    effect: (fn) => fn(),
  };
  const personaMod = await import(`./../${ONDRA}/cordis-plugin-ondra-persona-core/lib/persona_text_tool.js`);
  const registerFn = Object.values(personaMod).find((value) => typeof value === 'function' && /register/i.test(value.name));
  if (registerFn !== undefined) {
    try {
      registerFn(personaCtx, { resolve: () => ({ id: 'p1', entries: [{ path: 'references/body.md', doc: '正文', bytes: 5097 }] }) }, log);
    } catch {
      // 依赖形状不匹配时跳过运行期断言：静态断言已经钉住 render 形状。
    }
  }
  for (const definition of personaRegistered) {
    eq(`人设工具「${definition.name}」有 output.render`, typeof definition.output?.render, 'function');
    const sample = definition.name.includes('read')
      ? { personaId: 'p1', path: 'references/body.md', text: '正文内容' }
      : { personaId: 'p1', references: [{ path: 'references/body.md', doc: '正文', bytes: 5097 }] };
    eq(`人设工具「${definition.name}」render 返回字符串`, typeof definition.output.render({}, sample), 'string');
  }
  check('人设工具至少注册了一个（否则运行期断言是空的）', personaRegistered.length >= 1, `注册 ${personaRegistered.length} 个`);

  // ── §4 全仓巡检：任何 tools.register 都必须带 output.render ──────────────
  const files = [
    'cordis-plugin-ondra-memory-recall/lib/explain_tool.js',
    'cordis-plugin-ondra-organ-host/lib/service.js',
    'cordis-plugin-ondra-persona-core/lib/persona_text_tool.js',
  ];
  for (const file of files) {
    const text = readFileSync(join(import.meta.dirname, '..', ONDRA, file), 'utf8');
    const registers = (text.match(/tools\.register\(\{/g) ?? []).length;
    const renders = (text.match(/render:\s*(\(|function)/g) ?? []).length;
    const normalized = text.includes('normalizeToolOutput(');
    check(
      `${file}：每个 tools.register 都有 render 或走兜底`,
      registers === 0 || renders >= registers || normalized,
      `register ${registers} 处 / render ${renders} 处 / 兜底 ${normalized}`,
    );
  }
} finally {
  // 本门禁不写盘，无需清理。
}

if (fails.length > 0) {
  console.error(`FAIL W03/W13 工具注册契约（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W03/W13 工具注册契约通过（${ok} 项断言：output.render 必填、render 返回字符串、query→text 映射、失败如实报因）`);
