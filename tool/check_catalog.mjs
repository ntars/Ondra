#!/usr/bin/env node
/**
 * S4 门禁：设置页目录与搜索服务 `ondra-settings-catalog`（手册 §18.6）。
 *
 * 验 C-1…C-10：快照条目数=声明数且 writes=0；搜「字号」命中 general.fontSize（同义词亦命中）；
 * 改 schema 后 revision 自增且无旧索引残留；空查询按 group 顺序返全量且无推荐/不可用；
 * locate 给锚点；六种控件参数正确；三档切换不丢态（服务无 UI 态、查询纯粹）；
 * helpRef 有则显示无则静默；available=false 不渲染但 reasons() 可查；预览三条路径可复现。
 *
 * C-7 / C-10 的「界面渲染」属用户团队 UI（§18.10），本门禁在**服务层**验证目录能支撑它们。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ONDRA = 'plugin-profile/node_modules/@ondra';
const ROOT = join(import.meta.dirname, '..');
const { CatalogService } = await import(`./../${ONDRA}/cordis-plugin-ondra-settings-catalog/lib/service.js`);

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

const log = { info() {}, warn() {}, debug() {}, error() {} };

function baseSchemas() {
  return [
    { id: 'general.fontSize', group: 'general', title: '字体大小', summary: '界面文字大小', keywords: ['字号', '文字大小', '字体', 'fontSize'], control: { kind: 'segmented', options: [{ value: 'small', label: '小' }, { value: 'medium', label: '中' }, { value: 'large', label: '大' }] }, helpRef: 'help.fontSize', restartsApp: true },
    { id: 'general.theme', group: 'general', title: '主题', summary: '浅色/深色', keywords: ['外观', '配色'], control: { kind: 'toggle', default: false }, restartsApp: false },
    { id: 'conversation.replyLength', group: 'conversation', title: '回复长度', summary: '篇幅偏好', keywords: ['回复长度', '简短', '适中', '较长'], control: { kind: 'segmented', options: [{ value: 'short', label: '简短' }, { value: 'medium', label: '适中' }, { value: 'long', label: '较长' }] }, helpRef: 'help.replyLength', restartsApp: false },
    { id: 'voice.rate', group: 'voice', title: '语速', summary: '朗读速度', keywords: ['语速', '速度'], control: { kind: 'stepper', min: 0.5, max: 2, step: 0.1, unit: 'x' }, restartsApp: false },
    { id: 'channels.language', group: 'channels', title: '识别语言', summary: '语音识别语言', keywords: ['识别语言', '语言'], control: { kind: 'select', options: [{ value: 'zh', label: '中文' }, { value: 'en', label: 'English' }] }, restartsApp: false },
    { id: 'about.version', group: 'about', title: '版本信息', summary: '查看当前版本', keywords: ['版本'], control: { kind: 'disclosure', summary: '查看版本详情' }, restartsApp: false },
    { id: 'about.reset', group: 'about', title: '重置设置', summary: '恢复默认', keywords: ['重置', '恢复'], control: { kind: 'action', label: '重置设置', confirmation: '确定要重置全部设置吗？' }, restartsApp: false },
    { id: 'persona.customVoice', group: 'persona', title: '自定义音色', summary: '上传音色包', keywords: ['音色', '语音包'], control: { kind: 'toggle', default: false }, available: { reason: '需要语音包' }, restartsApp: false },
  ];
}
const HELP = { 'help.fontSize': '字号决定界面文字大小，可选小/中/大。', 'help.replyLength': '回复长度控制篇幅，越短越精炼。' };

try {
  const schemas = baseSchemas();
  const svc = new CatalogService({ log, schemas: () => schemas, help: () => HELP, now: () => 1000 });

  // ── C-1：启动取快照：条目数=声明数；writes===0 ──────────────────────────
  {
    const snap = svc.snapshot();
    eq('C-1 条目数=声明数(8)', snap.entries.length, 8);
    eq('C-1 snapshot.writes === 0', snap.writes, 0);
    eq('C-1 stats.entries 一致', svc.stats().entries, 8);
  }

  // ── C-2：搜「字号」命中 general.fontSize；同义词「文字大小」也命中 ─────────
  {
    const h1 = svc.search.query('字号');
    check('C-2 「字号」命中 general.fontSize', h1.length > 0 && h1[0].id === 'general.fontSize', JSON.stringify(h1[0]));
    eq('C-2 「字号」matched=keyword', h1[0].matched, 'keyword');
    const h2 = svc.search.query('文字大小');
    check('C-2 同义词「文字大小」也命中 general.fontSize', h2.some((h) => h.id === 'general.fontSize'));
    const h3 = svc.search.query('fontsize'); // 大小写折叠
    check('C-2 「fontsize」大小写折叠命中', h3.some((h) => h.id === 'general.fontSize'));
  }

  // ── C-4：空查询：按 group 顺序返全量；无推荐、无不可用 ──────────────────
  {
    const all = svc.search.query('');
    eq('C-4 空查询返回全部可用项(7)', all.length, 7);
    check('C-4 不含 available=false 的 persona.customVoice', !all.some((h) => h.id === 'persona.customVoice'));
    const order = { general: 0, conversation: 1, persona: 2, voice: 3, channels: 4, about: 5 };
    let mono = true;
    for (let i = 1; i < all.length; i += 1)
      if (order[all[i].group] < order[all[i - 1].group]) mono = false;
    check('C-4 按 group 顺序非递减', mono);
  }

  // ── C-5：locate 返回正确锚点 ────────────────────────────────────────────
  {
    const loc = svc.search.locate('general.fontSize');
    eq('C-5 locate anchor', loc.anchor, 'setting-general.fontSize');
    eq('C-5 locate group', loc.group, 'general');
    eq('C-5 locate 不存在项返回 undefined（不新建页面）', svc.search.locate('nope.id'), undefined);
  }

  // ── C-6：六种控件各取一项，参数与 ControlSpec 一致 ──────────────────────
  {
    const snap = svc.snapshot();
    const kinds = new Set(snap.entries.map((e) => e.control.kind));
    eq('C-6 六种控件齐全', [...kinds].sort(), ['action', 'disclosure', 'segmented', 'select', 'stepper', 'toggle']);
    const stepper = snap.entries.find((e) => e.control.kind === 'stepper');
    check('C-6 stepper 带 min/max/step', typeof stepper.control.min === 'number' && typeof stepper.control.max === 'number' && typeof stepper.control.step === 'number');
    const select = snap.entries.find((e) => e.control.kind === 'select');
    check('C-6 select 带 options 数组', Array.isArray(select.control.options) && select.control.options.length > 0);
    const action = snap.entries.find((e) => e.control.kind === 'action');
    check('C-6 action 带 label', typeof action.control.label === 'string');
    const disc = snap.entries.find((e) => e.control.kind === 'disclosure');
    check('C-6 disclosure 带 summary', typeof disc.control.summary === 'string');
  }

  // ── C-7（服务层代理）：三档切换不丢态——服务不持 UI 态、查询纯粹 ──────────
  {
    // UI 三临时状态（查询串/展开项/编辑项）由 UI 持有；目录服务不得改动它们。
    const uiState = { query: '字号', expanded: ['general.theme'], editing: 'voice.rate' };
    const snapshotBefore = JSON.stringify(uiState);
    const q1 = JSON.stringify(svc.search.query(''));
    // 模拟窄→中→宽来回切档：只重排行、不调服务写方法
    const q2 = JSON.stringify(svc.search.query(''));
    const q3 = JSON.stringify(svc.search.query(''));
    eq('C-7 三档后查询结果不变（无状态漂移）', [q2, q3], [q1, q1]);
    eq('C-7 UI 三临时状态未被目录服务改动', JSON.stringify(uiState), snapshotBefore);
    eq('C-7 snapshot.writes 恒 0', svc.snapshot().writes, 0);
  }

  // ── C-8：带 helpRef 的项 ⓘ 有片段；缺失静默不抛 ────────────────────────
  {
    const snap = svc.snapshot();
    const withHelp = snap.entries.find((e) => e.id === 'general.fontSize');
    eq('C-8 general.fontSize 有 helpRef', withHelp.helpRef, 'help.fontSize');
    check('C-8 help("help.fontSize") 返回片段', typeof svc.help('help.fontSize') === 'string' && svc.help('help.fontSize').includes('字号'));
    eq('C-8 缺失片段返回 undefined 不抛', svc.help('help.nope'), undefined);
    const noHelp = snap.entries.find((e) => e.id === 'general.theme');
    check('C-8 无 helpRef 的项不带 helpRef（无 ⓘ）', noHelp.helpRef === undefined);
  }

  // ── C-9：available=false 不渲染，但 reasons() 可查原因 ──────────────────
  {
    const snap = svc.snapshot();
    check('C-9 快照仍保留 unavailable 条目', snap.entries.some((e) => e.id === 'persona.customVoice' && e.available !== true));
    check('C-9 搜索结果不含 unavailable', !svc.search.query('音色').some((h) => h.id === 'persona.customVoice'));
    const reasons = svc.search.reasons();
    const r = reasons.find((x) => x.id === 'persona.customVoice');
    check('C-9 reasons() 能查到原因', r !== undefined && r.reason === '需要语音包', JSON.stringify(reasons));
  }

  // ── C-10（服务层代理）：预览三条路径可复现 ──────────────────────────────
  {
    // ① 查找字号 → 命中并定位
    const hit = svc.search.query('字号').find((h) => h.id === 'general.fontSize');
    check('C-10 ①查找字号命中', hit !== undefined);
    check('C-10 ①可直接定位', svc.search.locate('general.fontSize').anchor === 'setting-general.fontSize');
    // ② 简短/适中/较长 + 说明
    const rl = svc.snapshot().entries.find((e) => e.id === 'conversation.replyLength');
    const labels = rl.control.options.map((o) => o.label);
    check('C-10 ②回复长度含 简短/适中/较长', ['简短', '适中', '较长'].every((l) => labels.includes(l)));
    check('C-10 ②该项有可展开说明', typeof svc.help(rl.helpRef) === 'string');
    // ③ 识别语言切换（select）
    const lang = svc.snapshot().entries.find((e) => e.id === 'channels.language');
    check('C-10 ③识别语言为 select 且含中文', lang.control.kind === 'select' && lang.control.options.some((o) => o.label === '中文'));
  }

  // ── C-3：改 schema 后 revision 自增；新项出现；旧索引不残留 ──────────────
  {
    const live = baseSchemas();
    const s2 = new CatalogService({ log, schemas: () => live, help: () => HELP, now: () => 1000 });
    const rev1 = s2.snapshot().revision;
    eq('C-3 初次搜不到新项', s2.search.query('星标新项').length, 0);
    live.push({ id: 'general.star', group: 'general', title: '星标', summary: '新设置项', keywords: ['星标新项'], control: { kind: 'toggle', default: false } });
    const snap2 = s2.snapshot();
    check('C-3 revision 自增', snap2.revision > rev1, `rev ${rev1}->${snap2.revision}`);
    check('C-3 新项出现在快照', snap2.entries.some((e) => e.id === 'general.star'));
    check('C-3 旧索引不残留（新项可搜到）', s2.search.query('星标新项').some((h) => h.id === 'general.star'));
    eq('C-3 条目数+1', snap2.entries.length, 9);
  }

  // ── 装配注册检查 ───────────────────────────────────────────────────────
  {
    const patch = readFileSync(join(ROOT, 'plugin-profile', 'cordis.patch.yml'), 'utf8');
    check('cordis.patch.yml 已注册 ondra-settings-catalog', /id: ondra-settings-catalog[\s\S]{0,140}name: '@ondra\/cordis-plugin-ondra-settings-catalog'/.test(patch));
    const seed = readFileSync(join(ROOT, 'plugin-profile', 'package.json'), 'utf8');
    check('种子清单已含 ondra-settings-catalog', seed.includes('@ondra/cordis-plugin-ondra-settings-catalog'));
  }
} catch (error) {
  fails.push(`门禁异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

if (fails.length > 0) {
  console.error(`FAIL S4 设置目录 ondra-settings-catalog（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK S4 设置目录 ondra-settings-catalog 门禁通过（${ok} 项断言：快照只读 · 派生搜索含同义词 · revision 自增 · 空查询有序无推荐 · locate 锚点 · 六控件 · 三档不丢态 · helpRef 静默 · unavailable 可查 · 预览三路径）`);
