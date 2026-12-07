#!/usr/bin/env node
/**
 * 记忆导入唯一写入口门禁（手册 §2.2 / R-ON-03）。
 *
 * > `transfer` 是唯一越过「页面不写状态」的插件：它是导入工具，必须走
 * > `memory.importFact()`，不许自己拼 SQL。
 *
 * ## 现状与这条门禁要守的东西
 *
 * `memory.importFact()` 之前**不存在**。手册说"必须走它"，但它从未被实现，于是
 * `transfer_engine_io.dart` 只好自己拼一整串 `begin immediate; insert into memory_fact (...)`。
 *
 * 手拼 SQL 绕过的不只是审计——`writeFact` 里还有正文截断、类别兜底、种类兜底、默认渠道、
 * 显著性夹取、版本链回填。跳过这些之后，导入进来的记忆与正常写入的记忆**在结构上就不一样**，
 * 之后衰减、召回、去重都会踩到它。
 *
 * 所以这条门禁测三件事：入口存在、导入走 `addFact`（不另开 SQL 通路）、三条纪律成立。
 *
 * 用法：node tool/check_import_entry.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const fs = await import('node:fs');
const { MemoryRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);

const fail = [];
const ok = [];

// ── 1. 入口存在 ─────────────────────────────────────────────────────────
const source = fs.readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`, 'utf8');
if (/^\s+importFacts\(facts, options\) \{/m.test(source))
    ok.push('MemoryRepository.importFacts(facts, options) 存在（手册点名的 importFact）');
else
    fail.push('importFacts 不存在——手册要求的那条入口仍然是空的');

// ── 2. 导入必须复用 addFact，不许自己拼 SQL ─────────────────────────────
//
// 这是整条门禁的核心。方法是把 importFacts 的源码切出来单独看：如果它里面出现
// `insert into` / `update ` 之类，就说明又开了一条绕过 writeFact 的通路。
/*
 * 切 `importFacts` 的方法体要用**方法边界**，不能按固定长度切：按 3000 字切会
 * 溢出到后面的 `appendTimeline`，那里有 `store.insert`，于是「导入里没有 store 写
 * 方法」这条断言在正确的代码上也会失败（实测 exit=1，报 insert）。
 */
const start = source.indexOf('    importFacts(facts, options) {');
/*
 * 边界要认**任何**下一个方法，不能只认 `\n    /* ` 那种注释头。
 * `releaseTrust` 的注释是 `/**`（连续两个星号），匹配不上，于是切片一路吞到
 * `releaseTrust` 体内，把它那里的 `store.update` / `store.transaction` 算成
 * 「导入里有 store 写方法」「导入把整批包进事务」（实测 2 项 FAIL）。
 */
