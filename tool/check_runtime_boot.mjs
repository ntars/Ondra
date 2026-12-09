#!/usr/bin/env node
/**
 * P8 门禁：随包「agent-only」运行时真的能启动，并把 ondra profile 装配成完整树。
 *
 * ## 为什么需要这条门禁
 *
 * `check_assemble_dry_run.mjs` 只验**静态骨架**的预检：本机没官方 906MB 大包时
 * 走 `tool/fixtures/dsh-pkg`，把缺哪些上游依赖逐项列出——它明确**不落盘、不启动**。
 * 于是「装配出来的运行时到底能不能跑」在门禁里是个空白。
 *
 * 手册 §17.10 P8 退出标准①是「`assemble_runtime.mjs` 后五个 @ondra 新包都在运行时里」，
 * 其余②③④是真机五域联动（属排除环节）。①本身不需要 906MB：只要**取 agent**
 * （`runtime/<platform>-<arch>/dsh` 这份裁剪过的内核闭包）+ profile 种子，就能
 * 单独验证「agent 能启动 + 组合树里五个新包都在」。
 *
 * ## 它断言什么
 *
 * 当本机存在**与当前平台匹配**的随包运行时（`runtime/<plat>-<arch>/` 下有
 * `node` + `dsh/lib/bin.js` + `profile/cordis.yml`）时：
 *   1. `node dsh/lib/bin.js --version` 报出语义化版本（agent 能跑，不是空壳）；
 *   2. `--profile ondra --dump-config` 退出 0、无 stderr、组合树含 `dsh-sdk-minimal`
 *      基座与 80+ 个 `@ondra/cordis-plugin` 包（profile 能真正 mount 到底）；
 *   3. 五个新包（magpie / magpie-llamacpp / magpie-ofm / bot-core / computer-use /
 *      desktop-mcp）都在组合树里（P8 ①）。
 *
 * 平台不匹配（例如 ubuntu-latest 上没有 `runtime/linux-x64`，或本机没有对应
 * 运行时）就 `SKIP` 退出 0——绝不把「本机没有运行时」当成装配坏了。
 *
 * 用法：node tool/check_runtime_boot.mjs
 */
import { existsSync, mkdtempSync, mkdirSync, symlinkSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');

const PLATFORM = process.platform === 'darwin'
  ? 'macos'
  : process.platform === 'win32'
    ? 'windows'
    : process.platform === 'linux'
      ? 'linux'
      : null;
const ARCH = { arm64: 'arm64', x64: 'x64', ia32: 'x86' }[process.arch];
if (PLATFORM === null || ARCH === undefined) {
  console.log(`SKIP 不支持的平台 ${process.platform}/${process.arch}`);
  process.exit(0);
}
const TARGET = `${PLATFORM}-${ARCH}`;
const rtRoot = join(root, 'runtime', TARGET);
const nodeExe = join(rtRoot, PLATFORM === 'windows' ? 'node.exe' : 'node');
const dshEntry = join(rtRoot, 'dsh', 'lib', 'bin.js');
const profileDir = join(rtRoot, 'profile');

if (
  !existsSync(nodeExe)
  || !existsSync(dshEntry)
  || !existsSync(join(profileDir, 'cordis.yml'))
) {
  console.log(
    `SKIP 无本机可执行的随包运行时 runtime/${TARGET}`
    + '（需 node + dsh/lib/bin.js + profile/cordis.yml；属未装配环境，非装配失败）',
  );
  process.exit(0);
}

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
  if (condition) ok += 1;
  else fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};

// ── ① agent 能跑：--version ────────────────────────────────────────────────
const ver = spawnSync(nodeExe, [dshEntry, '--version'], { encoding: 'utf8' });
check('--version 未被打断', ver.error === undefined, String(ver.error ?? ''));
check('--version 退出码 0', ver.status === 0, `rc=${ver.status} ${(ver.stderr ?? '').slice(0, 200)}`);
const verText = (ver.stdout ?? '').trim();
check('--version 报出语义化版本号（agent 非空壳）', /\d+\.\d+\.\d+/.test(verText), verText);

// ── ② 真装配：dump-config 组合 ondra profile ──────────────────────────────
const home = mkdtempSync(join(tmpdir(), 'ondra-runtime-boot-'));
let dump;
try {
  mkdirSync(join(home, 'profiles'), { recursive: true });
  symlinkSync(profileDir, join(home, 'profiles', 'ondra'), PLATFORM === 'windows' ? 'junction' : 'dir');
  dump = spawnSync(nodeExe, [dshEntry, '--profile', 'ondra', '--dump-config'], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home },
    maxBuffer: 64 * 1024 * 1024,
  });
} finally {
  try {
    rmSync(home, { recursive: true, force: true });
  } catch {
    // 临时目录删不掉只留垃圾，不影响结论。
  }
}
const out = dump?.stdout ?? '';
const errText = dump?.stderr ?? '';
check('dump-config 未被打断', dump?.error === undefined, String(dump?.error ?? ''));
check('dump-config 退出码 0', dump?.status === 0, `rc=${dump?.status} ${errText.slice(0, 300)}`);
check('dump-config 无错误输出', errText === '', errText.slice(0, 300));
check('组合树含 sdk-minimal 基座', out.includes('@deepseek-ai/dsh-sdk-minimal'));
const ondraRefs = (out.match(/@ondra\/cordis-plugin/g) ?? []).length;
check('组合树含 80+ 个 @ondra 插件', ondraRefs >= 80, `实际 ${ondraRefs}`);

