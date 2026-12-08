#!/usr/bin/env node
/**
 * W26 + W27 门禁：安装自检与加载自检的**目录判据**。
 *
 * 官方审查的两条现象都源于同一个错：**看错了字段名 / 从来没跑过**。
 *
 * - W26 `ondra-install-doctor`：自检找 `ondra.profile`，随包内核实际从 `dsh.profile`
 *   启动 → 「传入正确目录仍判缺清单」。目录没错，判据错。
 * - W27 `ondra-startup-check`：默认没拿到扫描目录，`status().reason = 'no-root'`、
 *   0 个包 → 自检从来没跑过，界面上只有一个中性的 `no-root`。
 *
 * 这道门禁钉两件事：**真格式能读**、**推断只按宿主规则**（不猜）。
 *
 * 全程不联网、不写用户目录：临时目录 + 假 env/argv。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const contains = (label, haystack, needle) => {
  const text = String(haystack ?? '');
  check(label, text.includes(needle), `「${text.slice(0, 160)}」里没有「${needle}」`);
};

const root = mkdtempSync(join(tmpdir(), 'ondra-doctor-'));
const cleanup = () => rmSync(root, { recursive: true, force: true });

/** 造一份 profile 目录。 */
const makeProfile = (name, manifest) => {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
  return dir;
};

