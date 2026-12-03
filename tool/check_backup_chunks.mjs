#!/usr/bin/env node
/**
 * 备份分片门禁（手册 §6.2）。
 *
 * > | 分片 | 整包按 **16 MB** 切分，传完逐片核对；保留最近 **7 套**（≈14 天） |
 * > | 恢复 | 下载 → 逐片校验 → 拼包 → 整包校验 → 解包 → 铺回原位 → 自检 |
 *
 * ## 为什么单独一条
 *
 * `ondra-snapshot` 做的是一件事：SQLite `VACUUM INTO` 出本地快照，KEEP=3。
 * 那是**同一台机器上的恢复点**。手册 §6.2 说的是另一件事：**把包拿走**——
 * 切 16 MB 分片传出去、逐片验、留 7 套。两件事都会"备份"，但一个丢了硬盘就没了，
 * 另一个不会。原来只有前者，后者一行没有。
 *
 * ## 钉住的三件事
 *
 * 1. **16 MB 与 7 套是手册写死的数**，不是可调参数。改成 100 MB 会切出下不动的
 *    分片，改成 3 套会只剩六天历史——都不会报错。
 * 2. **丢片要单独报**。少一片和坏一片的处理完全不同：前者重传那一片，后者可能
 *    整包重做。混成一句"校验失败"，运维只能整套重来。
 * 3. **永不删光**。`keep=0` 也至少留一套——备份工具把最后一份删掉是最难恢复的故障。
 *
 * 用法：node tool/check_backup_chunks.mjs
 */
const ONDRA = new URL('../plugin-profile/node_modules/@ondra', import.meta.url).pathname.replace(/\/$/, '');
const { planChunks, verifyChunks, rotateSets, CHUNK_BYTES, KEEP_SETS } =
    await import(`${ONDRA}/cordis-plugin-ondra-snapshot/lib/pack.js`);

const fail = [];
const ok = [];
const MB = 1024 * 1024;

// ── 1. 两个手册常数 ─────────────────────────────────────────────────────
if (CHUNK_BYTES === 16 * MB)
    ok.push('单片上限 = 16 MB');
else
    fail.push(`单片上限是 ${CHUNK_BYTES}，应为 ${16 * MB}（16 MB）`);

if (KEEP_SETS === 7)
    ok.push('保留套数 = 7');
else
    fail.push(`保留套数是 ${KEEP_SETS}，应为 7`);

// ── 2. 切分边界 ─────────────────────────────────────────────────────────
const sum = list => list.chunks.map(chunk => chunk.bytes).join(',');
const cases = [
    ['小包合成一片', [{ path: 'a', bytes: 1 * MB }, { path: 'b', bytes: 2 * MB }], 1],
    ['正好 16 MB 一片', [{ path: 'a', bytes: 8 * MB }, { path: 'b', bytes: 8 * MB }], 1],
    ['超 1 MB 就另起一片', [{ path: 'a', bytes: 8 * MB }, { path: 'b', bytes: 9 * MB }], 2],
    ['32 MB 两文件分两片', [{ path: 'a', bytes: 16 * MB }, { path: 'b', bytes: 16 * MB }], 2],
];
let bad = 0;
for (const [name, files, want] of cases) {
    const got = planChunks(files).chunks.length;
    if (got !== want) {
        bad += 1;
        fail.push(`${name}：切出 ${got} 片，应 ${want}`);
    }
}
if (bad === 0)
    ok.push(`切分边界 ${cases.length} 个正确（含正好 16 MB 不多切）`);

// 单片都不能超上限
const bigPlan = planChunks([{ path: 'x', bytes: 5 * MB }, { path: 'y', bytes: 5 * MB }, { path: 'z', bytes: 5 * MB }]);
if (bigPlan.chunks.every(chunk => chunk.bytes <= CHUNK_BYTES))
    ok.push('任何一片都不超过 16 MB');
else
    fail.push(`有片超过上限：${sum(bigPlan)}`);

// 总字节不能丢：装进去的必须等于进来的
const inBytes = [5, 5, 5].reduce((a, b) => a + b, 0) * MB;
if (bigPlan.totalBytes === inBytes)
    ok.push('总字节守恒（不因装片丢数据）');
else
    fail.push(`总字节 ${bigPlan.totalBytes} ≠ 输入 ${inBytes}`);

// ── 3. 单文件超片：必须切成续片并标 part/parts ──────────────────────────
//
// 记忆库的 .db 经常几百 MB，这是唯一必须跨片的情形。标了 part/parts，
// 恢复端才能判断「还差几段」；不标就只能靠字节数猜。
const huge = planChunks([{ path: 'big.db', bytes: 40 * MB }]);
if (huge.chunks.length === 3)
    ok.push('40 MB 单文件切成 3 续片');
else
    fail.push(`40 MB 单文件切成 ${huge.chunks.length} 片，应 3`);

const parts = huge.chunks.map(chunk => chunk.pieces[0]);
if (parts.every((piece, i) => piece.part === i + 1 && piece.parts === 3))
    ok.push('续片按 part/parts 标注（1/3、2/3、3/3）');
