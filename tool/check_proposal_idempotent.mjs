#!/usr/bin/env node
/**
 * 提案幂等键与快照只读门禁（手册 §6.3.8 硬规则 1 / 5）。
 *
 * > 1. 提案必须带幂等键 `proposal_id`，同 ID 重复提交只落地一次。
 * > 5. 快照首次写入后即只读；只可追加 `version_mark`，不可改写 snapshot。
 *
 * ## 这两条的共同点：都在防「看起来成功」
 *
 * 缺幂等键时，同一份提案落三次，每次都是"成功"；三条内容一模一样，事后看不出是
 * 她说了三次还是系统收了三遍。快照可改写时，"校验通过"不再证明任何东西——为了让
 * 某条提案过关，把快照改回去就行，全程无报错。
 *
 * 两种失败都不抛异常、不留痕迹，只能靠"同 ID 第二次必须被挡住""快照正文第二次
 * 写入必须被挡住"这类反向断言抓。
 *
 * 用法：node tool/check_proposal_idempotent.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const idMod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/proposal-id.js`);
const sealMod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/snapshot-seal.js`);
const { isValidProposalId, requireProposalId, claimOnce, claimProposal, duplicateDisposal } = idMod;
const { SNAPSHOT_PARTS, decideWrite, sealState, appendVersionMark, verifyIntact } = sealMod;

const fail = [];
const ok = [];

// ══ 规则 1：幂等键 ═══════════════════════════════════════════════════

// ── 1. 缺键必须拒，且不许代造 ───────────────────────────────────────────
const noId = requireProposalId({ proposal_id: '' });
if (noId.ok === false && /不代为生成/.test(noId.reason))
    ok.push('缺幂等键 → 拒绝，并说明落地方不代为生成');
else
    fail.push(`缺幂等键没拒或没说明：${JSON.stringify(noId)}`);

// 代词本身是有害的：补出来的 ID 每次都不同，去重永远命中不了
for (const junk of [undefined, null, '']) {
    if (requireProposalId({ proposal_id: junk }).ok === false)
        continue;
    fail.push(`proposal_id=${String(junk)} 被放过了`);
}
if (!fail.some(line => /proposal_id=/.test(line)))
    ok.push('undefined / null / 空串三种缺键形态都拒');

// ── 2. 形态校验 ─────────────────────────────────────────────────────────
const validIds = ['P-1', 'a', 'A1_b2:c3.d4', 'x'.repeat(128)];
const badIds = ['有空格 的', 'x'.repeat(129), 'a/b', 'a\nb', '带#号'];
if (validIds.every(isValidProposalId))
    ok.push(`合法形态通过（${validIds.length} 例，含 128 位边界）`);
else
    fail.push('合法形态被拒');

if (badIds.every(value => isValidProposalId(value) === false))
    ok.push(`非法形态被拒（${badIds.length} 例：空格/超长/斜杠/换行/井号）`);
else
    fail.push(`有非法形态被放过：${badIds.filter(value => isValidProposalId(value)).join(',')}`);

// ── 3. 核心：同 ID 只落地一次 ───────────────────────────────────────────
const seen = new Set();
const first = claimProposal({ proposal_id: 'P-1' }, seen);
const second = claimProposal({ proposal_id: 'P-1' }, seen);
const third = claimProposal({ proposal_id: 'P-1' }, seen);
if (first.ok === true && first.duplicate === false)
    ok.push('首次提交可落地');
else
    fail.push(`首次提交被拒：${JSON.stringify(first)}`);

if (second.ok === false && second.duplicate === true && third.duplicate === true)
    ok.push('同 ID 第二、三次提交都被识别为重复（只落地一次）');
else
    fail.push(`重复提交没被挡住：${JSON.stringify([second, third])}`);

// 不同 ID 不受影响
if (claimProposal({ proposal_id: 'P-2' }, seen).ok === true)
    ok.push('不同 ID 互不影响');
else
    fail.push('不同 ID 被误判为重复');

// 集合里真的只留了一个
if (seen.size === 2 && seen.has('P-1') && seen.has('P-2'))
    ok.push('已落地集合里每个 ID 只留一份');
else
    fail.push(`已落地集合不对：${[...seen]}`);

// ── 4. 先拒缺键，再判重复 ───────────────────────────────────────────────
//
// 顺序反了的话，一个没带键的提案会拿到 `duplicate: false`，看起来"可以落地"。
const noKey = claimProposal({}, new Set());
if (noKey.ok === false && noKey.duplicate === false)
    ok.push('缺键提案返回「不通过且非重复」（顺序：先拒缺键，再判重复）');
else
    fail.push(`缺键提案的返回值不对：${JSON.stringify(noKey)}`);

// ── 5. 没有已落地集合时宁可不落地 ───────────────────────────────────────
//
// 集合丢了以后若默认放行，重放日志会把整批提案再落一遍。
for (const junk of [null, undefined, {}, 42]) {
    const claimed = claimOnce(junk, 'P-1');
    if (claimed.first === true) {
        fail.push(`已落地集合不可用（${String(junk)}）时仍放行`);
        break;
    }
}
if (!fail.some(line => /已落地集合不可用/.test(line)))
    ok.push('已落地集合不可用时拒绝落地（宁可不落地，不冒重复风险）');

// ── 6. 重复不是失败，审计动作要分开 ─────────────────────────────────────
const disposal = duplicateDisposal();
if (disposal.audit === 'dedupe' && disposal.audit !== 'discard')
    ok.push('重复提交记为 `dedupe`，与校验失败的 `discard` 分开');
else
    fail.push(`重复提交的审计动作不对：${disposal.audit}`);

if (disposal.land === false && disposal.retry === false && disposal.setRejected === false)
    ok.push('重复提交：不落地、不重试、不设 rejected');
else
    fail.push(`重复处置不对：${JSON.stringify(disposal)}`);

// ══ 规则 5：快照只读 ═════════════════════════════════════════════════

// ── 7. 两个段名 ─────────────────────────────────────────────────────────
if (SNAPSHOT_PARTS.join(',') === 'snapshot,version_mark')
    ok.push('快照文件两个段：snapshot / version_mark');
else
    fail.push(`段名不对：${JSON.stringify(SNAPSHOT_PARTS)}`);

// ── 8. 首写允许，再写拒绝 ───────────────────────────────────────────────
const fresh = { sealed: false, hasSnapshot: false };
const sealed = { sealed: true, hasSnapshot: true };

if (decideWrite(fresh, { part: 'snapshot' }).allowed === true)
    ok.push('还没有快照时允许写一次');
else
    fail.push('首写快照被拒');

const rewrite = decideWrite(sealed, { part: 'snapshot' });
if (rewrite.allowed === false && /只读/.test(rewrite.reason))
    ok.push('快照已写过 → 拒绝改写（并说明会让校验和失去意义）');
else
    fail.push(`改写快照没被拒：${JSON.stringify(rewrite)}`);

// ── 9. 快照正文不可追加 ─────────────────────────────────────────────────
//
// 追加会改变字节，校验和随之对不上；而"追加"看起来总比"改写"安全，容易被放过。
const appendSnapshot = decideWrite(fresh, { part: 'snapshot', append: true });
if (appendSnapshot.allowed === false && /不可追加/.test(appendSnapshot.reason))
    ok.push('快照正文不可追加（追加会让校验和与内容不一致）');
else
    fail.push(`追加快照没被拒：${JSON.stringify(appendSnapshot)}`);

// ── 10. version_mark 只可追加 ───────────────────────────────────────────
if (decideWrite(sealed, { part: 'version_mark', append: true }).allowed === true)
    ok.push('快照已封时允许追加 version_mark');
else
    fail.push('追加 version_mark 被拒');

const editMark = decideWrite(sealed, { part: 'version_mark', append: false });
if (editMark.allowed === false && /改写历史/.test(editMark.reason))
    ok.push('version_mark 不可改写（改写旁注等于改写历史）');
else
    fail.push(`改写 version_mark 没被拒：${JSON.stringify(editMark)}`);

// 没有快照正文时不许写 mark：旁注无所依附
const markWithoutSnapshot = decideWrite(fresh, { part: 'version_mark', append: true });
if (markWithoutSnapshot.allowed === false)
    ok.push('没有快照正文时不许写 version_mark（旁注无所依附）');
else
    fail.push('没有快照正文时放行了 version_mark');

// 未知段要拒，不能默默当 snapshot 处理
if (decideWrite(sealed, { part: 'note', append: true }).allowed === false)
    ok.push('未知段名被拒');
else
    fail.push('未知段名被放行');

// ── 11. 封存状态 ────────────────────────────────────────────────────────
if (sealState(true).sealed === true && sealState(false).sealed === false)
    ok.push('封存状态由「有没有快照正文」决定');
else
    fail.push('封存状态判定不对');

// ── 12. 追加 mark 不就地改动原数组 ──────────────────────────────────────
//
// 就地 push 的话，调用方手里那份旧引用会跟着变，「追加前」和「追加后」变成同一个
// 对象，事后没法证明前后差异。
const before = [];
const r1 = appendVersionMark(before, { version: 'v1', at: 1700000000000 });
const r2 = appendVersionMark(r1.marks, { version: 'v2', at: 1700000001000 });
if (before.length === 0 && r1.marks.length === 1 && r2.marks.length === 2)
    ok.push('追加 mark 返回新数组，原数组不变（能证明追加前后差异）');
else
    fail.push(`追加 mark 就地改了原数组：${before.length}/${r1.marks.length}/${r2.marks.length}`);

if (r2.marks[1].version === 'v2' && /^\d{4}-/.test(r2.marks[1].at))
    ok.push('追加的 mark 带版本与 ISO 时间');
else
    fail.push(`mark 结构不对：${JSON.stringify(r2.marks[1])}`);

// 空版本号的 mark 不追加
if (appendVersionMark([], { version: '' }).appended === false)
    ok.push('空版本号的 mark 不追加（不产生无从判断的旁注）');
else
    fail.push('空版本号的 mark 被追加了');

// ── 13. 校验完整性 ──────────────────────────────────────────────────────
if (verifyIntact('abc', 'abc').intact === true)
    ok.push('校验和一致 → 快照完好');
else
    fail.push('校验和一致却判为被改');

if (verifyIntact('abc', 'abd').intact === false)
    ok.push('校验和不一致 → 判定被改过');
else
    fail.push('校验和不一致却判为完好');

// 拿不到校验和时不能当"完好"
for (const pair of [['', 'abc'], ['abc', ''], [undefined, 'abc']]) {
    if (verifyIntact(pair[0], pair[1]).intact === true) {
        fail.push(`拿不到校验和时（${pair[0]}/${pair[1]}）判为完好`);
        break;
    }
}
if (!fail.some(line => /拿不到校验和时/.test(line)))
    ok.push('任一侧拿不到校验和 → 判为无法证明（不当作完好）');

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 幂等键与快照只读：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 幂等键与快照只读门禁通过（${ok.length} 项断言）`);
process.exit(0);
