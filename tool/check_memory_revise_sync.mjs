#!/usr/bin/env node
/**
 * 改口同步门禁（手册 §6/7、§0★.4 迁移项 1）。
 *
 * > §6 改口后正文 / 摘要 / 搜索词一起更新；§7 改名后新词表搜不到。
 *
 * ## 这条门禁要证明的三件事
 *
 * 1. **新词搜得到**：`revise()` 之后 `searchIndex(新正文)` 必须命中这条事实。
 * 2. **旧词不再命中**：`memory_fts` 里的旧二字组必须已经消失（`writeTokens`
 *    先删后写，所以只要 `revise()` 调了 `indexFact()` 就成立）。
 * 3. **旧正文留得住**：`prior_texts` 记着被换掉的那句，`source_claims` 记着
 *    「谁、什么时候、凭什么」改的口——这两列是 §0★.4 迁移项补的，
 *    没有它们，「她以前怎么叫的」只能靠 join 版本链。
 *
 * 为什么必须跑真实读写而不是静态 grep：`revise()` 的旧实现里
 * 每一行都长得对，唯独少了 `indexFact()` 这一句；静态检查看不见「没调用的东西」。
 * 这里用 `:memory:` 库把动作真跑一遍，读回真实的行与真实的检索结果。
 *
 * 用法：node tool/check_memory_revise_sync.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');

const fail = [];
const ok = [];

/** 一条断言：条件成立记通过，否则记失败。 */
function check(condition, passText, failText) {
    if (condition)
        ok.push(passText);
    else
        fail.push(failText);
}

let DatabaseSync;
try {
    ({ DatabaseSync } = await import('node:sqlite'));
} catch (error) {
    console.error('FAIL 本机 Node 缺少 node:sqlite 内建模块，无法跑真实读写：' + String(error));
    process.exit(1);
}

