#!/usr/bin/env node
/**
 * P1 装配侧清理门禁（手册 §17.4.3 / §17.9 / R-12 幂等，Dart 侧由别的代理负责）。
 *
 * ## 一次性清理的接线位置：宿主启动时调用同一个函数
 *
 * 本仓没有可写用户资料的通道，所以这里只导出纯函数 `stripManagedBlock(text)`：
 * 它按「BEGIN / END ONDRA APP-MANAGED MODEL」标记块整段删除，块外的字节一个不动。
 * 用户老资料里的残留由宿主启动时清理，接在：
 *
 *   lib/app/runtime_seed_io.dart :: seedRuntimeProfile()
 *     - 「已有 profile」分支：`_fillMissing(...)` / `_upgradeOwnedFiles(...)` 之后、
 *       `.ondra-seed.json` 更新之前，读 `$target/cordis.patch.yml`，
 *       以与本文件相同的语义跑 stripManagedBlock；仅当结果与原字节不同才写回。
 *       `cordis.patch.yml` 属 `_userOwnedProfileFiles`，本来就不进应用所有快照，
 *       所以清理不会和升级覆盖互相打架。
 *     - 首次铺设分支（`_copyTree(...)` 之后）也调用一次；新种子里没有该段，
 *       是恒等变换，不会误伤用户新建的配置。
 *
 * 备份：/tmp/ondra-p1-backup/before-192637.tgz（改前现场）。
 * P2 换 magpie 自动端口 / 删网关时，本门禁中「P1 初值」两条断言要随那批一起改。
 *
 * 用法：node tool/check_legacy_model_cleanup.mjs
 */
import { readFileSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const PATCH = `${ROOT}/plugin-profile/cordis.patch.yml`;

const BEGIN_RE = /^#\s*BEGIN\s+ONDRA\s+APP-MANAGED\s+MODEL(?:\s+(v\d+))?\s*$/;
const END_RE = /^#\s*END\s+ONDRA\s+APP-MANAGED\s+MODEL(?:\s+(v\d+))?\s*$/;
// 保留行尾：\r\n、\n、末行无换行都能原样拼回去。
const LINE_RE = /[^\n]*\n|[^\n]+$/g;

/**
 * 删掉所有完整成对的 APP-MANAGED MODEL 标记块（含两个标记行）。
 * 规则：BEGIN/END 版本必须一致且 END 在后；残缺、倒序、版本不符、缩进标记
 * 一律原样保留；重复调用结果不变（R-12）。不修改输入，不碰块外任何字节。
 */
export function stripManagedBlock(text) {
    if (typeof text !== 'string')
        throw new TypeError('stripManagedBlock 只接受字符串');
    const lines = text.match(LINE_RE) ?? [];
    const out = [];
    let pending = null; // { begin, version, body }
    for (const line of lines) {
        const raw = line.replace(/\r?\n$/, '').replace(/^\uFEFF/, '');
        const begin = BEGIN_RE.exec(raw);
        if (begin) {
            // 前一个 BEGIN 没等到合法 END：连同已攒的内容原样吐回去，再开一段。
            if (pending) out.push(pending.begin, ...pending.body);
            pending = { begin: line, version: begin[1] ?? '', body: [] };
            continue;
        }
        const end = END_RE.exec(raw);
        if (end && pending && (end[1] ?? '') === pending.version) {
            pending = null; // 整段删除
            continue;
        }
        if (pending) pending.body.push(line);
        else out.push(line);
    }
    if (pending) out.push(pending.begin, ...pending.body); // 残缺标记不误删
    return out.join('');
}

// 作为库导入时只暴露 stripManagedBlock（宿主接线用），只有直接执行才跑门禁。
const isMain = process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
if (isMain) {
const fail = [];
const ok = [];
function check(name, condition, detail) {
    if (condition) ok.push(name);
    else fail.push(`${name}${detail ? ` —— ${detail}` : ''}`);
}

// ── 纯函数：标记块清理 ───────────────────────────────────────────────
const BEGIN = '# BEGIN ONDRA APP-MANAGED MODEL v1';
const END = '# END ONDRA APP-MANAGED MODEL v1';
const JSON_LINES = [
    '- {"id":"llm-magpie","config":{"providers":{"magpie":{}}}',
    '- {"id":"ondra-llm-gateway","config":{"sources":[]}}',
];
const before = '# 用户自己的前置配置\n- id: keep-me\n';
const after = '# 用户自己的后置配置\n- id: keep-me-too\n';
const withBlock = `${before}${BEGIN}\n${JSON_LINES.join('\n')}\n${END}\n${after}`;
const stripped = stripManagedBlock(withBlock);

check(
    '有标记块 → 标记与两条 JSON 覆盖行删净',
    !stripped.includes(BEGIN) && !stripped.includes(END) &&
        JSON_LINES.every(line => !stripped.includes(line)),
    `清理结果：${JSON.stringify(stripped)}`,
);
check('无标记块 → 原文逐字节不变', stripManagedBlock(after) === after);
check('幂等：两次调用结果相同', stripManagedBlock(stripped) === stripped);
check(
    '标记块前后内容完整保留',
    stripped === before + after,
    `期望 ${JSON.stringify(before + after)}，实际 ${JSON.stringify(stripped)}`,
);
check(
    '残缺标记不误删：只有 BEGIN',
    stripManagedBlock(`${before}${BEGIN}\n${JSON_LINES[0]}\n${after}`) ===
        `${before}${BEGIN}\n${JSON_LINES[0]}\n${after}`,
);
check(
    '残缺标记不误删：只有 END',
    stripManagedBlock(`${before}${END}\n${after}`) === `${before}${END}\n${after}`,
);
check(
    '残缺标记不误删：END 在 BEGIN 之前',
    stripManagedBlock(`${before}${END}\n${JSON_LINES[0]}\n${BEGIN}\n${after}`) ===
        `${before}${END}\n${JSON_LINES[0]}\n${BEGIN}\n${after}`,
);
check(
    '残缺标记不误删：版本不一致（v1 / v2）',
    stripManagedBlock(`${before}${BEGIN}\n${JSON_LINES[0]}\n# END ONDRA APP-MANAGED MODEL v2\n${after}`) ===
        `${before}${BEGIN}\n${JSON_LINES[0]}\n# END ONDRA APP-MANAGED MODEL v2\n${after}`,
);
check(
    '缩进的标记不算受管块（与 Dart 写入方口径一致）',
    stripManagedBlock(`  ${BEGIN}\nx\n  ${END}\n`) === `  ${BEGIN}\nx\n  ${END}\n`,
);
check(
    'CRLF 与末行无换行：整段删净且行尾原样',
    stripManagedBlock(`${before.replace(/\n/g, '\r\n')}${BEGIN}\r\nx\r\n${END}\r\n${after.replace(/\n/g, '\r\n')}`) ===
        before.replace(/\n/g, '\r\n') + after.replace(/\n/g, '\r\n') &&
    stripManagedBlock(`${before}${BEGIN}\n${JSON_LINES[0]}\n${END}`) === before,
);
check(
    '多段标记块全部删除，块间普通内容保留',
    stripManagedBlock(`${before}${BEGIN}\na\n${END}\n${JSON_LINES[0]}\n${BEGIN}\nb\n${END}\n${after}`) ===
        `${before}${JSON_LINES[0]}\n${after}`,
);
check('空串 / 无标记单行 → 原样', stripManagedBlock('') === '' && stripManagedBlock('plain') === 'plain');

// ── 装配侧：cordis.patch.yml ────────────────────────────────────────
const patch = readFileSync(PATCH, 'utf8');
check('patch 里没有 BEGIN ONDRA APP-MANAGED MODEL', !patch.includes('BEGIN ONDRA APP-MANAGED MODEL'));
check('patch 里没有 END ONDRA APP-MANAGED MODEL', !patch.includes('END ONDRA APP-MANAGED MODEL'));
check(
    'patch 里没有 ondra-ui-magpie / local-qwen 的 modelPolicy',
    !/provider:\s*(?:ondra-ui-magpie|local-qwen)\b/.test(patch),
);

const lines = patch.split(/\r?\n/);
const secStart = lines.findIndex(line => /^\s*-\s+id:\s*compaction-basic\s*$/.test(line));
let secEnd = lines.length;
if (secStart >= 0) {
    for (let i = secStart + 1; i < lines.length; i++) {
        if (/^\s*-\s+id:/.test(lines[i])) { secEnd = i; break; }
    }
}
const section = secStart < 0 ? [] : lines.slice(secStart, secEnd);
const policiesIdx = section.findIndex(line => /^\s*modelPolicies:\s*$/.test(line));
const providers = section
    .map(line => /^\s*-\s+provider:\s*(\S+)/.exec(line)?.[1])
    .filter(Boolean);
const thresholds = section
    .map(line => /^\s*(thresholdRatio|headroomTokens):\s*(\S+)/.exec(line))
    .filter(Boolean);

check('compaction-basic 段存在且有 modelPolicies', secStart >= 0 && policiesIdx >= 0);
check('modelPolicies 恰好一条', providers.length === 1, `实际 ${providers.length} 条：${providers.join(' / ')}`);
check('唯一一条 modelPolicy 是 magpie', providers.length === 1 && providers[0] === 'magpie', `实际 ${providers.join(' / ')}`);
check(
    'config 层 thresholdRatio 原值 0.8',
    policiesIdx > 0 && section.slice(0, policiesIdx).some(line => /^\s*thresholdRatio:\s*0\.8\s*$/.test(line)),
);
check(
    'config 层 headroomTokens 原值 65536',
    policiesIdx > 0 && section.slice(0, policiesIdx).some(line => /^\s*headroomTokens:\s*65536\s*$/.test(line)),
);
check(
    'policy 层 thresholdRatio 原值 0.8',
    policiesIdx >= 0 && section.slice(policiesIdx + 1).some(line => /^\s*thresholdRatio:\s*0\.8\s*$/.test(line)),
);
check(
    'policy 层 headroomTokens 原值 65536',
    policiesIdx >= 0 && section.slice(policiesIdx + 1).some(line => /^\s*headroomTokens:\s*65536\s*$/.test(line)),
);
check(
    '阈值字段无漂移：2 条 thresholdRatio 都是 0.8',
    thresholds.filter(([, key]) => key === 'thresholdRatio').length === 2 &&
        thresholds.filter(([, key, value]) => key === 'thresholdRatio' && value === '0.8').length === 2,
    `实际 ${JSON.stringify(thresholds)}`,
);
check(
    '阈值字段无漂移：2 条 headroomTokens 都是 65536',
    thresholds.filter(([, key]) => key === 'headroomTokens').length === 2 &&
        thresholds.filter(([, key, value]) => key === 'headroomTokens' && value === '65536').length === 2,
    `实际 ${JSON.stringify(thresholds)}`,
);
check('P1 保留 llm-magpie 段', /^\s*- id:\s*llm-magpie\s*$/m.test(patch));
check(
    'P1 初值未动：baseURL 仍是 http://127.0.0.1:3425/v1（P2 才改）',
    patch.includes('baseURL: http://127.0.0.1:3425/v1'),
);

if (fail.length > 0) {
    console.error(`FAIL P1 装配清理门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail) console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK P1 装配清理门禁通过（${ok.length} 项断言：纯函数 ${12} 项 / 装配侧 ${ok.length - 12} 项）`);
for (const line of ok) console.log(`  · ${line}`);
process.exit(0);
}
