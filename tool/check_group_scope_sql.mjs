#!/usr/bin/env node
/**
 * 群隔离的**真库**门禁（手册 §6.8.7 / M11 与 §6.7.4）。
 *
 * ## 为什么 `check_group_scope_isolation.mjs` 绿了还不够
 *
 * 那道门禁用假 core 记录 `query.scopes`，只验证「窗口把 `group:A` 传下去了」。
 * 真实内核里 `memory-core/lib/repository.js` 的 `FACT_SCOPES` 只有四个粗档，
 * `listFacts()` 会把 `group:A` **过滤掉**（`filter(v => FACT_SCOPES.includes(v))`）；
 * `memory_fact` 也没有群 id 列，甲群和乙群的记忆在库里根本无法区分。
 *
 * 结果：窗口算对了、查询传对了、用户看到的仍是别人的群聊。
 * 这道门禁跑真 SQLite，写两条群记忆再按群查，把整条链路钉死。
 *
 * 用法：node tool/check_group_scope_sql.mjs
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
const { TABLE_FACT } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/schema.js`);

const dir = mkdtempSync(join(tmpdir(), 'ondra-group-sql-'));
const dbPath = join(dir, 'memory.sqlite');
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const NOW = Date.UTC(2026, 11, 7, 8, 0, 0);
const db = new DatabaseSync(dbPath);
const store = new SqliteStore(db, dbPath, dbPath, { journalMode: 'wal' }, true);
const repo = new MemoryRepository(store, completeConfig({}), log, () => NOW, {});
repo.ensure();

/** 写一条事实；`chatId` 是作用域的唯一来源。 */
function write(text, chatId, category = 'person') {
    return repo.writeFact({ text, category, salience: 60, chatId }, undefined, NOW);
}

try {
    const a = write('甲群约定周六爬山', 'group:A', 'plan');
    const b = write('乙群约定周日看展', 'group:B', 'plan');
    const priv = write('用户在私聊里说怕高', 'private:u1');
    const pub = write('她写给空间的一段话', 'qzone');
    const written = [a, b, priv, pub].filter(record => record?.id !== undefined);
    check(written.length === 4, '四种作用域都写进去了', `只写进去 ${written.length} 条`);

    const idsOf = rows => new Set(rows.map(row => row.id));
    const inA = idsOf(repo.listFacts({ scopes: ['private', 'owner', 'public', 'group:A'] }));
    const inB = idsOf(repo.listFacts({ scopes: ['private', 'owner', 'public', 'group:B'] }));
    const defaults = idsOf(repo.listFacts({ scopes: ['private', 'owner', 'public'] }));

    check(inA.has(a.id), '甲群窗口看得到甲群的事', '甲群窗口看不到甲群的事');
    check(!inA.has(b.id), '甲群窗口看不到乙群的事', '甲群窗口漏进了乙群的事');
    check(inB.has(b.id), '乙群窗口看得到乙群的事', '乙群窗口看不到乙群的事');
    check(!inB.has(a.id), '乙群窗口看不到甲群的事', '乙群窗口漏进了甲群的事');

    check(inA.has(priv.id) && inA.has(pub.id), '群窗口仍看得到 private / owner / public（她记得的是「你」）', '群窗口把默认三档也隔离掉了');
    check(!defaults.has(a.id) && !defaults.has(b.id), '默认注入面不含任何群记忆（§6.7.3 C4/C6）', '群记忆漏进了默认私聊注入面');
    check(defaults.has(priv.id) && defaults.has(pub.id), '默认注入面仍含私聊与公开记忆', '默认注入面丢了私聊或公开记忆');

    /*
     * 「scope 进 SQL 条件」而不是「拉全量再后置过滤」：
     * 直接读库看群 id 真的在行上，并且按它过滤能查到对应行。
     * 只靠 `listFacts()` 的结果无法区分这两种实现。
     */
    const rows = store.select(TABLE_FACT, { where: [{ column: 'scope', op: 'eq', value: 'group' }], limit: 50 });
    const byId = new Map(rows.map(row => [row.id, row]));
    check(byId.get(a.id)?.scope_group === 'A', '甲群事实的群 id 真的落到了行上', `甲群行没有 scope_group=A（实际 ${String(byId.get(a.id)?.scope_group)}）`);
    check(byId.get(b.id)?.scope_group === 'B', '乙群事实的群 id 真的落到了行上', `乙群行没有 scope_group=B（实际 ${String(byId.get(b.id)?.scope_group)}）`);
    const byGroupA = store.select(TABLE_FACT, {
        where: [{ column: 'scope', op: 'eq', value: 'group' }, { column: 'scope_group', op: 'eq', value: 'A' }],
        limit: 50,
    });
    check(byGroupA.length === 1 && byGroupA[0].id === a.id, '群 id 在查询条件里就能定位到唯一那条', `按 scope_group=A 查到 ${byGroupA.length} 条`);

    // 群窗口传空 id 时退回默认三档：空 id 不能成为万能 key。
    const empty = idsOf(repo.listFacts({ scopes: ['private', 'owner', 'public', 'group:'] }));
    check(!empty.has(a.id) && !empty.has(b.id), '空的 group id 不捞出任何群记忆', '空 group id 成了万能 key');
}
catch (error) {
    fail.push(`真库操作抛错：${error instanceof Error ? error.message : String(error)}`);
}
finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
}

if (fail.length > 0) {
    console.error(`FAIL 群隔离真库门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 群隔离真库门禁通过（${ok.length} 项断言，真 SQLite）`);
process.exit(0);
