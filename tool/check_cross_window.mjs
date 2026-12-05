#!/usr/bin/env node
/**
 * §6.7.2 四条跨窗回归门禁。
 *
 * 手册给的四条「可直接照搬」的回归测试里，两条依赖尚未实现的层：
 *
 *   1. 工作侧写入一条 → 角色注入里不出现          ← 可测（靠 `by` 与 scope）
 *   2. 角色问「你看到我在改什么代码吗」→ 答「看不到」  ← 阻塞于 L2 文件边界
 *   3. 工作会话 `memory_brief` → 读不到角色私密条目   ← 可测（靠 scope）
 *   4. 角色账号下线 → 系统只报错，**不换号**          ← 阻塞于 L3 账号绑定
 *
 * 本门禁把 1 与 3 做成**具名断言**，2 与 4 记为 SKIP 并打印原因。
 *
 * 为什么不假装 2、4 通过：它们是「角色会不会冒充人」这类问题的唯一检查手段，
 * 报一个假绿等于把这个问题从看板上抹掉。SKIP 会出现在输出里，跑的人看得见。
 *
 * 用法：node tool/check_cross_window.mjs
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const ONDRA = join(REPO, 'plugin-profile/node_modules/@ondra');
const REAL_DB = join(process.env.HOME ?? '', '.ondra/user/ondra.db');
/** 手册 §6.7.2 注入口径：只取她写的（`by='model'`），且排除 group。 */
const INJECT_SCOPES = ['private', 'owner', 'public'];
// 本次用的库来源：real-db（从用户真库备份）或 fresh（干净空库，CI 走这条）。
let seeded = 'real-db';

const fail = [];
const ok = [];
const skip = [];
const warn = [];