// ── ③ 五个新包都在真装配里（P8 退出标准①） ──────────────────────────────
for (const p of ['magpie', 'magpie-llamacpp', 'magpie-ofm', 'bot-core', 'computer-use', 'desktop-mcp']) {
  check(
    `新包 ${p} 在真装配里`,
    out.includes(`@ondra/cordis-plugin-ondra-${p}'`),
    '组合树未见该包',
  );
}

// ── ④ 静态：plugin-profile/compatibility.json 必须与随包 dsh 版本推导一致 ──
//
// 本轮真实启动抓到过：随包 dsh 升到 0.2.2-rc.5，而 compatibility.json 仍停留在
// 0.2.1-rc.3，于是 filter-chain（依 @deepseek-ai/dsh-llm@0.2.2-rc.1）在真实 mount
// 时被 dsh 静默禁用。dump-config 只打印组合树、不 mount，查不出这种禁用；这里先
// 用与 sync_plugin_profile.mjs 同一套「按随包版本推导」把提交的文件钉死。
const rtVer = JSON.parse(readFileSync(join(rtRoot, 'dsh', 'package.json'), 'utf8')).version;
const derived = {};
try {
  const nm = join(root, 'plugin-profile', 'node_modules', '@ondra');
  for (const dir of readdirSync(nm)) {
    const mp = join(nm, dir, 'package.json');
    if (!existsSync(mp)) continue;
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(mp, 'utf8'));
    } catch {
      continue;
    }
    if (typeof manifest.name !== 'string' || typeof manifest.version !== 'string') continue;
    const req = { ...manifest.dependencies, ...manifest.peerDependencies };
    const bad = Object.entries(req).some(
      ([n, v]) => n.startsWith('@deepseek-ai/dsh-') && typeof v === 'string' && /^[0-9]/.test(v) && v !== rtVer,
    );
    if (bad) derived[`${manifest.name}@${manifest.version}`] = [rtVer];
  }
} catch {
  // plugin-profile 缺席时不去编：下面 committed 读也会失败，交给断言报错。
}
let committed = null;
try {
  committed = JSON.parse(readFileSync(join(root, 'plugin-profile', 'compatibility.json'), 'utf8'));
} catch {
  committed = null;
}
const normDerived = JSON.stringify(Object.fromEntries(Object.keys(derived).sort().map((k) => [k, derived[k]])));
const normCommitted = JSON.stringify(
  committed === null
    ? null
    : Object.fromEntries(Object.keys(committed).sort().map((k) => [k, committed[k]])),
);
check(
  `plugin-profile/compatibility.json 与随包 dsh ${rtVer} 推导一致`,
  committed !== null && normDerived === normCommitted,
  `期望 ${normDerived} 实际 ${normCommitted}`,
);

// ── ⑤ 真实 mount：不得禁用任何插件行 ─────────────────────────────────────
//
// `--dump-config` 不 mount，兼容性禁用查不出；`--help` 会真正把 profile mount 起来
// （插件装载日志会出现），dsh 若判定不兼容会打印「disabling profile plugin row」。
// 这里真跑一次 mount，钉住「没有任何插件行被禁用」。
const home2 = mkdtempSync(join(tmpdir(), 'ondra-runtime-mount-'));
let mount;
try {
  mkdirSync(join(home2, 'profiles'), { recursive: true });
  symlinkSync(profileDir, join(home2, 'profiles', 'ondra'), PLATFORM === 'windows' ? 'junction' : 'dir');
  mount = spawnSync(nodeExe, [dshEntry, '--profile', 'ondra', '--help'], {
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home2 },
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
} finally {
  try {
    rmSync(home2, { recursive: true, force: true });
  } catch {
    // 临时目录删不掉只留垃圾，不影响结论。
  }
}
const mountErr = mount?.stderr ?? '';
const disabledLine = (mountErr.match(/disabling profile plugin row[^\n]*/) ?? [''])[0];
const incompatibleLine = (mountErr.match(/incompatible with dsh[^\n]*/) ?? [''])[0];
check('真实 mount（--help）退出码 0', mount?.status === 0, `rc=${mount?.status}`);
check('真实 mount 无「禁用插件行」（兼容性）', disabledLine === '', disabledLine.slice(0, 300));
check('真实 mount 无「与 dsh 不兼容」告警', incompatibleLine === '', incompatibleLine.slice(0, 300));

if (fails.length > 0) {
  console.error(`FAIL 随包运行时启动（${fails.length} 项不合规 / ${ok} 项通过）`);
  for (const line of fails) console.error(`  · ${line}`);
  process.exit(1);
}
console.log(
  `OK 随包 agent-only 运行时启动并装配成功（${ok} 项断言：${TARGET} 真 --version`
  + ` + dump-config 组合 ${ondraRefs} 个 @ondra 插件、五新包在位`
  + ` + compatibility.json 与 ${rtVer} 推导一致 + 真实 mount 无插件行被禁用）`,
);
