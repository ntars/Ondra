#!/usr/bin/env node
/**
 * 彩球六本目录门禁（手册 §6.2.1）。
 *
 * > **配套：彩球六本**（人物 / 技能 / 踩过的坑 / 东西和文件 / 承诺 / 时间线）。
 * > 每次会话只读**目录**，需要细节再读正文——注入成本是常数，不随记忆增长。
 *
 * ## 这条门禁只有一件事要证明
 *
 * 「不随记忆增长」。其余都是配套：六本齐不齐、标题截不截、空本渲不渲。
 * 所以核心断言是**规模不变性**——同一份目录逻辑喂 10 条和喂 100000 条，
 * 产出的条目数必须一模一样。
 *
 * 这一条如果松了，坏法不明显：库小的时候一切正常，用户用到第三个月开始
 * 变慢、变贵，而那时已经没人记得是这里的问题。
 *
 * 用法：node tool/check_books_catalog.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const mod = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/books.js`);
const { BOOK_IDS, BOOK_SPECS, CATALOG_HEAD, CATALOG_MAX_ENTRIES, buildCatalog, renderCatalog, catalogEntries, bookLabel } =
    mod;

const fail = [];
const ok = [];

// ── 1. 六本齐全，与手册列举一致 ─────────────────────────────────────────
const EXPECTED = ['person', 'skill', 'lesson', 'thing', 'promise', 'timeline'];
if (BOOK_IDS.join(',') === EXPECTED.join(','))
    ok.push(`六本齐全且顺序与手册一致：${BOOK_IDS.map(bookLabel).join(' / ')}`);
else
    fail.push(`六本不对：${JSON.stringify(BOOK_IDS)}`);

// 每一本都要有判据，不能有"列出来但没实现"的本
const noSpec = BOOK_IDS.filter(id => BOOK_SPECS[id] === undefined);
if (noSpec.length === 0)
    ok.push('六本各有查询判据');
else
    fail.push(`这些本没有判据：${noSpec.join(',')}`);

// ── 2. 核心：规模不变性 ─────────────────────────────────────────────────
const mkHeads = n => Object.fromEntries(
    BOOK_IDS.map(id => [id, Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}`, title: `条目${i}` }))]),
);
const mkCounts = n => Object.fromEntries(BOOK_IDS.map(id => [id, n]));

const small = buildCatalog(mkCounts(10), mkHeads(10));
const huge = buildCatalog(mkCounts(100000), mkHeads(100000));
const tiny = buildCatalog(mkCounts(1), mkHeads(1));

if (huge.cost === small.cost && huge.cost === CATALOG_MAX_ENTRIES)
    ok.push(`规模不变：10 条与 10 万条的目录成本相同（都是 ${huge.cost}）`);
else
    fail.push(`目录成本随库增长：10 条 → ${small.cost}，10 万条 → ${huge.cost}`);

// 空库到小库之间变动是正常的（空本不渲染），但不能超过上界
if (tiny.cost <= CATALOG_MAX_ENTRIES && small.cost <= CATALOG_MAX_ENTRIES)
    ok.push(`任何规模都不超过上界 ${CATALOG_MAX_ENTRIES}`);
else
    fail.push('目录成本超过上界');

if (CATALOG_MAX_ENTRIES === BOOK_IDS.length * CATALOG_HEAD)
    ok.push(`上界 = 六本 × 每本 ${CATALOG_HEAD} 条 = ${CATALOG_MAX_ENTRIES}`);
else
    fail.push(`上界算错：${CATALOG_MAX_ENTRIES}`);

// 每本给的条数是定值，不是"取全部"
if (CATALOG_HEAD <= 5)
    ok.push(`每本头 ${CATALOG_HEAD} 条（定值，不随库增长）`);
else
    fail.push(`每本头 ${CATALOG_HEAD} 条偏大，目录成本会失控`);

// ── 3. 目录只放 id 与标题，正文不进 ─────────────────────────────────────
const longRows = [{ id: 'x', title: '标'.repeat(200) }];
const entry = catalogEntries(longRows)[0];
if (entry.title.length <= 41 && /…$/.test(entry.title))
    ok.push('超长标题被截断（不会把正文当标题塞进目录）');
else
    fail.push(`标题未截断：${entry.title.length} 字`);

const rowWithBody = [{ id: 'y', title: '', content: '正文'.repeat(500) }];
const bodyEntry = catalogEntries(rowWithBody)[0];
if (bodyEntry.title.length <= 41)
    ok.push('缺 title 时从正文取前若干字并截断');
else
    fail.push('缺 title 时正文原样塞进目录');

// 目录条目不能带 content/text 之类的大字段
const keysOnly = Object.keys(entry).sort().join(',');
if (keysOnly === 'id,title')
    ok.push('目录条目只有 id 与 title 两个字段');
else
    fail.push(`目录条目带了额外字段：${keysOnly}`);

// ── 4. 截断要标出来 ─────────────────────────────────────────────────────
if (huge.truncated.length === BOOK_IDS.length)
    ok.push('每本被截断时都标出（total 与 shown 都在）');
else
    fail.push(`截断标记不对：${huge.truncated.length}/${BOOK_IDS.length}`);

const tr = huge.truncated[0];
if (tr.total === 100000 && tr.shown === CATALOG_HEAD)
    ok.push('截断里同时给出总数与显示数');
else
    fail.push(`截断信息不全：${JSON.stringify(tr)}`);

// 没超的不该被标截断
const notTruncated = buildCatalog({ person: 2 }, { person: [{ id: '1', title: 'a' }, { id: '2', title: 'b' }] });
if (!notTruncated.truncated.some(item => item.book === 'person'))
    ok.push('没超 head 的本不标截断');
else
    fail.push('没超 head 也被标了截断');

// ── 5. 空本不渲染 ───────────────────────────────────────────────────────
const empty = buildCatalog({}, {});
if (renderCatalog(empty) === '')
    ok.push('空库渲染成空串（不产生噪声行）');
else
    fail.push(`空库渲染出内容：${JSON.stringify(renderCatalog(empty))}`);

const partial = buildCatalog({ person: 2, promise: 1 }, {
    person: [{ id: '1', title: '张三' }, { id: '2', title: '李四' }],
    promise: [{ id: '3', title: '周三交稿' }],
});
const partialText = renderCatalog(partial);
if (partialText.includes('人物 2 条') && partialText.includes('张三') && !partialText.includes('技能'))
    ok.push('只有有内容的本出现在目录里');
else
    fail.push(`目录渲染不对：${JSON.stringify(partialText)}`);

// ── 6. 「东西和文件」借 misc，必须标明 ──────────────────────────────────
//
// 这一本在 11 个寿命类别与 5 个 kind 里都没有对应项。硬映射到 misc 会把它和
// 最没价值的杂项混在一起，所以标 fallback——让读的人知道边界是虚的，
// 而不是以为它有专门的存储。
if (BOOK_SPECS.thing.fallback === true && typeof BOOK_SPECS.thing.note === 'string')
    ok.push(`「东西和文件」标了 fallback 并说明原因：${BOOK_SPECS.thing.note}`);
else
    fail.push('「东西和文件」没有标 fallback——借 misc 却装作有专门存储');

const thingBook = buildCatalog({ thing: 5 }, { thing: [{ id: '1', title: '那把伞' }] })
    .books.find(book => book.id === 'thing');
if (thingBook?.fallback === true)
    ok.push('目录里这一本带 fallback 标记');
else
    fail.push('目录里这一本没带 fallback 标记');

if (/借 misc/.test(renderCatalog(buildCatalog({ thing: 5 }, { thing: [{ id: '1', title: '伞' }] }))))
    ok.push('渲染时把「借 misc，边界是虚的」写出来');
else
    fail.push('渲染时没写出这一本的来源缺陷');

// 其余五本不该带 fallback
const otherFallbacks = ['person', 'skill', 'lesson', 'promise', 'timeline'].filter(id => BOOK_SPECS[id].fallback === true);
if (otherFallbacks.length === 0)
    ok.push('其余五本都有专门的存储位置');
else
    fail.push(`这些本该有专门位置却标了 fallback：${otherFallbacks.join(',')}`);

// ── 7. 判据要和真实存储对得上 ───────────────────────────────────────────
const fs = await import('node:fs');
const typesSource = fs.readFileSync(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/types.js`, 'utf8');
const cats = (typesSource.match(/MEMORY_CATEGORIES = \[([\s\S]*?)\]/)?.[1] ?? '').replace(/[\s']/g, '');
const kinds = (typesSource.match(/MEMORY_KINDS = \[([\s\S]*?)\]/)?.[1] ?? '').replace(/[\s']/g, '');
const usedCategories = [...new Set(Object.values(BOOK_SPECS).map(spec => spec.where.category).filter(Boolean))];
const usedKinds = [...new Set(Object.values(BOOK_SPECS).map(spec => spec.where.kind).filter(Boolean))];
const badCat = usedCategories.filter(c => !cats.split(',').includes(c));
const badKind = usedKinds.filter(k => !kinds.split(',').includes(k));
if (badCat.length === 0 && badKind.length === 0)
    ok.push(`判据用的 category/kind 都真实存在（${[...usedCategories, ...usedKinds].join('/')}）`);
else
    fail.push(`判据引用了不存在的值：category=${badCat.join(',')} kind=${badKind.join(',')}`);

// 时间线要指向 memory_timeline 表，不是 memory_fact
if (BOOK_SPECS.timeline.table === 'memory_timeline')
    ok.push('时间线查 memory_timeline 表');
else
    fail.push(`时间线查的是 ${BOOK_SPECS.timeline.table}`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 彩球六本：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 彩球六本门禁通过（${ok.length} 项断言）`);
process.exit(0);