else
    fail.push(`续片标注不对：${JSON.stringify(parts.map(p => `${p.part}/${p.parts}`))}`);

if (parts[0].continues === true && parts[1].continues === true && parts[2].continues === undefined)
    ok.push('只有前两段标 continues（最后一段是结尾）');
else
    fail.push(`continues 标错：${JSON.stringify(parts.map(p => p.continues))}`);

if (huge.oversized.join(',') === 'big.db')
    ok.push('超片文件被记进 oversized');
else
    fail.push(`oversized 是 ${JSON.stringify(huge.oversized)}，应为 ['big.db']`);

// ── 4. 逐片核对：丢片与坏片要分开报 ─────────────────────────────────────
const plan = planChunks([{ path: 'a', bytes: 10 * MB }, { path: 'b', bytes: 10 * MB }]);
const allGood = plan.chunks.map(chunk => ({ index: chunk.index, bytes: chunk.bytes, sha256: 'a'.repeat(64) }));
if (verifyChunks(plan, allGood).ok === true)
    ok.push('全齐时校验通过');
else
    fail.push('全齐时校验没通过');

const missingOne = verifyChunks(plan, allGood.filter(item => item.index !== 1));
if (missingOne.ok === false && missingOne.missing.join(',') === '1')
    ok.push('丢片被单独报出（missing=[1]，不是笼统的「校验失败」）');
else
    fail.push(`丢片报错不对：${JSON.stringify(missingOne)}`);

const badBytes = verifyChunks(plan, allGood.map(item => (item.index === 2 ? { ...item, bytes: 1 } : item)));
if (badBytes.ok === false && badBytes.mismatched.length === 1 && badBytes.mismatched[0].index === 2)
    ok.push('片大小不符时指出是哪一片、期望多少');
else
    fail.push(`片大小不符报错不对：${JSON.stringify(badBytes)}`);

const emptyHash = verifyChunks(plan, allGood.map(item => (item.index === 1 ? { ...item, sha256: '' } : item)));
if (emptyHash.ok === false && emptyHash.mismatched.length === 1)
    ok.push('缺 sha256 也算不合格（不能空着就过）');
else
    fail.push('缺 sha256 时未报不合格');

const extraPiece = verifyChunks(plan, [...allGood, { index: 99, bytes: 1, sha256: 'b'.repeat(64) }]);
if (extraPiece.extra.join(',') === '99')
    ok.push('多余的片被单独列出');
else
    fail.push(`多余片未列出：${JSON.stringify(extraPiece.extra)}`);

// ── 5. 轮转：留 7 套，且永不删光 ────────────────────────────────────────
const sets = Array.from({ length: 9 }, (_, i) => ({ name: `s${i}`, at: 1000 + i }));
const rotated = rotateSets(sets, 7);
if (rotated.keep.length === 7 && rotated.drop.length === 2)
    ok.push('9 套留 7 套、删 2 套');
else
    fail.push(`轮转结果 ${rotated.keep.length} 留 / ${rotated.drop.length} 删`);

// 留下的是最新的 7 套（s2..s8），删掉最旧的 s0、s1
if (rotated.keep.map(item => item.name).join(',') === 's8,s7,s6,s5,s4,s3,s2'
    && rotated.drop.map(item => item.name).join(',') === 's0,s1')
    ok.push('留下最新的 7 套，删最旧的（按 at 倒序）');
else
    fail.push(`轮转顺序不对：keep=${rotated.keep.map(i => i.name)} drop=${rotated.drop.map(i => i.name)}`);

// 删的顺序必须是旧到新：恢复不了的时候，先删掉最新的最要命
if (rotated.drop[0].at < rotated.drop[rotated.drop.length - 1].at)
    ok.push('删除列表按旧到新（不会先删最新一套）');
else
    fail.push('删除列表不是按旧到新');

for (const keepArg of [0, -3, undefined, 1.5]) {
    if (rotateSets(sets, keepArg).keep.length < 1)
        fail.push(`keep=${String(keepArg)} 时把备份删光了`);
}
if (!fail.some(line => /删光/.test(line)))
    ok.push('keep 非正数时仍至少留 1 套（永不删光）');

// 不足 7 套时不能多删
if (rotateSets([{ name: 'only', at: 1 }], 7).drop.length === 0)
    ok.push('不足 7 套时不删任何一套');
else
    fail.push('不足 7 套时仍在删');

// ── 6. 非法输入不抛错 ───────────────────────────────────────────────────
let threw = false;
try {
    planChunks(null);
    planChunks([{ path: 'a', bytes: 1 }], 0);
    verifyChunks(null, null);
    rotateSets(null, 7);
}
catch (error) {
    threw = true;
    fail.push(`非法输入抛错：${error?.message ?? error}`);
}
if (!threw)
    ok.push('非法输入一律返回空结果，不抛错');

for (const line of ok)
    console.log(`OK  ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 备份分片：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 备份分片门禁通过（${ok.length} 项断言）`);
process.exit(0);