const boundary = start === -1 ? -1 : (source.slice(start + 1).search(/\n {4}[A-Za-z_$][\w$]*\s*\(/) ?? -1);
const body = start === -1
    ? ''
    : source.slice(start, boundary === -1 ? undefined : start + 1 + boundary);
if (/this\.addFact\(/.test(body))
    ok.push('导入逐条走 `this.addFact(...)`（复用截断/兜底/夹取/审计，不另开通路）');
else
    fail.push('导入没有走 addFact——它在自己写库');

const sqlHits = (body.match(/\b(insert into|update |delete from|begin immediate)\b/gi) ?? []);
if (sqlHits.length === 0)
    ok.push('导入方法体内没有任何裸 SQL');
else
    fail.push(`导入方法体里有裸 SQL：${sqlHits.join(', ')}`);

/*
 * 只查字面 SQL 关键字不够。注入 `this.store.insert('memory_fact', fact)` 之后，
 * 方法体里既没有 `insert into` 也没有 `update`，字面断言照样通过（实测 exit=0）。
 * 所以要按**写方法名**再查一遍：导入要么走 `addFact`，要么什么都不写。
 */
const STORE_WRITES = ['insert', 'upsert', 'update', 'runSql', 'exec', 'transaction'];
const apiWrites = STORE_WRITES.filter(method => new RegExp(`store\\.${method}\\(`).test(body));
if (apiWrites.length === 0)
    ok.push('导入方法体内不调用 store 的写方法（addFact 之外的写通路一律不许）');
else
    fail.push(`导入方法体里直接调了 store 写方法：${apiWrites.join(',')}`);

/*
 * 整批包一个事务是这里最自然的错误反应（"要么全进要么全不进，多干净"）。
 * 但导入最怕的就是全丢：1000 条里第 900 条坏掉，前 899 条一起回滚。
 * `addFact` 各自开事务，所以坏的那条只回滚它自己。
 *
 * 这条只能查源码：假 store 的 `transaction` 不实现回滚，跑起来看不出差别（实测 exit=0）。
 */
if (/store\.transaction\(/.test(body))
    fail.push('导入把整批包进了一个事务——坏一条会连带回滚前面所有已成功的条目');
else
    ok.push('导入不自己开事务（addFact 各自开，坏一条只回滚它自己）');

// ── 3. 真跑一遍三条纪律 ─────────────────────────────────────────────────
//
// 假 store 只够测逻辑。`ready` 手工置真：这条门禁测的是导入纪律，不是建 schema。
function makeRepo() {
    const rows = new Map();
    /*
     * 假 store 也要**分表**：`importFacts` 会先查墓碑（§18「撤回优先于备份」）。
     * 一律回 `rows.size` 的话，`tombstoned()` 会把每条导入都判成「已被撤回」，
     * 于是这个门禁测到的是墓碑分支，而不是它本来要测的导入纪律。
     */
    const store = {
        state: 'open',
        get: (table, { id }) => (table === 'memory_tombstone' ? undefined : rows.get(id)),
        insert: (_table, row) => rows.set(row.id, row),
        upsert: (_table, row) => rows.set(row.id, row),
        update: (_table, id, patch) => rows.set(id, { ...rows.get(id), ...patch }),
        count: (table) => (table === 'memory_tombstone' ? 0 : rows.size),
        select: (table) => (table === 'memory_tombstone' ? [] : [...rows.values()]),
        transaction: fn => fn(),
        exec: () => undefined,
        runSql: () => undefined,
        allSql: () => [],
        getSql: () => undefined,
    };
    const log = { warn: () => undefined, info: () => undefined, debug: () => undefined, error: () => undefined };
    const repo = new MemoryRepository(
        store,
        { maxTextChars: 500, maxSummaryChars: 100, defaultChannel: 'fact' },
        log,
        () => 1700000000000,
    );
    repo.ready = true;
    return { repo, rows };
}

// ── 纪律 1：幂等 ────────────────────────────────────────────────────────
const { repo, rows } = makeRepo();
const first = repo.importFacts([
    { id: 'm-a1', text: '用户说周三要交稿', category: 'event' },
    { id: 'm-a2', text: '用户喜欢喝美式', category: 'food' },
], { by: 'import' });
if (first.imported === 2 && first.skipped === 0)
    ok.push('首次导入两条都进来');
else
    fail.push(`首次导入结果不对：imported=${first.imported}`);

// 同 id 再来一次，内容不同：必须跳过，不能覆盖
const second = repo.importFacts([{ id: 'm-a1', text: '后来改过的正文', category: 'event' }], { by: 'import' });
if (second.imported === 0 && second.skipped === 1)
    ok.push('同 id 重复导入被跳过（不覆盖）');
else
    fail.push(`重复导入没跳过：imported=${second.imported} skipped=${second.skipped}`);

if (rows.get('m-a1')?.text === '用户说周三要交稿')
    ok.push('重复导入没有盖掉原正文（导入是「补进来」不是「盖回去」）');
else
    fail.push(`原正文被改了：${rows.get('m-a1')?.text}`);

// ── 纪律 2：单条失败不中断整批 ──────────────────────────────────────────
//
// 1000 条里坏 1 条，剩下 999 条该进来。这条最容易写错：一个 try 包住整个循环，
// 第一条抛错后面的全不进。而 `addFact` 各自开事务，所以坏的那条只回滚它自己。
const mixed = repo.importFacts([
    { id: 'm-b1', text: '好的第一条', category: 'misc' },
    { id: 'm-b2', text: '', category: 'misc' },
    { id: 'm-b3', text: '好的第三条', category: 'misc' },
], { by: 'import' });
if (mixed.imported === 2 && mixed.failed === 1)
    ok.push('批中一条失败，其余照常导入（imported 2 / failed 1）');
else
    fail.push(`混合批结果不对：imported=${mixed.imported} failed=${mixed.failed}`);

if (rows.has('m-b3'))
    ok.push('坏条之后的条目仍然进来了（失败不中断后续）');
else
    fail.push('坏条之后的条目被丢了——整批被一个事务包住了');

if (mixed.issues.length === 1 && mixed.issues[0].code === 'import-failed')
    ok.push('失败逐条记进 issues（不是只给一个总数）');
else
    fail.push(`失败记录不对：${JSON.stringify(mixed.issues)}`);

// ── 纪律 3：dryRun 不真写 ───────────────────────────────────────────────
const sizeBefore = rows.size;
const dry = repo.importFacts([{ id: 'm-c1', text: '试运行用', category: 'misc' }], { dryRun: true });
if (dry.imported === 1 && !rows.has('m-c1') && rows.size === sizeBefore)
    ok.push('dryRun 只统计不落库');
else
    fail.push(`dryRun 落库了：has=${rows.has('m-c1')} size ${sizeBefore}→${rows.size}`);

// ── 4. 出处与时间戳要保留 ───────────────────────────────────────────────
//
// 导进来的记忆不是她说的，是别人灌进来的。不标出处，将来分不清哪些是原始记忆、
// 哪些是导入的；不保留原创建时间，导进来全部变成"刚刚"，一进来就顶到时间线最前面，
// 把真实的新近度全打乱。
const { repo: repo2, rows: rows2 } = makeRepo();
repo2.importFacts([{ id: 'm-d1', text: '很久以前的事', category: 'event', at: 1600000000000 }], { by: 'import' });
const written = [...rows2.values()].find(row => row?.text === '很久以前的事');
if (written !== undefined && Number(written.created_at) === 1600000000000)
    ok.push('导入保留原始创建时间（不把旧记忆变成"刚刚"）');
else
    fail.push(`原始时间没保留：created_at=${written?.created_at}`);

// 出处：走 addFact 时 by 会进审计的 actor 字段，这里从审计侧面确认参数透传
const repoSource = source.slice(source.indexOf('    importFacts(facts, options) {'));

if (/by,/.test(repoSource))
    ok.push('导入把 by 透传给 addFact（在审计里记成 actor=import）');
else
    fail.push('导入没把 by 透传下去，审计里分不清谁写的');

// ── 5. 空输入与坏输入 ───────────────────────────────────────────────────
const empty = repo.importFacts([], {});
if (empty.imported === 0 && empty.failed === 0)
    ok.push('空数组输入返回全零（不抛）');
else
    fail.push(`空输入返回不对：${JSON.stringify(empty)}`);

const notArray = repo.importFacts(undefined, {});
if (notArray.imported === 0 && notArray.failed === 0)
    ok.push('非数组输入返回全零（不抛）');
else
    fail.push(`非数组输入抛了或返回不对：${JSON.stringify(notArray)}`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 导入唯一写入口：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 导入唯一写入口门禁通过（${ok.length} 项断言）`);
process.exit(0);
