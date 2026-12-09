#!/usr/bin/env node
/**
 * S5 门禁：内置 GitHub 加速 `ondra-gh-accel`（手册 §21）。
 *
 * 验五条边界 + S1 退出标准（§21.9）在服务层全部可判：
 *  G1 只加速 GitHub 三个根域；G2/G5 无第三方二进制、无 steam 符号、GPL 隔离；
 *  G4 插件不含任何 UI；settings 默认值齐全、非法回退计数；
 *  caps 三档全 false（端点未实装）、probe→endpoint-unverified、start fail-closed、
 *  plan 权限/证书/下载/端口正确、verify 12 行 via=direct、必需组永不可关。
 *
 * 真实反代 / 证书 / hosts / GPL 子进程属真机运行态（§21.10 验收脚本），不在本门禁内。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const PKG = join(ROOT, 'plugin-profile', 'node_modules', '@ondra', 'cordis-plugin-ondra-gh-accel');
const LIB = join(PKG, 'lib');
const load = (m) => import(`./../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-gh-accel/lib/${m}`);

const T = await load('types.js');
const R = await load('rules.js');
const S = await load('settings.js');
const A = await load('adapter.js');
const { GhAccelService } = await load('service.js');
// 直接加载入口，防止「门禁只测分模块、入口重导出写错」这类装配时才炸的问题
// （v1.0.3 发布首次装配自检就在 `SETTINGS_DEFAULTS` 重导出上判红）。
const I = await load('index.js');

let ok = 0;
const fails = [];
const check = (label, condition, detail) => {
    if (condition) { ok += 1; return; }
    fails.push(detail === undefined ? label : `${label} —— ${detail}`);
};
const eq = (label, actual, expected) => {
    const same = JSON.stringify(actual) === JSON.stringify(expected);
    check(label, same, same ? undefined : `实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
};
const log = { info() {}, warn() {}, debug() {}, error() {} };

try {
    // ── 入口模块可完整链接（装配自检会 import 这个入口）──────────────────
    {
        check('index.js 可完整链接', typeof I.name === 'string' && I.name === 'ondra-gh-accel');
        check('index.js 重导出 SETTINGS_DEFAULTS', I.SETTINGS_DEFAULTS?.enabled === false);
        check('index.js 重导出 GhAccelService', typeof I.GhAccelService === 'function');
    }

    // ── G1：只加速 GitHub 三个根域 ───────────────────────────────────────
    {
        eq('G1 域名清单 12 条', Object.keys(T.HOST_RULES).length, 12);
        eq('G1 必需组 6 条', T.REQUIRED_HOSTS.length, 6);
        let allOk = true;
        for (const h of Object.keys(T.HOST_RULES))
            if (!R.hostMatchesG1(h)) allOk = false;
        check('G1 全部域名满足只加速 GitHub', allOk && R.allRulesG1());
        check('G1 非 GitHub 域被拒（evil.com）', R.hostMatchesG1('evil.com') === false);
        check('G1 伪装后缀被拒（notgithub.com）', R.hostMatchesG1('notgithub.com') === false);
        check('G1 子域放行（x.github.com）', R.hostMatchesG1('x.github.com') === true);
        check('G1 github.com.evil.com 被拒', R.hostMatchesG1('github.com.evil.com') === false);
    }

    // ── G2 / G5：无第三方二进制、无 steam 符号、GPL 隔离 ──────────────────
    {
        const files = readdirSync(LIB).filter((f) => f.endsWith('.js'));
        let steamHits = 0;
        for (const f of files) {
            const src = readFileSync(join(LIB, f), 'utf8');
            if (/SteamTools|Steam\+\+|steampp/i.test(src)) steamHits += 1;
        }
        eq('G2 包内无 SteamTools/Steam++/steampp 符号', steamHits, 0);
        const pkgJson = JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8'));
        eq('G5 插件包许可 MIT', pkgJson.license, 'MIT');
        // 主仓保持单一 MIT
        const lic = readFileSync(join(ROOT, 'LICENSE'), 'utf8');
        check('G5 主仓 LICENSE 仍为 MIT（未污染）', /^MIT License/m.test(lic));
        // §21.7 CI：主仓代码不得引用其符号
        try {
            execFileSync('grep', ['-rn', '-E', 'steampp|SteamTools|Steam\\+\\+', '--include=*.ts', '--include=*.dart', 'lib/'], { cwd: ROOT, stdio: 'pipe' });
            check('G5 主仓 lib/ 源码零 steam 符号引用', false, '发现引用');
        } catch (e) {
            // grep 退出码 1 = 无匹配，正是期望
            check('G5 主仓 lib/ 源码零 steam 符号引用', e.status === 1, `grep 退出码 ${e.status}`);
        }
    }

    // ── G4：插件不含任何 UI ─────────────────────────────────────────────
    {
        const entries = readdirSync(PKG);
        check('G4 无 ui/ 目录', !entries.includes('ui'));
        check('G4 无 locale/ 目录', !entries.includes('locale'));
        let dart = 0;
        const walk = (d) => {
            for (const name of readdirSync(d, { withFileTypes: true })) {
                const p = join(d, name.name);
                if (name.isDirectory()) walk(p);
                else if (name.name.endsWith('.dart')) dart += 1;
            }
        };
        walk(PKG);
        eq('G4 包内无 *.dart 文件', dart, 0);
    }

    // ── settings 默认值 + 非法回退计数 ───────────────────────────────────
    {
        const { settings, fallbacks } = S.normalizeSettings({});
        eq('设置·默认值全齐', settings, {
            enabled: false, backend: 'relay', mode: 'system-proxy', port: 0,
            rules: { gist: true, static: true, avatars: true, media: true },
            autoFallback: true, healthIntervalMs: 60000, embeddedConsent: false, tokenRef: null,
        });
        eq('设置·空配置零回退', fallbacks, 0);
        const bad = S.normalizeSettings({ backend: 'xxx', mode: 'yyy', port: -5, healthIntervalMs: 0 });
        eq('设置·非法 backend 回退 relay', bad.settings.backend, 'relay');
        eq('设置·非法 mode 回退 system-proxy', bad.settings.mode, 'system-proxy');
        check('设置·非法值累计回退计数>0', bad.fallbacks >= 4, `fallbacks=${bad.fallbacks}`);
    }

    // ── 活动规则：必需组永不可关 ─────────────────────────────────────────
    {
        const allOn = R.activeHosts({ gist: true, static: true, avatars: true, media: true });
        eq('规则·全开 12 条', allOn.length, 12);
        const allOff = R.activeHosts({ gist: false, static: false, avatars: false, media: false });
        eq('规则·全关仍保留必需组 6 条', allOff.length, 6);
        check('规则·全关仍含 github.com', allOff.includes('github.com'));
        check('规则·全关不含 gist', !allOff.includes('gist.githubusercontent.com'));
    }

    // ── 服务：caps 全 false（端点未实装）+ probe/start fail-closed ─────────
    {
        const { settings } = S.normalizeSettings({});
        const svc = new GhAccelService({ settings, log });
        eq('caps·端点未实装三档全 false', svc.caps(), { relay: false, embedded: false, external: false });
        const probe = await A.makeBackend('relay').probe();
        eq('probe·relay → endpoint-unverified', probe, { ok: false, reason: 'endpoint-unverified' });
        const s1 = await svc.start({ backend: 'relay' });
        eq('start·relay → endpoint-unverified', s1, { ok: false, reason: 'endpoint-unverified' });
        const s2 = await svc.start({ backend: 'embedded' });
        eq('start·embedded 无同意 → consent-required', s2, { ok: false, reason: 'consent-required' });
        const s3 = await svc.start({ backend: 'external' });
        eq('start·external 未检测 → external-not-detected', s3, { ok: false, reason: 'external-not-detected' });
    }

    // ── plan：权限/证书/下载/端口 ────────────────────────────────────────
    {
        const { settings } = S.normalizeSettings({});
        const svc = new GhAccelService({ settings, log });
        const hostPlan = svc.plan({ backend: 'relay', mode: 'hosts' });
        check('plan·hosts 需管理员', hostPlan.needsPrivilege === true);
        check('plan·hosts 需证书', hostPlan.needsCert === true);
        eq('plan·hosts 端口 443', hostPlan.port, 443);
        const proxyPlan = svc.plan({ backend: 'relay', mode: 'system-proxy' });
        check('plan·system-proxy 不需管理员', proxyPlan.needsPrivilege === false);
        check('plan·system-proxy 不需证书', proxyPlan.needsCert === false);
        eq('plan·system-proxy 端口 null', proxyPlan.port, null);
        const embPlan = svc.plan({ backend: 'embedded', mode: 'system-proxy' });
        check('plan·embedded 无同意需下载', embPlan.needsDownload === true);
    }

    // ── verify：12 行、via=direct、含必需域 ────────────────────────────
    {
        const { settings } = S.normalizeSettings({});
        const svc = new GhAccelService({ settings, log });
        const rows = await svc.verify();
        eq('verify·12 行', rows.length, 12);
        check('verify·via 全 direct', rows.every((r) => r.via === 'direct'));
        check('verify·含 github.com 与 api.github.com', rows.some((r) => r.host === 'github.com') && rows.some((r) => r.host === 'api.github.com'));
    }

    // ── status 形状 & 关闭回 off ────────────────────────────────────────
    {
        const { settings } = S.normalizeSettings({});
        const svc = new GhAccelService({ settings, log });
        const st = svc.status();
        for (const k of ['enabled', 'backend', 'mode', 'running', 'port', 'certTrusted', 'rules', 'since'])
            check(`status·含 ${k}`, Object.prototype.hasOwnProperty.call(st, k));
        eq('status·出厂 enabled=false', st.enabled, false);
        await svc.start({ backend: 'relay' });
        await svc.stop();
        eq('stop·回 off', svc.status().mode, 'off');
    }

    // ── 装配注册检查 ───────────────────────────────────────────────────
    {
        const patch = readFileSync(join(ROOT, 'plugin-profile', 'cordis.patch.yml'), 'utf8');
        check('cordis.patch.yml 已注册 ondra-gh-accel', /id: ondra-gh-accel[\s\S]{0,120}name: '@ondra\/cordis-plugin-ondra-gh-accel'/.test(patch));
        const seed = readFileSync(join(ROOT, 'plugin-profile', 'package.json'), 'utf8');
        check('种子清单已含 ondra-gh-accel', seed.includes('@ondra/cordis-plugin-ondra-gh-accel'));
    }
} catch (error) {
    fails.push(`门禁异常：${error instanceof Error ? error.stack ?? error.message : String(error)}`);
}

if (fails.length > 0) {
    console.error(`FAIL §21 GitHub 加速 ondra-gh-accel（${fails.length} 项不合规 / ${ok} 项通过）`);
    for (const line of fails) console.error(`  · ${line}`);
    process.exit(1);
}
console.log(`OK §21 GitHub 加速 ondra-gh-accel 门禁通过（${ok} 项断言：G1 只加速 GitHub · G2/G5 无二进制无符号 GPL 隔离 · G4 无 UI · 设置默认/回退 · 必需组不可关 · caps 置灰 · start fail-closed · plan 权限/证书/下载 · verify 12 行 direct · status/stop）`);