const { SqliteStore } = await import(`${ONDRA}/cordis-plugin-ondra-store-sqlite/lib/port.js`);
const { MemoryRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);
const { TABLE_FACT, TABLE_CLUE, MEMORY_TABLES } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/schema.js`);

// 1) schema：两列必须在表定义里，否则 `ensureTable()` 补不出来。
const factSpec = MEMORY_TABLES.find(spec => spec.name === TABLE_FACT);
const columns = (factSpec?.columns ?? []).map(column => column.name);
check(columns.includes('prior_texts'), 'memory_fact 有 prior_texts 列', 'memory_fact 缺 prior_texts 列（§6 的旧正文无处可放）');
check(columns.includes('source_claims'), 'memory_fact 有 source_claims 列', 'memory_fact 缺 source_claims 列（§6 的改口依据无处可放）');

// 2) 开一个内存库，把 writeFact → revise 真跑一遍。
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
    console.error('FAIL 本机 SQLite 无 FTS5，检索这条断言跑不了');
    process.exit(1);
}

const store = new SqliteStore(db, ':memory:', ':memory:', { journalMode: 'memory' }, fts5);
const warnLines = [];
const log = {
    info: () => {},
    warn: (...args) => warnLines.push(args.join(' ')),
    error: () => {},
    debug: () => {},
};
const NOW = Date.UTC(2026, 11, 7, 8, 0, 0);
const repo = new MemoryRepository(store, completeConfig({}), log, () => NOW, {});

const issues = repo.ensure();
check(
    issues.length === 0,
    '建表无 issue（8 张表 + FTS 就绪）',
    `建表有 ${issues.length} 条 issue：${issues.map(item => item.code).join(',')}`,
);

const BEFORE = '余哥养的猫叫团子';
const AFTER = '余哥养的猫改名团圆圆';
const record = repo.writeFact({ text: BEFORE, category: 'relation', channel: 'fact', salience: 80 }, undefined, NOW);
check(repo.searchIndex('团子').length > 0, '写入即可检索（对照组）', '写入后 searchIndex(团子) 就没命中，基线本身是坏的');

const revised = repo.revise(record.id, AFTER);
check(revised.text === AFTER, '改口后正文已更新', '改口后正文还是旧的');

const row = db.prepare('SELECT prior_texts, source_claims, old_text, revisions FROM memory_fact WHERE id = ?').get(record.id);
const priorTexts = String(row?.prior_texts ?? '');
const sourceClaims = String(row?.source_claims ?? '');
check(priorTexts.includes(BEFORE), 'prior_texts 记下被换掉的旧正文', 'prior_texts 没记旧正文');
check(sourceClaims.includes('订正正文'), 'source_claims 记下改口依据', 'source_claims 没记依据');
check(Number(row?.revisions ?? 0) === 1, 'revisions 自增到 1', `revisions 期望 1，实际 ${row?.revisions}`);
check(String(row?.old_text ?? '') === BEFORE, 'old_text 仍是最近一次的旧正文', 'old_text 没跟着走');

const hitNew = repo.searchIndex(AFTER.slice(2));
check(hitNew.length > 0 && hitNew[0].id === record.id, '新词能搜到这条事实', '新词搜不到（revise 没重建检索索引）');
check(repo.searchIndex('团子').length === 0, '旧词不再命中（旧 token 已删）', '旧词仍能搜到（旧 token 没删）');

const clue = db.prepare('SELECT one_line, keywords FROM memory_clue WHERE fact_id = ?').get(record.id);
check(String(clue?.one_line ?? '').includes('团圆圆'), '线索一行摘要跟着正文换', '线索还是旧正文');
check(
    String(clue?.keywords ?? '').includes('团圆'),
    '线索关键词按新正文重算',
    '线索关键词还是旧词表',
);

// 3) 幂等与上限：同一句重复订正不重复记，prior_texts 不超过 8 条。
for (let i = 0; i < 12; i += 1)
    repo.revise(record.id, `第 ${i} 次改名后的样子`);
const grown = db.prepare('SELECT prior_texts, source_claims FROM memory_fact WHERE id = ?').get(record.id);
const goldList = JSON.parse(String(grown?.prior_texts ?? '[]'));
const claimList = JSON.parse(String(grown?.source_claims ?? '[]'));
check(goldList.length <= 8, `prior_texts 上限 8（实际 ${goldList.length}）`, `prior_texts 超上限：${goldList.length}`);
check(claimList.length <= 16, `source_claims 上限 16（实际 ${claimList.length}）`, `source_claims 超上限：${claimList.length}`);
check(
    claimList.every(item => typeof item?.reason === 'string' && Number.isFinite(item?.at)),
    'source_claims 每条都带 at 与 reason',
    'source_claims 有缺字段的条目',
);
check(warnLines.length === 0, '全流程没有 warn（线索键值没撞车）', `全流程出现 ${warnLines.length} 条 warn：${warnLines[0] ?? ''}`);

/*
 * 4) §19：按 message ID 区分「系统重发」与「真的说了两遍」。
 *
 * 三种情形都要成立：
 *   a. 同 ID 同文再投一次 → 不落第二行，返回既有行，计一次 duplicateMessages；
 *   b. 同 ID 不同文（平台改了正文）→ 仍然只有一行，返回既有行；
 *   c. 不同 ID 同文（用户真的说了两遍）→ 落两行。
 * 第 c 条最容易写错：顺手「按正文去重」会把「说了两遍」永久压成一遍，
 * 而 `times_said` 与提及因子全靠这个计数。
 */
const turnA = repo.appendTurn({ turnId: 't-1', role: 'user', text: '今天加班到十点', messageId: 'msg-1' }, undefined);
const turnA2 = repo.appendTurn({ turnId: 't-1', role: 'user', text: '今天加班到十点', messageId: 'msg-1' }, undefined);
const turnA3 = repo.appendTurn({ turnId: 't-1', role: 'user', text: '今天加班到十一点', messageId: 'msg-1' }, undefined);
const turnB = repo.appendTurn({ turnId: 't-2', role: 'user', text: '今天加班到十点', messageId: 'msg-2' }, undefined);
const rawCount = Number(db.prepare('SELECT count(*) AS n FROM memory_raw').get().n);

check(turnA2.id === turnA.id, '同 ID 重发返回同一行 id', '同 ID 重发落了第二行');
check(turnA3.id === turnA.id, '同 ID 改了正文也仍是一行', '同 ID 第二次写入被当成新消息');
check(turnB.id !== turnA.id, '不同 ID 的同文各留一行（真的说了两遍）', '不同 ID 的同文被合并成一行');
check(rawCount === 2, `原文共 2 行（实际 ${rawCount}）`, `原文行数不对：${rawCount}`);
check(repo.counters.duplicateMessages === 2, 'duplicateMessages 记了 2 次', `duplicateMessages = ${repo.counters.duplicateMessages}`);
check(
    repo.stats().issues.some(item => item.code === 'duplicate-message') ||
        (() => {
            const mine = repo['issues'] ?? [];
            return mine.some(item => item.code === 'duplicate-message');
        })(),
    '重发留下 duplicate-message issue（可查为什么没写）',
    '重发没有留下任何可查的 issue',
);
const dupIndex = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_memory_raw_message'")
    .get();
check(dupIndex !== undefined, '部分唯一索引 idx_memory_raw_message 已建', '缺部分唯一索引（并发下会重复落盘）');

/*
 * 5) §18：撤回优先于备份恢复。
 *
 * 现场是「恢复两天前的备份，而昨天她收回了一句话」——只按 id 比对的导入
 * 会把那句话重新按到她头上。这里断言的正是这条次序：**墓碑 > 备份**。
 */
const kept = repo.writeFact({ text: '周日下午去看了海', category: 'feeling', channel: 'feeling', salience: 70 }, undefined, NOW);
const withdrawn = repo.writeFact({ text: '其实我一点也不在意那件事', category: 'feeling', channel: 'feeling', salience: 70 }, undefined, NOW);
const forgetOk = repo.forget(withdrawn.id, '她收回了这句话', { confirm: 'forget', withdrawal: true });
check(forgetOk === true, '撤回写入成功', '撤回写入失败');

const stone = db.prepare('SELECT model_withdrawal, text FROM memory_tombstone WHERE fact_id = ?').get(withdrawn.id);
check(Number(stone?.model_withdrawal ?? 0) === 1, '墓碑标记这是她自己的撤回', `model_withdrawal = ${stone?.model_withdrawal}`);
check(stone?.text === null, '墓碑不含正文（撤回之后任何表都读不到那句话）', '墓碑里还留着正文');

const beforeImport = Number(db.prepare('SELECT count(*) AS n FROM memory_fact').get().n);
const backup = [
    { id: kept.id, text: kept.text, category: 'feeling', channel: 'feeling', at: NOW },
    { id: withdrawn.id, text: '其实我一点也不在意那件事', category: 'feeling', channel: 'feeling', at: NOW },
    { id: 'm-backup-new', text: '备份里还有一条没删过的', category: 'misc', channel: 'fact', at: NOW },
];
const outcome = repo.importFacts(backup, { by: 'import' });
const afterImport = Number(db.prepare('SELECT count(*) AS n FROM memory_fact').get().n);
check(outcome.withheld === 1, `撤回挡住 1 条（实际 ${outcome.withheld}）`, `withheld = ${outcome.withheld}`);
check(outcome.imported === 1, `新条目仍导入 1 条（实际 ${outcome.imported}）`, `imported = ${outcome.imported}`);
check(outcome.skipped === 1, `库里已有的跳过 1 条（实际 ${outcome.skipped}）`, `skipped = ${outcome.skipped}`);
check(afterImport === beforeImport + 1, '事实总数只多了 1 条（撤回的那条没有复活）', `总数从 ${beforeImport} 变成 ${afterImport}`);
check(
    repo.getFact(withdrawn.id)?.status === 'deleted',
    '被撤回的那条仍是 deleted（状态没被备份改回 active）',
    `撤回条目的状态变成了 ${repo.getFact(withdrawn.id)?.status}`,
);
check(
    outcome.issues.some(item => item.code === 'tombstoned-skip'),
    '导入结果里能查到「被墓碑挡住」的原因',
    'tombstoned-skip 没有留下记录',
);

/*
 * 6) §1 三通道：地址按事实、失望按感受。
 *
 * 断言的是**唯一映射**，不是「写了就行」：同一条目录里的三行必须落到三个不同通道，
 * 否则归一化锚点全是 12 天，「按事实记」与「按感受记」在寿命上毫无区别。
 */
const { channelForCategory } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/stability.js`);
check(channelForCategory('place') === 'fact', 'place → fact（地址按事实）', `place → ${channelForCategory('place')}`);
check(channelForCategory('feeling') === 'affect', 'feeling → affect（失望按感受）', `feeling → ${channelForCategory('feeling')}`);
check(channelForCategory('daily') === 'gist', 'daily → gist（日常走概要）', `daily → ${channelForCategory('daily')}`);
check(channelForCategory('misc') === null, 'misc 不硬映射（交给 defaultChannel）', `misc → ${channelForCategory('misc')}`);

