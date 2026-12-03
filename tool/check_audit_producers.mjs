#!/usr/bin/env node
/**
 * 三动作审计生产者门禁（手册 §6.3.11）。
 *
 * > §6.3.11 覆盖的八类动作（写日志时用它校验，避免拼错导致「覆盖了但没记」）。
 *
 * ## 这条门禁防的是「覆盖了但没记」
 *
 * `AUDIT_ACTIONS` 里有九个动作名，但清单只保证**写日志时不会拼错**，不保证真有人
 * 写。`grant-change` / `export-delete` / `proposal-reject` 三个动作以前只出现在清单里，
 * 全仓没有一处产生它们——这三类事情真的发生了，日志里什么都不会留下，而读日志的
 * 人会以为「没发生」。
 *
 * 所以断言分两层：
 *
 * 1. **有生产者**：每个动作都要有一个能生成完整记录的导出函数；
 * 2. **缺关键字段时必须抛**：一条缺字段的日志比不写更糟——它看起来写了。
 *
 * 第 2 层是这条门禁的重点。只查第 1 层的话，一个 `export function auditX() {}` 就能
 * 通过，产出的记录里 `detail`、`before_hash` 全是空。
 *
 * 用法：node tool/check_audit_producers.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const prodMod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/audit-producers.js`);
const auditMod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/audit.js`);
const { auditGrantChange, auditExportDelete, auditProposalReject, PRODUCERS } = prodMod;
const { AUDIT_ACTIONS, AUDIT_FIELDS } = auditMod;

const fail = [];
const ok = [];

const THREE = ['grant-change', 'export-delete', 'proposal-reject'];

// ── 1. 三个动作都在清单里 ───────────────────────────────────────────────
const missingFromList = THREE.filter(action => !AUDIT_ACTIONS.includes(action));
if (missingFromList.length === 0)
    ok.push(`三个动作都在 §6.3.11 清单里（清单共 ${AUDIT_ACTIONS.length} 个）`);
else
    fail.push(`这些动作不在清单里：${missingFromList.join(',')}`);

// ── 2. 三个动作都有生产者 ───────────────────────────────────────────────
const missingProducer = THREE.filter(action => typeof PRODUCERS[action] !== 'function');
if (missingProducer.length === 0)
    ok.push('三个动作各有生产者函数');
else
    fail.push(`这些动作没有生产者：${missingProducer.join(',')}`);

// ── 3. 产出的记录字段齐全 ───────────────────────────────────────────────
const cases = [
    ['grant-change', () => auditGrantChange({ actor: 'owner', target: 'user-A', from: 'read', to: 'write', reason: '工单#42', ts: 1700000000000 })],
    ['export-delete', () => auditExportDelete({ actor: 'owner', target: 'ondra.db', count: 120, exportedTo: '/tmp/backup.zip', exportedHash: 'abc123', ts: 1700000000001 })],
    ['proposal-reject', () => auditProposalReject({ actor: 'owner', proposalId: 'P-9', reason: '不值得长期记', field: 'summary_hash', ts: 1700000000002 })],
];
let complete = 0;
for (const [action, make] of cases) {
    const entry = make();
    const missing = AUDIT_FIELDS.filter(key => !(key in entry));
    if (missing.length === 0 && entry.action === action)
        complete += 1;
    else
        fail.push(`${action} 的记录缺字段 ${missing.join(',')} 或动作名不对（${entry.action}）`);
}
if (complete === cases.length)
    ok.push(`三者的记录字段齐全（${AUDIT_FIELDS.join(' / ')}）`);

// ── 4. detail 必须写清"变更本身"，不能只有动作名 ────────────────────────
//
// 一条 `detail` 为空的 grant-change，事后只能知道"某人的权限变了"，变的是什么
// 无从判断。这正是「覆盖了但没记」的形态：日志里有行，信息量为零。
if (/read → write/.test(auditGrantChange({ target: 'u', from: 'read', to: 'write' }).detail))
    ok.push('grant-change 写明从什么变成什么');
else
    fail.push('grant-change 的 detail 没写变更内容');

if (/工单#42/.test(auditGrantChange({ target: 'u', to: 'write', reason: '工单#42' }).detail))
    ok.push('grant-change 记下变更依据（工单/审批单）');
else
    fail.push('grant-change 没记变更依据');

// 没有"变更前"时给明确记号，不能空着——空着和"没这个字段"分不出来
if (/（无）/.test(auditGrantChange({ target: 'u', to: 'write' }).detail))
    ok.push('grant-change 无变更前时写「（无）」而不是留空');
else
    fail.push('grant-change 无变更前时留空了');

// ── 5. export-delete 必须导出与删除同条 ─────────────────────────────────
//
// 分开记的话，事后看到一条 export、一条 node-delete，无法确认那次删除是不是
// "导完才删"，还是被删之后恰好导过一次。
const exp = auditExportDelete({ target: 'ondra.db', count: 120, exportedTo: '/tmp/b.zip' });
if (/导出 120 条/.test(exp.detail) && /随后删除/.test(exp.detail))
    ok.push('export-delete 把「导出多少条」与「随后删除」记在同一条里');
else
    fail.push(`export-delete 没把导出与删除合在一条：${exp.detail}`);

if (exp.before_hash !== null && exp.after_hash !== null)
    ok.push('export-delete 保留了导出内容指纹（不记正文）');
else
    fail.push('export-delete 没有内容指纹');

// ── 6. proposal-reject 与 discard 要分得开 ──────────────────────────────
//
// `discard` 是校验失败（内容坏了），`proposal-reject` 是人为否决（内容没坏但不该记）。
// 混在一起的话，「为什么这条没进记忆」会得到错的答案。
const rej = auditProposalReject({ proposalId: 'P-9', reason: '不值得长期记' });
if (rej.action === 'proposal-reject' && !/discard/.test(rej.detail))
    ok.push('proposal-reject 与校验失败的 discard 是不同动作');
else
    fail.push('proposal-reject 和 discard 混在一起了');

if (rej.target === 'P-9')
    ok.push('proposal-reject 的 target 是提案 id（可按 id 追）');
else
    fail.push(`proposal-reject 的 target 不是提案 id：${rej.target}`);

// ── 7. 缺关键字段必须抛，不能产出一条"看起来写了"的空日志 ───────────────
const mustThrow = [
    ['grant-change 缺 to', () => auditGrantChange({ target: 'u', from: 'read', to: '' })],
    ['grant-change 缺 to（undefined）', () => auditGrantChange({ target: 'u' })],
    ['export-delete 缺 exportedTo', () => auditExportDelete({ target: 'db', count: 3, exportedTo: '' })],
    ['export-delete 缺 exportedTo（undefined）', () => auditExportDelete({ target: 'db', count: 3 })],
    ['proposal-reject 缺 proposalId', () => auditProposalReject({ proposalId: '', reason: 'x' })],
    ['proposal-reject 缺 reason', () => auditProposalReject({ proposalId: 'P', reason: '' })],
];
let threw = 0;
for (const [name, fn] of mustThrow) {
    let raised = false;
    try {
        fn();
    }
    catch {
        raised = true;
    }
    if (raised)
        threw += 1;
    else
        fail.push(`${name}：没有抛错，产出了一条空日志`);
}
if (threw === mustThrow.length)
    ok.push(`缺关键字段时全部抛错（${threw}/${mustThrow.length}）`);

// ── 8. 动作名拼错要当场抛 ───────────────────────────────────────────────
//
// 清单存在的意义就是拦住拼错。拼错的动作名写进去等于没写：按动作名查日志时
// 永远查不到，而且没有任何报错。
const fs = await import('node:fs');
const source = fs.readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/audit-producers.js`, 'utf8');
if (/assertAction\(/.test(source) && /AUDIT_ACTIONS\.includes/.test(source))
    ok.push('动作名经 `assertAction` 校验后才写入');
else
    fail.push('动作名没有经过清单校验，拼错也不会报错');

// ── 9. 产出的记录能被 appendAudit 接受 ──────────────────────────────────
//
// 生产者产出的形状必须与写日志那一侧对得上。对不上时 appendAudit 不会报错，
// 只会写出一行字段缺失的 JSON——又是"看起来写了"。
const entry = cases[0][1]();
const keys = Object.keys(entry).sort();
const expectedKeys = [...AUDIT_FIELDS].sort();
if (keys.join(',') === expectedKeys.join(','))
    ok.push('产出记录字段集合与 AUDIT_FIELDS 完全一致（无多余、无缺失）');
else
    fail.push(`字段集合不一致：产出 ${keys.join(',')}，应为 ${expectedKeys.join(',')}`);

// ── 10. 生产者对照表覆盖三个动作 ────────────────────────────────────────
if (Object.keys(PRODUCERS).sort().join(',') === [...THREE].sort().join(','))
    ok.push('PRODUCERS 对照表恰好覆盖三个动作（门禁不必靠 grep 数）');
else
    fail.push(`PRODUCERS 覆盖不对：${Object.keys(PRODUCERS).join(',')}`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 审计生产者：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 审计生产者门禁通过（${ok.length} 项断言）`);
process.exit(0);
