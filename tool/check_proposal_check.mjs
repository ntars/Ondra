#!/usr/bin/env node
/**
 * 提案三校验与丢弃纪律门禁（手册 §6.3.8 硬规则 2 / 3 / 4）。
 *
 * > 2. 落地必须校验 `summary_hash`、`snapshot_checksum`、`schema_version`，任一不符
 * >    拒绝并告警。
 * > 3. 校验失败直接丢弃，不重试、不退回，写 `audit_log`（`proposal_id` / 原因 /
 * >    字段名 / 来源 / 时间 / 原提案摘要 ≤200 字 / 处置=discard）。
 * > 4. 校验失败不进入保护锁状态机，不设 `rejected` 状态。
 *
 * ## 这条门禁要证明的是"拒绝得干净"
 *
 * 校验本身容易写：三个字符串比一比。难的是**拒绝之后的行为**——人在面对校验失败时
 * 有三种自然的错误反应，三种都被手册点名禁止：
 *
 * - **重试**（"网络抖了一下吧"）：哈希对不上不是抖动，重试只是用同一份内容再撞一次；
 * - **退回**（"打回给提案者改"）：把一个自动可判的问题推回给人；
 * - **标 `rejected` 等人工处理**：让它出现在列表、统计、"待处理"里。
 *
 * 所以断言分成两组：三校验能不能分别独立地抓住，以及拒绝后**四个都不许**。
 *
 * 用法：node tool/check_proposal_check.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const mod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/proposal-check.js`);
const { REQUIRED_CHECKS, SCHEMA_VERSION, DISPOSAL, SUMMARY_LIMIT, hashOf, checkProposal, discardRecord, afterFailure, afterPass } =
    mod;

const fail = [];
const ok = [];

const SUMMARY = '用户说周三要交稿';
const SNAP = 'a'.repeat(64);
const goodProposal = () => ({
    proposal_id: 'P-001',
    summary: SUMMARY,
    summary_hash: hashOf(SUMMARY),
    snapshot_checksum: SNAP,
    schema_version: '1',
    source: 'agent',
});
const goodContext = () => ({ summary: SUMMARY, snapshotChecksum: SNAP, schemaVersion: '1' });

// ── 1. 三个字段与手册一致 ───────────────────────────────────────────────
const EXPECTED = ['summary_hash', 'snapshot_checksum', 'schema_version'];
if (REQUIRED_CHECKS.join(',') === EXPECTED.join(','))
    ok.push(`三校验字段与手册一致：${REQUIRED_CHECKS.join(' / ')}`);
else
    fail.push(`三校验字段不对：${JSON.stringify(REQUIRED_CHECKS)}`);

if (DISPOSAL === 'discard')
    ok.push('处置动作是 `discard`');
else
    fail.push(`处置动作是 ${DISPOSAL}`);

// ── 2. 健康提案必须通过 ─────────────────────────────────────────────────
if (checkProposal(goodProposal(), goodContext()).ok === true)
    ok.push('健康提案通过（不误拒）');
else
    fail.push(`健康提案被拒：${JSON.stringify(checkProposal(goodProposal(), goodContext()).failures)}`);

// ── 3. 三校验各自独立能抓住 ─────────────────────────────────────────────
//
// 每项都单独断言：如果哪天有人把三项写成"任一项不同就报同一个错"，这里会失败，
// 因为断言要求 failure.field 精确等于被改的那一项。
const cases = [
    ['summary_hash', () => ({ ...goodProposal(), summary_hash: hashOf('别的话') })],
    ['snapshot_checksum', () => ({ ...goodProposal(), snapshot_checksum: 'b'.repeat(64) })],
    ['schema_version', () => ({ ...goodProposal(), schema_version: '2' })],
];
let isolated = 0;
for (const [field, make] of cases) {
    const result = checkProposal(make(), goodContext());
    const fields = result.failures.map(item => item.field);
    if (result.ok === false && fields.length === 1 && fields[0] === field)
        isolated += 1;
    else
        fail.push(`${field} 不符时没有精确报出这一项（实际报：${JSON.stringify(fields)}）`);
}
if (isolated === cases.length)
    ok.push(`三校验各自独立生效（${isolated}/${cases.length}，每次只报被改的那一项）`);

// 三项同时不符要三项都报，不能短路到第一项
const allBad = checkProposal({}, goodContext());
if (allBad.failures.length === 3)
    ok.push('三项同时缺失时三项都报（不短路）');
else
    fail.push(`只报了 ${allBad.failures.length} 项，应 3 项`);

// 每个 failure 都要带具体原因，不能只有字段名
if (allBad.failures.every(item => typeof item.reason === 'string' && item.reason.length > 4))
    ok.push('每条失败都带具体原因（不是只有字段名）');
else
    fail.push('有失败项没有具体原因');

// ── 4. 拿不到当前快照时要拒，不能当"通过" ───────────────────────────────
//
// 这是最容易写错的一段：`actualSum === ''` 时不比较就放过。库的校验和拿不到，
// 等价于无法确认库还是提案针对的那个。
const noCtxSum = checkProposal(goodProposal(), { summary: SUMMARY, schemaVersion: '1' });
/*
 * 只查 `field === 'snapshot_checksum'` 抓不住这种破坏：把「拿不到」那一支删掉以后，
 * 后面的 `declaredSum !== actualSum` 仍会报同一个字段名，断言照样通过。所以必须
 * 断言**原因文本**——「拿不到」和「快照已变」是两件事，处置一样，可诊断性不同：
 * 前者是环境问题，后者是并发问题，混成一句会把人引到错的方向排查。
 */
