#!/usr/bin/env node
/**
 * W25 门禁：「配置启用」与「实际启动」必须是两句话。
 *
 * 台账现象：插件页显示 108 项配置启用，而 Windows 上的最终配置已经关掉了
 * `persistent-bash`——页面读到的清单少算了后续覆盖层，于是界面自相矛盾。
 *
 * 判据在 `test/plugin_runtime_state_test.dart`（10 项）。这里钉三件源码事实：
 * 默认值是「未知」而不是「没启动」、页面把两句话分开说、没有内核答复时不编数字。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) {
    ok += 1;
    return;
  }
  fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

const root = join(import.meta.dirname, '..');
const model = readFileSync(
  join(root, 'lib/plugins/ondra-core/ondra-ui/ondra-plugins/ui/profile_plugins.dart'),
  'utf8',
);
const info = readFileSync(
  join(root, 'lib/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugins_client.dart'),
  'utf8',
);
const page = readFileSync(
  join(root, 'lib/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugins_page.dart'),
  'utf8',
);
const test = readFileSync(join(root, 'test/plugin_runtime_state_test.dart'), 'utf8');

// ── §1 状态模型 ─────────────────────────────────────────────────────────
check('四种状态齐全（unknown/running/stopped/policyBlocked）',
  ['unknown', 'running', 'stopped', 'policyBlocked'].every((s) => model.includes(`${s},`) || model.includes(`${s}\n`)),
  '缺状态');
check('unknown 有独立注释说明「这是诚实的默认值」', model.includes('诚实的默认值'), '没说明');

// ── §2 默认值必须是未知 ─────────────────────────────────────────────────
check('ProfilePluginEntry 默认 runtime = unknown', /this\.runtime = PluginRuntimeState\.unknown/.test(model), '默认值不对');
check('OndraPluginInfo 默认 runtime = unknown', /this\.runtime = PluginRuntimeState\.unknown/.test(info), '默认值不对');
check('两处默认值一致（同一个真相）', 
  (model.match(/PluginRuntimeState\.unknown/g) || []).length >= 2 &&
  (info.match(/PluginRuntimeState\.unknown/g) || []).length >= 1, '不一致');

// ── §3 不一致判据 ───────────────────────────────────────────────────────
check('mismatch 只在「配置启用 + 没跑」时成立',
  /view\.enabled &&\s*\(view\.runtime == PluginRuntimeState\.stopped \|\|/.test(model), '判据不对');
check('配置里关着的项不算不一致', !/bool pluginRuntimeMismatch[\s\S]{0,120}!\s*view\.enabled\s*\|\|/.test(model), '把关着的也算进去了');

// ── §4 页面必须分开说 ───────────────────────────────────────────────────
check('副标题同时有「配置启用」与运行状态', page.includes('项配置启用') && page.includes('pluginRuntimeSummary'), '合成一句了');
check('页面用的是条目自己的 runtime（不是另算一份）', /enabled: e\.enabled, runtime: e\.runtime/.test(page), '没接');
check('未知时说「运行状态未知」而不是「0 项」', model.includes("'运行状态未知'") && !/unknown => '0 项/.test(model), '口径不对');
// 注释里出现这个词是对的（它正是在说「不要这么说」），只看真正返回的文案。
check('返回的文案里没有「未启用」这种把没测到当没开的说法',
  !/=>\s*'[^']*未启用/.test(model), '有');


// ── §6 读取侧：后续层的覆盖要折进去（W25 的另一半） ─────────────────────
const layers = readFileSync(
  join(root, 'lib/plugins/ondra-core/ondra-ui/ondra-plugins/ui/plugin_layers.dart'),
  'utf8',
);
const io = readFileSync(
  join(root, 'lib/plugins/ondra-core/ondra-ui/ondra-plugins/ui/profile_plugins_io.dart'),
  'utf8',
);
const layerTest = readFileSync(join(root, 'test/plugin_layers_test.dart'), 'utf8');
check('能认出块式 disabled: true', layers.includes("disabled:\\s*(true|false)"), '没有');
check('能认出受管模型段的流式条目', layers.includes('^-\\s*\\{'), '没有');
check('折叠时后面的层覆盖前面的', /for \(final layer in layers\)[\s\S]{0,300}finalState\[id\] = false;/.test(layers), '没有');
check('读取侧按顺序列出所有层', /List<File> _layerFiles\(Directory profile\)/.test(io), '没有');
check('层顺序：基座 → bundle → 根 patch → overlay', 
  io.indexOf("cordis.yml") < io.indexOf('dsh.profile.bundles') || io.indexOf('cordis.yml') < io.indexOf("cordis.patch.yml"), '顺序不对');
check('读取条目时用折叠后的值', /finalEnabled\[entry\.id\] \?\? entry\.enabled/.test(io), '没接');
check('单层解析不了就跳过该层（不让整页崩）', /catch \(_\) \{[\s\S]{0,200}\}\s*\n\s*return foldLayerOverrides/.test(io), '没有兜底');
check('读取侧单测存在', layerTest.includes('多层折叠（W25 读取侧）'), '没有');

// ── §5 单测在位 ─────────────────────────────────────────────────────────
check('单测存在', test.includes('运行状态口径（W25）'), '没有');
check('覆盖「连不上内核时说未知」', test.includes('连不上内核时说未知'), '没有');
check('覆盖「配置里本来就关着的不算不一致」', test.includes('配置里本来就关着的项不算不一致'), '没有');

if (fails.length > 0) {
  console.error(`FAIL W25 插件页运行状态（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W25 插件页运行状态门禁通过（${ok} 项断言：默认未知、两句话分开、不编数字）`);
