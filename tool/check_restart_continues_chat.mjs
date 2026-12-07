#!/usr/bin/env node
/**
 * 重启后还能接着聊门禁（手册 §22「插件与验收：换插件后能力不退化」）。
 *
 * ## 「关掉再打开」到底测什么
 *
 * 手册原话是「安装→关掉→再打开还能续聊」。拆成三件事，只有第三件需要真跑库：
 *
 * 1. **关掉时不崩**：记忆插件不在，对话照跑、注入侧不编记忆 → 已由
 *    `check_memory_off_still_chats.mjs` 钉住。
 * 2. **关掉时不写坏**：不写库就不会写坏，这一条不需要测。
 * 3. **再打开还在**：这一条必须跑**真实文件库**。用 `:memory:` 测等于没测——
 *    内存库在「关掉」的那一刻就消失了，恰好绕过了要验证的东西。
 *
 * 所以本门禁用临时**文件**库：写 → 关连接（等价于插件卸载 / 进程退出）→
 * 重新打开同一个文件 → 读。读得回来，才叫「续聊」。
 *
 * 用法：node tool/check_restart_continues_chat.mjs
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
    console.error('FAIL 本机 Node 缺少 node:sqlite 内建模块，无法跑真实文件库：' + String(error));
    process.exit(1);
}

const { SqliteStore } = await import(`${ONDRA}/cordis-plugin-ondra-store-sqlite/lib/port.js`);
const { MemoryRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/settings.js`);

const { mkdtempSync, rmSync, existsSync, statSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

const dir = mkdtempSync(join(tmpdir(), 'ondra-restart-'));
const dbPath = join(dir, 'memory.sqlite');

const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
const NOW = Date.UTC(2026, 11, 7, 8, 0, 0);
const settings = completeConfig({});

/** 开一次库（等价于一次进程生命周期）。 */
function openRepo() {
    const db = new DatabaseSync(dbPath);
    const store = new SqliteStore(db, dbPath, dbPath, { journalMode: 'wal' }, true);
    const repo = new MemoryRepository(store, settings, log, () => NOW, {});
    repo.ensure();
    return { db, store, repo };
}

// ── 第一次运行：写两条事实 + 一轮对话 ────────────────────────────────
let first;
try {
    first = openRepo();
}
catch (error) {
    console.error('FAIL 第一次打开库失败：' + String(error));
    rmSync(dir, { recursive: true, force: true });
    process.exit(1);
}

const written = [];
try {
    /*
     * `writeFact(input, rawId, at)` —— 三个参数。第二个是**原始消息 id**
     * （没有就传 undefined），第三个才是时刻；只传两个会把时刻塞进 rawId，
     * 于是 `created_at` 为 null 撞上 NOT NULL。
     */
    written.push(first.repo.writeFact({ text: '用户养了一只三岁的橘猫，叫豆豆', category: 'person', salience: 70 }, undefined, NOW));
    written.push(first.repo.writeFact({ text: '用户下周三要去体检', category: 'plan', salience: 60 }, undefined, NOW));
    // `appendTurn({ turnId, role, text, at })`：字段名是 `text` 不是 `content`；turnId 与 role 都是必填。
    first.repo.appendTurn({ turnId: 't-1', role: 'user', text: '我的猫叫豆豆', at: NOW });
    first.repo.appendTurn({ turnId: 't-2', role: 'assistant', text: '记住了，豆豆', at: NOW + 1000 });
}
catch (error) {
    console.error('FAIL 第一次运行写入失败：' + String(error));
    rmSync(dir, { recursive: true, force: true });
    process.exit(1);
}
check(written.length === 2, '第一次运行写入了两条事实', `只写入 ${written.length} 条`);
check(existsSync(dbPath), '库文件真的落到了磁盘（不是内存库）', '没有生成库文件');

// 关掉：先关连接，再清掉所有引用——这是「插件卸载 / 进程退出」的最小等价物。
first.db.close();
const beforeRows = written.map(record => record?.id).filter(Boolean);
first = undefined;

// ── 第二次运行：重新打开同一个文件 ──────────────────────────────────
let second;
let reopenError = undefined;
try {
    second = openRepo();
}
catch (error) {
    reopenError = error;
}
check(reopenError === undefined, '重新打开同一个库不报错', `重新打开失败：${reopenError?.message}`);

if (second !== undefined) {
    // 1) 数据还在
    const facts = second.repo.searchIndex('豆豆');
    check(facts.length > 0, '重启后按关键词仍搜得到「豆豆」（续聊的前提）', '重启后搜不到「豆豆」');

    /*
     * 用「按 id 逐条取回」而不是 `recentTimeline()`：时间线表只记事件
     * （改口、遗忘、回填），写事实本身不写时间线——拿它当「数据还在」的证据
     * 会把一条正确的实现测成失败。
     */
    const survived = beforeRows.filter(id => second.repo.getFact(id) !== undefined);
    check(
        survived.length === beforeRows.length && beforeRows.length === 2,
        `重启后两条事实都能按 id 原样取回（${survived.length}/${beforeRows.length}）`,
        `重启后只取回 ${survived.length}/${beforeRows.length} 条事实`,
    );

    // 2) 没被当成新库重建
    const issues = second.repo.ensure();
    const rebuilt = issues.some(line => typeof line === 'string' && /重建|新建|缺少/.test(line));
    check(!rebuilt, '重启后没有把已有的库当新库重建（数据没被覆盖）', `重启后 ensure() 报了重建：${issues.join(' / ')}`);

    // 3) 记忆强度还能算（衰减靠 createdAt，不靠进程内状态）
    const target = facts[0];
    let strength;
    try {
        strength = second.repo.strengthOf(target, NOW);
    }
    catch (error) {
        strength = undefined;
    }
    check(
        strength !== undefined && Number.isFinite(strength.strength) && strength.strength > 0,
        '重启后仍算得出记忆强度（不依赖进程内缓存）',
        `重启后算不出强度：${JSON.stringify(strength)}`,
    );

    // 4) 还能继续写（不是只读快照）
    let appended = false;
    try {
        second.repo.appendTurn({ turnId: 't-3', role: 'user', text: '刚重启完，还在吗', at: NOW + 60_000 });
        appended = true;
    }
    catch {
        appended = false;
    }
    check(appended, '重启后还能继续写新的一轮（不是只读快照）', '重启后写不进去');

    // 5) 库文件确实长大了（WAL 落盘）
    const size = statSync(dbPath).size;
    check(size > 0, `库文件大小 ${size} 字节（数据真的在盘上）`, '库文件是 0 字节');

    second.db.close();
}

rmSync(dir, { recursive: true, force: true });

if (fail.length > 0) {
    console.error(`FAIL 重启续聊门禁：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 重启续聊门禁通过（${ok.length} 项断言）`);
process.exit(0);
