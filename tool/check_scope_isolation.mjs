#!/usr/bin/env node
/**
 * §6.7.4 scope 隔离门禁。
 *
 * 上一轮（F67）发现的真实缺陷：`derivedScope()` 不认 `meta.chatId`，
 * 群记忆被静默标成 `private`，于是进了私聊注入面。修好之后必须有门禁守着——
 * 这种缺陷**不会报错**，只会让「群里说的事」出现在私聊里。
 *
 * 判定方式：造三种窗口各一条事实，按 `loadCorpus` 用的 scope 集合取一次，
 * 断言「该看见的看见、不该看见的不在」。用真库 .backup 副本，不碰原库。
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const ONDRA = join(REPO, 'plugin-profile/node_modules/@ondra');
const REAL_DB = join(process.env.HOME ?? '', '.ondra/user/ondra.db');
const INJECT_SCOPES = ['private', 'owner', 'public'];
// 本次用的库来源：real-db（从用户真库备份）或 fresh（干净空库，CI 走这条）。
let seeded = 'real-db';

const fail = [];
const ok = [];

async function main() {
    const dir = mkdtempSync(join(tmpdir(), 'ondra-scope-'));
    const db = join(dir, 'ondra.db');
    try {
        try {
            execFileSync('sqlite3', [REAL_DB, `.backup '${db}'`], { stdio: 'pipe' });
        }
        catch {
            // CI 上没有用户真库（runner 是干净的）。MemoryRepository.ensure()
            // 自己带建表与补列，空库也能得到完整 schema，所以这里不该判失败：
            // 之前正是这条路径让 gates 在 CI 上长期红灯，本地却是绿的。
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

        const cases = [
            { key: 'private-top', chatId: 'private:111' },
            { key: 'private-meta', meta: { chatId: 'private:222' } },
            { key: 'group-top', chatId: 'group:999' },
            { key: 'group-meta', meta: { chatId: 'group:888' } },
            { key: 'qzone', chatId: 'qzone' },
            { key: 'event', source: 'event' },
        ];
        const made = {};
        for (const c of cases) {
            const input = { text: `隔离门禁 ${c.key} ${now}`, category: 'misc', kind: 'fact' };
            if (c.chatId !== undefined) input.chatId = c.chatId;
            if (c.meta !== undefined) input.meta = c.meta;
            if (c.source !== undefined) input.source = c.source;
            const fact = repo.addFact(input);
            const row = port.get('memory_fact', { id: fact.id });
            made[c.key] = { id: fact.id, scope: row?.scope };
        }

        const expected = {
            'private-top': 'private',
            'private-meta': 'private',
            'group-top': 'group',
            'group-meta': 'group',
            qzone: 'public',
            event: 'public',
        };
        for (const [key, want] of Object.entries(expected)) {
            const got = made[key]?.scope;
            if (got === want)
                ok.push(`${key} → ${got}`);
            else
                fail.push(`${key} 的 scope 应为 ${want}，实际 ${JSON.stringify(got)}（§6.7.3 C4/C6 成因）`);
        }

        // 注入面必须排除 group：这是 loadCorpus 的 scope 集合。
        const visible = new Set(repo.listFacts({ scopes: INJECT_SCOPES, authoredBy: 'model', limit: 400 }).map((f) => f.id));
        for (const key of ['private-top', 'private-meta', 'qzone', 'event']) {
            if (visible.has(made[key].id))
                ok.push(`${key} 在注入面内`);
            else
                fail.push(`${key}（scope=${made[key].scope}）不在注入面内，注入面漏了本该注入的记忆`);
        }
        for (const key of ['group-top', 'group-meta']) {
            if (visible.has(made[key].id))
                fail.push(`${key}（scope=${made[key].scope}）出现在私聊注入面——群记忆泄漏进私聊`);
            else
                ok.push(`${key} 被注入面排除`);
        }
        port.close?.();
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

await main();

if (fail.length > 0) {
    console.error(`FAIL scope 隔离：${fail.length} 项`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK scope 隔离：${ok.length} 项断言全过（注入面 scopes=${INJECT_SCOPES.join('/')}，group 已排除，库来源 ${seeded}）`);
console.log(`   ${ok.join('；')}`);
process.exit(0);