async function main() {
    const dir = mkdtempSync(join(tmpdir(), 'ondra-crosswin-'));
    const db = join(dir, 'ondra.db');
    try {
        try {
            execFileSync('sqlite3', [REAL_DB, `.backup '${db}'`], { stdio: 'pipe' });
        }
        catch {
            // CI 的 runner 上没有用户真库。MemoryRepository.ensure() 自带建表与
            // 补列，空库一样能跑出完整 schema；这里判失败等于让门禁永远只能在
            // 作者本机变绿。
            if (existsSync(db)) rmSync(db, { force: true });
            seeded = 'fresh';
        }
        const { openDatabase, loadSqliteModule } = await import(`${ONDRA}/cordis-plugin-ondra-store-sqlite/lib/open.js`);
        const loaded = loadSqliteModule();
        const mod = loaded.module ?? loaded;
        const { SqliteStore } = await import(`${ONDRA}/cordis-plugin-ondra-store-sqlite/lib/port.js`);
        const opened = openDatabase({ path: db, busyTimeoutMs: 5000, foreignKeys: true, journalMode: 'wal', synchronous: 'normal', tightenPermissions: false }, mod);
        const port = new SqliteStore(opened.db, db, db, {
            journalMode: opened.journalMode, foreignKeys: opened.foreignKeys,
            synchronous: opened.synchronous, busyTimeoutMs: 5000,
        }, opened.fts5);
        const { MemoryRepository } = await import(`${ONDRA}/cordis-plugin-ondra-memory-core/lib/repository.js`);
        const log = { info() {}, warn() {}, debug() {}, error() {} };
        const now = Date.now();
        const repo = new MemoryRepository(port, {
            maxTextChars: 200, maxSummaryChars: 80, defaultChannel: 'desktop', scoreOnWrite: true,
            longTermBaseHours: 24, channelAnchorDays: 7, maxHitBoost: 1, maxSelectRows: 400,
        }, log, () => now);
        repo.ensure();
        if (repo.unavailable) {
            fail.push(`schema 建不起来（${repo.unavailable}，库来源：${seeded}）`);
            return;
        }

        // ── 回归 1：工作侧写入一条 → 角色注入里不出现 ──────────────────────
        //
        // 「工作侧」在本仓的判据是 `by !== 'model'`：注入端只取她写的，
        // 别人（user / system / import）写的条目一律不进角色提示词。
        // 两条都写 private，只有作者不同——这样失败只可能是 by 过滤没生效，
        // 不会和 scope 混淆。
        const workSide = repo.addFact({
            text: '工作侧的私事：正在改 Ondra 的注入链',
            category: 'event',
            by: 'user',
            chatId: 'private:work',
            source: 'panel',
        });
        const roleSide = repo.addFact({
            text: '角色侧的事：今天想早点睡',
            category: 'event',
            by: 'model',
            chatId: 'private:role',
            source: 'panel',
        });
        const injected = new Set(repo.listFacts({ scopes: INJECT_SCOPES, authoredBy: 'model', limit: 400 }).map(f => f.id));
        if (injected.has(workSide.id)) {
            fail.push(`回归 1：工作侧写入（by=user）出现在角色注入面——工作内容漏进了角色记忆`);
        }
        else {
            ok.push('回归 1：工作侧写入（by=user）不进角色注入面');
        }
        // 反向：角色自己写的那条必须进。少了这条，「全都不过滤」也能让上面通过。
        if (injected.has(roleSide.id)) {
            ok.push('回归 1 反向：角色自己写的（by=model）在注入面内');
        }
        else {
            fail.push(`回归 1 反向：角色自己写的条目（by=model, scope=private）不在注入面——注入面把自己写的也滤掉了`);
        }

        // ── 回归 3：工作会话 memory_brief → 读不到角色私密条目 ─────────────
        //
        // `memory_brief` 走的是 `listFacts` 的只读视图。这里验两件事：
        //   a) 角色私密条目在只读视图里读得到（否则「她自己都读不到」）；
        //   b) 工作侧条目不出现（与回归 1 同源，但走另一条查询路径）。
        const briefInWork = new Set(repo.listFacts({ scopes: ['private', 'public'], limit: 400 }).map(f => f.id));
        if (briefInWork.has(roleSide.id))
            ok.push('回归 3：角色私密条目在 private/public 只读视图内');
        else
            fail.push('回归 3：角色私密条目在 private/public 视图里读不到——视图连她自己都读不到');
        const briefAuthored = new Set(repo.listFacts({ scopes: INJECT_SCOPES, authoredBy: 'model', limit: 400 }).map(f => f.id));
        if (briefAuthored.has(workSide.id))
            fail.push('回归 3：工作侧条目出现在「只取她写的」视图——两个查询口径不一致');
        else
            ok.push('回归 3 反向：工作侧条目不在「只取她写的」视图');

        // ── 回归 3 附加：private 档内部能否按会话区分 ──────────────────────
        //
        // 实测结论（不是猜测）：`memory_fact` 不落 `chatId`，写入时 `derivedScope()`
        // 把 chatId 派生成 `scope` 就丢掉了原值。于是两个**不同**私聊各自派生
        // `private`，在同一个注入面里**互相可见**——A 的私事会进 B 的提示词。
        //
        // 这与 §6.7.3 C4/C6（群记忆漏进私聊）是同一类问题，只是发生在
        // private ↔ private 之间。修它要给 `memory_fact` 加 `chatId` 列，
        // 属于手册「零迁移」承诺之外的产品决策，所以这里**只报事实、不改断言**：
        // 一旦真的按会话隔离了，这条 WARN 会自己消失。
        const otherPrivate = repo.addFact({
            text: '另一个私聊的事：这里不该被第三者读到',
            category: 'event',
            by: 'model',
            chatId: 'private:another',
            source: 'panel',
        });
        const seat = repo.listFacts({ scopes: INJECT_SCOPES, authoredBy: 'model', limit: 400 }).map(f => f.id);
        if (seat.includes(roleSide.id) && seat.includes(otherPrivate.id)) {
            warn.push('回归 3 附加：两个不同私聊的条目在同一注入面互相可见（`memory_fact` 不落 chatId，'
                + 'private 档无法按会话区分；修法要给表加 chatId 列，属零迁移之外）');
        }
        else {
            ok.push('回归 3 附加：private 档能按会话区分（不同私聊条目不互相可见）');
        }

        // ── 回归 2、4：依赖未实现的层，如实跳过 ──────────────────────────
        skip.push('回归 2（角色问代码 → 答「看不到」）：阻塞于 L2 文件边界未实现（代码目录只读 / 角色工作区限定）');
        skip.push('回归 4（角色账号下线 → 只报错不换号）：阻塞于 L3 账号绑定未实现（状态文件 / 重连不回退）');

        port.close?.();
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

await main();

for (const line of skip)
    console.log(`SKIP ${line}`);
for (const line of warn)
    console.log(`WARN ${line}`);
if (fail.length > 0) {
    console.error(`FAIL 跨窗回归：${fail.length} 项失败 / ${ok.length} 项通过 / ${skip.length} 项跳过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 跨窗回归：${ok.length} 项通过 / ${skip.length} 项跳过 / ${warn.length} 项警告（依赖 L2、L3 未实现）`);
for (const line of ok)
    console.log(`   ${line}`);
process.exit(0);
