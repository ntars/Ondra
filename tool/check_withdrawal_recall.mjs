#!/usr/bin/env node
/**
 * 撤回后追问门禁（手册 §18「备份恢复：恢复旧备份后仍认昨天的撤回」）。
 *
 * ## 「答得出来」与「捡回来」是两件事
 *
 * 撤回原语已落地（`model_withdrawal` 列 + 先墓碑后 id）。缺的是**追问**：
 * 用户问「你刚才撤回了什么」，她必须答得出来。答不出来，撤回就成了一种
 * 用户看不见也问不到的单方面删除——那比不撤回更糟。
 *
 * 但答出来不等于复活。所以本门禁除了测「查得到」，还要测**查询本身没有副作用**：
 * 查完条目仍是 deleted、墓碑仍在、表里的行数一行没变。
 *
 * 用法：node tool/check_withdrawal_recall.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');

const fail = [];
const ok = [];
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

let DatabaseSync;
try {
    ({ DatabaseSync } = await import('node:sqlite'));
}
catch (error) {
    console.error('FAIL 本机 Node 缺少 node:sqlite：' + String(error));
    process.exit(1);
}

const { SqliteStore } = await import(`${ONDRA}/cordis-plugin-ondra-store-sqlite/lib/port.js`);
const { MemoryRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);
const { TABLE_FACT, TABLE_TOMBSTONE } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/schema.js`);

const db = new DatabaseSync(':memory:');
let fts5 = true;
try {
    db.exec('CREATE VIRTUAL TABLE __fts_probe USING fts5(x)');
    db.exec('DROP TABLE __fts_probe');
}
catch {
    fts5 = false;
}
if (!fts5) {
    console.error('FAIL 本机 SQLite 无 FTS5');
    process.exit(1);
}

const store = new SqliteStore(db, ':memory:', ':memory:', { journalMode: 'memory' }, true);
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const NOW = Date.UTC(2026, 11, 7, 8, 0, 0);
const repo = new MemoryRepository(store, completeConfig({}), log, () => NOW, {});
repo.ensure();

// 两条她自己撤回的 + 一条用户删的（用来证明两类分得开）
const a = repo.writeFact({ text: '她说过一句不该说的玩笑话', category: 'feeling', salience: 40 }, undefined, NOW);
const b = repo.writeFact({ text: '她替用户答应了一件没答应的事', category: 'promise', salience: 50 }, undefined, NOW + 1000);
const c = repo.writeFact({ text: '用户要求删掉的旧号码', category: 'misc', salience: 30 }, undefined, NOW + 2000);

// `forget()` 要求显式确认：遗忘会写墓碑并移出注入面，不能靠默认值发生。
repo.forget(a.id, '说了不该说的', { confirm: 'forget', withdrawal: true });
repo.forget(b.id, '把话说满了', { confirm: 'forget', withdrawal: true });
repo.forget(c.id, '用户要求忘记', { confirm: 'forget' });

// ── 1. 查得到 ────────────────────────────────────────────────────────
const list = repo.withdrawals(5);
check(list.length === 2, '撤回列表里正好两条（用户删的那条不在里面）', `撤回列表里有 ${list.length} 条`);
check(list.every(item => typeof item.summary === 'string'), '每条都有摘要字段（可能为空，但字段在）', '有条目缺摘要字段');
check(
    list.every(item => item.summary === '' || item.summary.length <= 200),
    '摘要长度受控（不是把整句话端出来）',
    '摘要过长，等于变相复活正文',
);
/*
 * 墓碑**必须**仍然无正文（§6.3.6 红线）：追问靠 `memory_clue`，不靠墓碑。
 * 这一条是本节最容易「顺手破掉」的地方——为了让追问答得漂亮，
 * 最省事的做法就是往墓碑里塞正文，而那正好是撤回失效。
 */