const placed = repo.writeFact({ text: '她说她家在汕头金平区', category: 'place', salience: 60 }, undefined, NOW);
const felt = repo.writeFact({ text: '她那天有点失落', category: 'feeling', salience: 60 }, undefined, NOW);
const daily = repo.writeFact({ text: '中午吃了碗牛肉丸粿条', category: 'daily', salience: 60 }, undefined, NOW);
const explicit = repo.writeFact({ text: '这句话的通道由调用方指定', category: 'daily', channel: 'affect', salience: 60 }, undefined, NOW);
check(placed.channel === 'fact', `place 事实入库通道 fact（实际 ${placed.channel}）`, `place 落到了 ${placed.channel}`);
check(felt.channel === 'affect', `feeling 事实入库通道 affect（实际 ${felt.channel}）`, `feeling 落到了 ${felt.channel}`);
check(daily.channel === 'gist', `daily 事实入库通道 gist（实际 ${daily.channel}）`, `daily 落到了 ${daily.channel}`);
check(explicit.channel === 'affect', '显式传 channel 时以调用方为准', `显式 channel 被覆盖成 ${explicit.channel}`);
check(
    placed.stabilityMult !== felt.stabilityMult ||
        placed.stabilityHours !== felt.stabilityHours,
    '两条不同通道的记忆寿命不同（锚点真的生效了）',
    'fact 与 affect 两条寿命完全一样，通道没进寿命公式',
);

