#!/usr/bin/env node
/**
 * 旧版目录迁移纪律门禁（手册 §6.2）。
 *
 * > 标记文件 `.migrated-from-dsh` 存在则跳过；逐文件迁移，目标存在只在目标更旧时
 * > 覆盖；写标记 ISO 时间；**不删旧目录**。
 *
 * ## 为什么这四条值得单独一条门禁
 *
 * 每条都对应一种**发生在用户机器上、事后极难查**的丢数据方式：
 *
 * 1. 没有标记 → 第二次启动把用户已经删掉的文件搬回来。用户会以为软件自己长东西。
 * 2. 无条件覆盖 → 用户在新目录改了两天的配置被旧目录那份盖掉。时间戳还是新的，
 *    看起来完全正常，等发现时已经找不到原样。
 * 3. 标记不写时间 → 出问题时没人知道这次迁移是什么时候做的。
 * 4. 删旧目录 → 迁移逻辑一旦有 bug 就没有退路。
 *
 * 第 4 条在实现里是**不给删除函数**，而不是「记得别调」。给一个 `removeOld()`
 * 摆在那里，早晚有人接上。
 *
 * 用法：node tool/check_migrate_mark.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const mod = await import(`${ONDRA}/cordis-plugin-ondra-data-migrate/lib/files.js`);
const { MARK_NAME, shouldSkip, markContent, decideCopy, planFiles, afterMigrate } = mod;

const fail = [];
const ok = [];

// ── 1. 标记文件名是手册写死的字面量 ─────────────────────────────────────
if (MARK_NAME === '.migrated-from-dsh')
    ok.push(`标记文件名 = ${MARK_NAME}`);
else
    fail.push(`标记文件名是 ${String(MARK_NAME)}，应为 .migrated-from-dsh`);

// ── 2. 有标记就跳过 ─────────────────────────────────────────────────────
if (shouldSkip(true).skip === true)
    ok.push('标记存在时跳过迁移');
else
    fail.push('标记存在时没有跳过');

if (shouldSkip(false).skip !== true)
    ok.push('标记不存在时不跳过');
else
    fail.push('标记不存在时却跳过了');

// 只看存在与否，不看内容——写坏的标记也仍然算「迁过」
if (shouldSkip(true).skip === shouldSkip('garbage').skip)
    ok.push('只判存在不判内容（标记写坏也算迁过，宁可少迁一次）');
else
    fail.push('标记内容影响了是否跳过的判断');

// ── 3. 标记写 ISO 时间 ──────────────────────────────────────────────────
const stamp = markContent(1700000000000);
if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(stamp.trim()))
    ok.push(`标记内容是 ISO 8601 时间：${stamp.trim()}`);
else
    fail.push(`标记内容不是 ISO 时间：${JSON.stringify(stamp)}`);

// 非法时间戳不能伪装成当前时间——退成"现在"的话，按标记时间对日志永远对不上
const junk = ['abc', NaN, null, undefined].filter(value => value !== undefined);
let disguised = false;
for (const value of junk) {
    const text = markContent(value).trim();
    if (value === null || typeof value === 'string' || Number.isNaN(value)) {
        if (/^\d{4}-\d{2}-\d{2}T/.test(text)) {
            disguised = true;
            fail.push(`非法时间 ${String(value)} 被伪装成了 ${text}`);
        }
    }
}
if (!disguised)
    ok.push('非法时间戳标成 unknown，不退成当前时间');

if (markContent(undefined).trim() !== 'unknown')
    ok.push('不传时间时用当前时刻（正常路径不写 unknown）');
else
    fail.push('不传时间时却写了 unknown');

// ── 4. 只在目标更旧时覆盖 ───────────────────────────────────────────────
const copyCases = [
    ['目标不存在 → 复制', 100, undefined, 'copy'],
    ['源更新 → 覆盖', 200, 100, 'copy'],
    ['目标更新 → 保留', 100, 200, 'keep'],
    ['时间相同 → 保留', 100, 100, 'keep'],
    ['源时间非法 → 保留（保守）', NaN, 100, 'keep'],
    ['目标时间非法 → 保留（保守）', 100, NaN, 'keep'],
];
let bad = 0;
for (const [name, src, dst, want] of copyCases) {
    const got = decideCopy(src, dst);
    if (got !== want) {
        bad += 1;
        fail.push(`${name}：得 ${got}，应 ${want}`);
    }
}
if (bad === 0)
    ok.push(`覆盖判定 ${copyCases.length} 个边界正确（含时间相同保目标）`);

// 「无条件覆盖」这个错法必须被抓住——它是这四条里最隐蔽的一条
if (decideCopy(100, 200) === 'keep')
    ok.push('目标更新时不会被旧源覆盖');
else
    fail.push('目标更新时被覆盖了——用户两天的改动会被旧目录盖掉');

// ── 5. 计划里三种情况都分开 ─────────────────────────────────────────────
const planned = planFiles([
    { path: 'a', sourceMtime: 200, targetMtime: 100 },
    { path: 'b', sourceMtime: 100, targetMtime: 200 },
    { path: 'c', sourceMtime: 100 },
]);
if (planned.copy.join(',') === 'a,c' && planned.keep.join(',') === 'b')
    ok.push('迁移计划把复制与保留分开列出');
else
    fail.push(`迁移计划不对：copy=${planned.copy} keep=${planned.keep}`);

if (planFiles([{ path: '', sourceMtime: 1 }]).total === 0)
    ok.push('空路径被丢弃（不会往目标目录根上写）');
else
    fail.push('空路径没有被丢弃');

// ── 6. 不删旧目录：接口上就没有删除能力 ─────────────────────────────────
const after = afterMigrate();
if (after.cleanup === 'none')
    ok.push('迁移完成后 cleanup = none（不删旧目录）');
else
    fail.push(`cleanup 是 ${String(after.cleanup)}，应 none`);

if (after.writeMark === true && after.markName === MARK_NAME)
    ok.push('迁移完成后写标记');
else
    fail.push('迁移完成后没有写标记');

/*
 * 这一条查的是「有没有留一个删除口子」。模块里出现 remove/delete/rmdir/unlink
 * 之类的导出，就等于把「不删旧目录」变成一句口头约定。
 */
const forbidden = Object.keys(mod).filter(name => /^(remove|delete|rm|rmdir|unlink|purge|clean)/i.test(name));
if (forbidden.length === 0)
    ok.push('模块没有导出任何删除函数（不删旧目录不是靠自觉）');
else
    fail.push(`模块导出了删除函数：${forbidden.join(',')}`);

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 迁移纪律：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 迁移纪律门禁通过（${ok.length} 项断言）`);
process.exit(0);