try {
  const { readProfileFacts } = await import(`./../${ONDRA}/cordis-plugin-ondra-install-doctor/lib/source.js`);
  const { inferPluginRoot } = await import(`./../${ONDRA}/cordis-plugin-ondra-startup-check/lib/index.js`);
  const { StartupCheck } = await import(`./../${ONDRA}/cordis-plugin-ondra-startup-check/lib/service.js`);
  const { completeConfig } = await import(`./../${ONDRA}/cordis-plugin-ondra-startup-check/lib/settings.js`);

  // ── §1 W26：真格式 `dsh.profile.bundles` ───────────────────────────────
  const realProfile = makeProfile('real', {
    name: 'ondra',
    private: true,
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal'] } },
  });
  const factsReal = readProfileFacts(realProfile, 1 << 20);
  eq('dsh.profile 的 bundles 读得出来', factsReal.bundles, ['@deepseek-ai/dsh-sdk-minimal']);
  eq('dsh.profile 被认成一份 profile', factsReal.hasProfileBlock, true);
  eq('报告里写清按哪个字段读的', factsReal.profileField, 'dsh.profile');
  eq('没有 problem', factsReal.problem, undefined);

  // 旧快照仍要能读（`ondra.profile`）：升级路径上不能因为换了字段名就判「缺清单」。
  const legacyProfile = makeProfile('legacy', {
    name: 'ondra',
    ondra: { profile: { bundles: ['@ondra/cordis-plugin-ondra-bot-core'] } },
  });
  const factsLegacy = readProfileFacts(legacyProfile, 1 << 20);
  eq('旧快照 ondra.profile 仍然能读', factsLegacy.bundles, ['@ondra/cordis-plugin-ondra-bot-core']);
  eq('旧快照的来源字段如实标注', factsLegacy.profileField, 'ondra.profile');

  // 两个都有时 dsh.profile 优先：那是随包内核真正读的那一份。
  const bothProfile = makeProfile('both', {
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal'] } },
    ondra: { profile: { bundles: ['@ondra/old'] } },
  });
  const factsBoth = readProfileFacts(bothProfile, 1 << 20);
  eq('两份都有时按 dsh.profile（内核真读的那份）', factsBoth.bundles, ['@deepseek-ai/dsh-sdk-minimal']);
  eq('来源字段是 dsh.profile', factsBoth.profileField, 'dsh.profile');

  // 一份都没有：报错文案要同时点名两个字段，否则用户不知道该补哪个。
  const emptyProfile = makeProfile('empty', { name: 'ondra', private: true });
  const factsEmpty = readProfileFacts(emptyProfile, 1 << 20);
  eq('两份都没有时 hasProfileBlock 为 false', factsEmpty.hasProfileBlock, false);
  contains('报错文案同时点名两个字段', factsEmpty.problem, 'dsh.profile');
  contains('报错文案也点名旧字段', factsEmpty.problem, 'ondra.profile');

  // 坏 JSON 与读不到文件：不能崩，要给出原因。
  const brokenProfile = makeProfile('broken', {});
  writeFileSync(join(brokenProfile, 'package.json'), '{ not json');
  const factsBroken = readProfileFacts(brokenProfile, 1 << 20);
  eq('坏 JSON 不崩', factsBroken.manifestRead, false);
  contains('坏 JSON 给出解析失败原因', factsBroken.problem, 'JSON');
  const factsMissing = readProfileFacts(join(root, 'does-not-exist'), 1 << 20);
  eq('目录不存在不崩', factsMissing.manifestRead, false);
  eq('目录不存在时 bundles 为空', factsMissing.bundles, []);

  // bundles 里的脏数据要被过滤，不能让 `null` 混进装配计划。
  const dirtyProfile = makeProfile('dirty', {
    dsh: { profile: { bundles: ['ok-one', '', 42, null, '  ok-two  '] } },
  });
  eq('bundles 只留非空字符串并 trim', readProfileFacts(dirtyProfile, 1 << 20).bundles, ['ok-one', 'ok-two']);

  // ── §2 W27：扫描根推断只按宿主规则 ────────────────────────────────────
  const home = join(root, 'dshhome');
  const profileDir = join(home, 'profiles', 'ondra');
  mkdirSync(join(profileDir, 'node_modules', '@ondra'), { recursive: true });

  eq(
    '显式 ONDRA_PLUGIN_ROOT 最高优先',
    inferPluginRoot({ ONDRA_PLUGIN_ROOT: '/explicit/root', DSH_HOME: home }, ['--profile', 'ondra']),
    { dir: '/explicit/root', origin: 'env' },
  );
  eq(
    '按 --profile 推出 profiles/<name>/node_modules/@ondra',
    inferPluginRoot({ DSH_HOME: home }, ['--profile', 'ondra']),
    { dir: join(profileDir, 'node_modules', '@ondra'), origin: 'inferred' },
  );
  eq(
    '--profile=name 这种写法也认',
    inferPluginRoot({ DSH_HOME: home }, ['--profile=ondra']),
    { dir: join(profileDir, 'node_modules', '@ondra'), origin: 'inferred' },
  );
  eq(
    '没给 --profile 时用默认 profile 名',
    inferPluginRoot({ DSH_HOME: home }, []),
    { dir: join(profileDir, 'node_modules', '@ondra'), origin: 'inferred' },
  );
  eq(
    '没有 DSH_HOME 时如实返回 none（不猜家目录）',
    inferPluginRoot({}, ['--profile', 'ondra']),
    { dir: '', origin: 'none' },
  );
  eq(
    'profile 目录不存在时返回 none',
    inferPluginRoot({ DSH_HOME: home }, ['--profile', 'nope']),
    { dir: '', origin: 'none' },
  );

  // 只有 `node_modules` 没有 `@ondra` 时退到上一层：装配早期就是这个形状。
  const bareProfile = join(home, 'profiles', 'bare');
  mkdirSync(join(bareProfile, 'node_modules'), { recursive: true });
  eq(
    '没有 @ondra 时退到 node_modules',
    inferPluginRoot({ DSH_HOME: home }, ['--profile', 'bare']),
    { dir: join(bareProfile, 'node_modules'), origin: 'inferred' },
  );

  // ── §3 W27：status 要能说清「根是哪来的」与「在扫哪个目录」──────────────
  // 用真的 `completeConfig()` 造配置：`status()` 要读 `hostKeys` 这类补全后的字段，
  // 手搓一个对象会在 `status()` 里炸（第一次写这道门禁就踩了）。
  // `completeConfig()` 直接返回补全后的配置对象（不是 `{config, issues}`）。
  const settingsOf = (patch) => ({ ...completeConfig(patch ?? {}) });
  const log = { info() {}, warn() {}, debug() {} };
  const blind = new StartupCheck({
    settings: () => settingsOf({}),
    log,
    now: () => 0,
    source: null,
    rootOrigin: () => 'none',
  });
  eq('定位不到时 reason 是 no-root', blind.reason, 'no-root');
  eq('定位不到时 rootOrigin 是 none', blind.rootOrigin, 'none');
  eq('定位不到时 rootDir 是空串', blind.rootDir, '');

  const disabled = new StartupCheck({
    settings: () => settingsOf({ enable: false }),
    log,
    now: () => 0,
    source: null,
    rootOrigin: () => 'none',
  });
  eq('用户主动关掉时 reason 是 disabled（不再与 no-root 混用）', disabled.reason, 'disabled');

  // 有端口时：根目录要能报出来，界面才能显示「正在扫哪个目录」。
  const { FsSource } = await import(`./../${ONDRA}/cordis-plugin-ondra-startup-check/lib/source.js`);
  const source = new FsSource(join(profileDir, 'node_modules', '@ondra'), 1 << 20, log);
  const live = new StartupCheck({
    settings: () => settingsOf({}),
    log,
    now: () => 0,
    source,
    rootOrigin: () => 'inferred',
  });
  eq('推断出来的根也能用', live.reason, undefined);
  eq('rootOrigin 如实是 inferred', live.rootOrigin, 'inferred');
  eq('rootDir 指到 @ondra 目录', live.rootDir, join(profileDir, 'node_modules', '@ondra'));
  eq('available 为真', live.available, true);

  // status() 里两个新字段要出现在报告里（否则界面上还是看不到）。
  const status = live.status();
  eq('status 带 rootOrigin', status.rootOrigin, 'inferred');
  eq('status 带 rootDir', status.rootDir, join(profileDir, 'node_modules', '@ondra'));
  eq('status 保留 root 原值（用户配的仍是空）', status.root, '');

  // ── §4 两个自检不再各取各的目录 ───────────────────────────────────────
  // W26/W27 的根因是「一个找 ondra.profile、一个根本没有根」。这条断言把两者
  // 绑在同一个事实上：随包 profile 的 `dsh.profile.bundles` 就是装配真源。
  const shippedProfile = join(root, 'shipped', 'profiles', 'ondra');
  mkdirSync(join(shippedProfile, 'node_modules', '@ondra'), { recursive: true });
  writeFileSync(
    join(shippedProfile, 'package.json'),
    JSON.stringify({ name: 'ondra', private: true, dsh: { profile: { bundles: ['@deepseek-ai/dsh-sdk-minimal'] } } }),
  );
  const shippedFacts = readProfileFacts(shippedProfile, 1 << 20);
  const shippedRoot = inferPluginRoot({ DSH_HOME: join(root, 'shipped') }, ['--profile', 'ondra']);
  eq('随包 profile 的 bundles 读得出来', shippedFacts.bundles, ['@deepseek-ai/dsh-sdk-minimal']);
  eq('同一个 profile 目录推出的扫描根就在它下面', shippedRoot.dir, join(shippedProfile, 'node_modules', '@ondra'));
  check(
    '扫描根落在 profile 目录里（不是别的树）',
    shippedRoot.dir.startsWith(shippedProfile),
    shippedRoot.dir,
  );
} finally {
  cleanup();
}

if (fails.length > 0) {
  console.error(`FAIL W26/W27 自检目录判据（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(`OK W26/W27 自检目录判据通过（${ok} 项断言：dsh.profile 真格式、旧快照兼容、推断只按宿主规则、status 说清根来源）`);