/*
 * 7) §1 的存量面：非法 channel 值必须被 backfill 归一。
 *
 * 实测库里真的有一条 `channel='desktop'`（旧写入口把后端名当通道写进去了）。
 * 读侧会静默回落成 default-channel，所以功能上不炸——但按 channel 统计的视图
 * 从此多一档「desktop」，而没人知道那是什么。
 */
db.prepare("UPDATE memory_fact SET channel = 'desktop' WHERE id = ?").run(placed.id);
const repaired = repo.ensure();
const fixedChannel = db.prepare('SELECT channel FROM memory_fact WHERE id = ?').get(placed.id)?.channel;
check(fixedChannel === 'fact', `非法通道被归一到 fact（实际 ${fixedChannel}）`, `非法通道仍是 ${fixedChannel}`);
check(repaired.length === 0, '归一之后 ensure 仍然零 issue', `ensure 报了 ${repaired.length} 条 issue`);

/*
 * 8) §17 群聊隔离的负面保证：`group` 作用域的记忆不进默认注入面。
 *
 * 手册要的是「甲群日记不进乙群」。当前的实现口径是**默认注入面一律排除 group**，
 * 群内回看要由调用方按会话 scope 重建语料（那部分仍未做）。
 * 这条断言锁的是已经成立的那一半——它是隔离的下限，松了就是跨群泄漏。
 */