const noCtxSumIssue = noCtxSum.failures.find(item => item.field === 'snapshot_checksum');
if (noCtxSum.ok === false && /拿不到/.test(noCtxSumIssue?.reason ?? ''))
    ok.push('落地时拿不到当前快照校验和 → 拒绝，且原因是「拿不到」而非「已变」');
else
    fail.push(`拿不到快照时的报错不对：${JSON.stringify(noCtxSumIssue)}`);

// ── 5. schema_version 用严格相等，不按数字比 ────────────────────────────
//
// 版本号一旦按数字处理，`'1.0'`、`'01'`、`1` 会互相"相等"，而它们对字段含义的
// 承诺并不一样。
const looseVersion = checkProposal({ ...goodProposal(), schema_version: 1 }, goodContext());
if (looseVersion.ok === false)
    ok.push('`schema_version: 1`（数字）与 `"1"`（字符串）不等价，被拒');
else
    fail.push('数字 1 与字符串 "1" 被当成相等');

// ── 6. 审计记录必须七字段齐全 ───────────────────────────────────────────
const bad = checkProposal({ ...goodProposal(), schema_version: '2' }, goodContext());
const record = discardRecord(goodProposal(), bad.failures, { source: 'agent', now: 1700000000000 });
const SEVEN = ['proposal_id', 'reason', 'field', 'source', 'at', 'summary', 'disposal'];
const missingFields = SEVEN.filter(key => !(key in record));
if (missingFields.length === 0)
    ok.push(`审计记录七字段齐全：${SEVEN.join(' / ')}`);
else
    fail.push(`审计记录缺字段：${missingFields.join(',')}`);

if (record.proposal_id === 'P-001' && record.source === 'agent')
    ok.push('审计记录带提案 id 与来源');
else
    fail.push('审计记录缺提案 id 或来源');

if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(record.at))
    ok.push(`审计记录时间戳是 ISO 8601：${record.at}`);
else
    fail.push(`时间戳不合格：${record.at}`);

if (record.disposal === 'discard')
    ok.push('审计记录处置=discard');
else
    fail.push(`审计记录处置是 ${record.disposal}`);

if (/schema_version/.test(record.reason) && /schema_version/.test(record.field))
    ok.push('审计记录写明是哪个字段、什么原因');
else
    fail.push('审计记录没写清字段或原因');

// ── 7. 原提案摘要 ≤200 字 ───────────────────────────────────────────────
const longText = '长'.repeat(1000);
const longRecord = discardRecord(
    { proposal_id: 'P-2', summary: longText },
    allBad.failures,
    { source: 'agent' },
);
const body = longRecord.summary.replace(/…$/, '');
if (Array.from(body).length <= SUMMARY_LIMIT && longRecord.summary.length > 0)
    ok.push(`长摘要被截到 ≤${SUMMARY_LIMIT} 字（审计日志本身也会增长）`);
else
    fail.push(`长摘要没截断：${Array.from(body).length} 字`);

// 短摘要不能被无谓截断
if (record.summary === SUMMARY)
    ok.push('短摘要原样保留');
else
    fail.push(`短摘要被改了：${JSON.stringify(record.summary)}`);

// ── 8. 规则 3 与规则 4：拒绝之后四个都不许 ─────────────────────────────
const after = afterFailure();
const forbidden = [
    ['retry', '重试'],
    ['returnToAuthor', '退回给提案者'],
    ['enterLock', '进入保护锁状态机'],
    ['setRejected', '设 rejected 状态'],
];
let violations = 0;
for (const [key, label] of forbidden) {
    if (after[key] !== false) {
        violations += 1;
        fail.push(`校验失败后允许「${label}」——手册明令禁止`);
    }
}
if (violations === 0)
    ok.push(`校验失败后：不许重试、不许退回、不进保护锁、不设 rejected（四项全否）`);

if (after.audit === true)
    ok.push('校验失败后必须写审计');
else
    fail.push('校验失败后不写审计');

// 通过时反过来：要落地、要进锁、仍不设 rejected
const pass = afterPass();
if (pass.land === true && pass.enterLock === true)
    ok.push('校验通过时落地并进保护锁');
else
    fail.push('校验通过时没有落地或没有进锁');

if (pass.setRejected === false && after.setRejected === false)
    ok.push('两种结果都不设 rejected（这个状态根本不该存在）');
else
    fail.push('某种结果设了 rejected');

// ── 9. 返回值是常量，不随输入变化 ───────────────────────────────────────
//
// `afterFailure()` 写成一个函数而不是靠注释约定，就是为了不让人在它里面
// 加"要不要重试一下"的判断。连续调两次必须完全一样。
const a1 = JSON.stringify(afterFailure());
const a2 = JSON.stringify(afterFailure());
if (a1 === a2)
    ok.push('处置纪律是常量（连续调用结果一致）');
else
    fail.push('处置纪律随调用变化');

// ── 10. 模块不导出任何重试/退回入口 ─────────────────────────────────────
const badExports = Object.keys(mod).filter(name => /^(retry|requeue|resubmit|returnTo|reject)/i.test(name));
if (badExports.length === 0)
    ok.push('模块不导出重试/退回/标 rejected 的入口（禁止不是靠自觉）');
else
    fail.push(`模块导出了这些入口：${badExports.join(',')}`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 提案三校验：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 提案三校验门禁通过（${ok.length} 项断言）`);
process.exit(0);