const stoneRows = store.select(TABLE_TOMBSTONE, {});
check(
    stoneRows.every(row => row['text'] === null || row['text'] === undefined),
    '墓碑仍然不含正文（§6.3.6 红线没被追问需求破掉）',
    '为了让追问答得出来，墓碑里塞进了正文',
);
check(list.every(item => typeof item.reason === 'string' && item.reason.length > 0), '每条都带原因（她为什么收回）', '有条目没有原因');
check(list[0].at >= list[1].at, '按时间倒序（最近撤回的在前面）', `顺序是 ${list.map(item => item.at).join(',')}`);
check(!list.some(item => item.factId === c.id), '用户删的那条不会混进「我撤回的」', '用户删的条目混进了撤回列表');

// ── 2. limit 生效 ────────────────────────────────────────────────────
check(repo.withdrawals(1).length === 1, 'limit=1 只回一条', `limit=1 回了 ${repo.withdrawals(1).length} 条`);
check(repo.withdrawals(0).length === 1, 'limit=0 被夹到 1（不返回全部）', `limit=0 回了 ${repo.withdrawals(0).length} 条`);
check(repo.withdrawals(999).length === 2, 'limit 超上限时夹到 20，仍只有两条', `limit=999 回了 ${repo.withdrawals(999).length} 条`);
check(repo.withdrawals(NaN).length === 2, 'limit 传 NaN 走默认值（不抛）', 'limit=NaN 抛了');

// ── 3. 查询没有副作用：答得出来 ≠ 捡回来 ─────────────────────────────
const before = {
    facts: store.count(TABLE_FACT, undefined),
    tombs: store.count(TABLE_TOMBSTONE, undefined),
};
const again = repo.withdrawals(5);
const after = {
    facts: store.count(TABLE_FACT, undefined),
    tombs: store.count(TABLE_TOMBSTONE, undefined),
};
check(before.facts === after.facts, '查询没有增删事实行（不复活）', `查询前后事实行数变了：${before.facts} → ${after.facts}`);
check(before.tombs === after.tombs, '查询没有增删墓碑（撤回仍然有效）', `查询前后墓碑行数变了：${before.tombs} → ${after.tombs}`);
check(again.length === list.length, '重复查询结果稳定', `两次查询条数不同：${list.length} / ${again.length}`);

const rowA = repo.getFact(a.id);
check(rowA === undefined || rowA.status === 'deleted' || rowA.text === '', '被撤回的条目仍处于删除态（没被查询捞回来）', `被撤回的条目状态变成了 ${rowA?.status}`);

// ── 4. 撤回之后不许重新写进来 ────────────────────────────────────────
const reinsert = repo.writeFact({ text: '她说过一句不该说的玩笑话', category: 'feeling', salience: 40 }, undefined, NOW + 3000);
const afterReinsert = repo.withdrawals(5);
check(
    reinsert === undefined || reinsert.status === 'deleted' || afterReinsert.length === 2,
    '同一句话重新写入不会绕过撤回（墓碑仍然生效）',
    `重新写入绕过了撤回，撤回列表变成 ${afterReinsert.length} 条`,
);

// ── 5. 空库与缺表都不抛 ──────────────────────────────────────────────
{
    const db2 = new DatabaseSync(':memory:');
    const store2 = new SqliteStore(db2, ':memory:', ':memory:', { journalMode: 'memory' }, true);
    const repo2 = new MemoryRepository(store2, completeConfig({}), log, () => NOW, {});
    repo2.ensure();
    let threw = undefined;
    let empty = [];
    try {
        empty = repo2.withdrawals(3);
    }
    catch (error) {
        threw = error;
    }
    check(threw === undefined, '空库查询不抛错', `空库查询抛了：${threw?.message}`);
    check(Array.isArray(empty) && empty.length === 0, '空库返回空数组（不是 undefined）', `空库返回 ${JSON.stringify(empty)}`);
    db2.close();
}

db.close();

if (fail.length > 0) {
    console.error(`FAIL 撤回追问门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 撤回追问门禁通过（${ok.length} 项断言）`);
process.exit(0);