const groupFact = repo.writeFact(
    { text: '甲群里聊到的事', category: 'event', scope: 'group', salience: 60 },
    undefined,
    NOW,
);
const privateFact = repo.writeFact({ text: '私下里说的事', category: 'event', scope: 'private', salience: 60 }, undefined, NOW);
check(groupFact.scope === 'group', '显式 scope=group 被采纳', `scope 被改成 ${groupFact.scope}`);
const injectable = repo.listFacts({ scopes: ['private', 'owner', 'public'], authoredBy: 'model' });
const injectableIds = injectable.map(item => item.id);
check(injectableIds.includes(privateFact.id), 'private 记忆进得了注入面', 'private 记忆被挡住了');
check(!injectableIds.includes(groupFact.id), 'group 记忆进不了默认注入面（不跨群泄漏）', 'group 记忆混进了注入面');

/*
 * 9) §8 宏观遗忘曲线：前 7 天原值、第 42 天剩一半。
 *
 * 断言的是曲线本身（纯函数），不是某条记忆的现状——两侧都可复算，
 * 改动这条公式时这里必须一起改，否则「42 天半」会静默漂走。
 */
const { memoryClarityAt, RECALL_FREEZE_DAYS, RECALL_HALF_DAYS } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/stability.js`);
const near = (a, b) => Math.abs(a - b) < 1e-9;
const dayHours = 24;
check(RECALL_FREEZE_DAYS === 7, '冻结期 7 天', `冻结期是 ${RECALL_FREEZE_DAYS} 天`);
check(RECALL_HALF_DAYS === 35, '冻结之后 35 天半（合计 42 天）', `冻结后半衰 ${RECALL_HALF_DAYS} 天`);
check(near(memoryClarityAt(0), 1), '刚发生：清晰度 1', `刚发生清晰度 ${memoryClarityAt(0)}`);
check(near(memoryClarityAt(7 * dayHours), 1), '第 7 天仍是原值（不衰减）', `第 7 天清晰度 ${memoryClarityAt(7 * dayHours)}`);
check(
    Math.abs(memoryClarityAt(42 * dayHours) - 0.5) < 1e-9,
    '第 42 天恰好剩一半',
    `第 42 天剩 ${memoryClarityAt(42 * dayHours)}`,
);
check(
    memoryClarityAt(20 * dayHours) > memoryClarityAt(30 * dayHours) &&
        memoryClarityAt(30 * dayHours) > memoryClarityAt(42 * dayHours),
    '30 天比 20 天模糊、42 天最模糊（单调）',
    '曲线不单调',
);

/*
 * 10) §8 曲线进了视图：`strengthOf()` 必须真的返回 clarity，且旧记忆比新记忆清晰度低。
 *
 * 只测纯函数是不够的——本仓已经出过一次「公式写好了但零调用方」
 * （判重插件的 propose/settle 全仓无调用）。视图里没有这个字段，
 * 上面那六条断言就只是在证明一个没人用的函数是对的。
 */
const oldFact = repo.writeFact({ text: '五十天前她说她要搬家', category: 'event', salience: 60 }, undefined, NOW - 50 * 24 * 3600000);
const freshFact = repo.writeFact({ text: '刚刚她说她要搬家', category: 'event', salience: 60 }, undefined, NOW);
const oldView = repo.strengthOf(repo.getFact(oldFact.id), NOW);
const freshView = repo.strengthOf(repo.getFact(freshFact.id), NOW);
check(typeof oldView.clarity === 'number', 'strengthOf 返回 clarity 字段', `clarity=${oldView.clarity}`);
check(freshView.clarity === 1, '刚发生的事清晰度是 1', `刚发生清晰度 ${freshView.clarity}`);
check(
    oldView.clarity < freshView.clarity && oldView.clarity > 0.3 && oldView.clarity < 0.6,
    `50 天前的事清晰度落在 (0.3, 0.6)（实际 ${oldView.clarity?.toFixed(3)}）`,
    `50 天前的清晰度是 ${oldView.clarity}`,
);

if (fail.length > 0) {
    console.error(`FAIL 改口同步：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 改口同步门禁通过（${ok.length} 项断言）`);
process.exit(0);
