#!/usr/bin/env node
/**
 * 人设热换门禁（手册 §11「人设修改：下一轮生效」）。
 *
 * ## 这条门禁锁的是一个静默失效
 *
 * 人格内核有装配缓存，键原来是 `id@version`。`version` 取自人物卡 front matter，
 * 而**大多数人物卡根本没写**（空串）。于是：
 *
 * | 场景 | 改之前 | 应该 |
 * | --- | --- | --- |
 * | 人物卡写了 version，改 SKILL.md 又改了 version | 生效 | 生效 |
 * | 人物卡没写 version，改 SKILL.md | **永不生效** | 生效 |
 *
 * 后者的症状是「改了人设她不听」，界面上一切正常，日志里一个错都没有——
 * 因为从缓存的视角看，什么都没有变。
 *
 * 所以键改成了 `id@version@stamp`，`stamp` 由加载器按包的大小与修改时刻算。
 * 这条门禁断言的就是「没写 version 的人设改文件后必须重新组装」。
 *
 * 用法：node tool/check_persona_hot_reload.mjs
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

const { PersonaCoreRepository } = await import(`${ONDRA}/cordis-plugin-ondra-persona-core/lib/service.js`);
const { completeConfig } = await import(`${ONDRA}/cordis-plugin-ondra-persona-core/lib/settings.js`);

const SKILL_OLD = `---
name: 阿岚
---

# 内核

她说话短，先想再答。

## 槽位
`;
const SKILL_NEW = `---
name: 阿岚
---

# 内核

她说话短，先想再答；改口之后会补一句「我上次说错了」。

## 槽位
`;

const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };

/**
 * 造一个加载器桩。
 * @param version 人物卡里写的 version（空串＝没写，这是关键场景）。
 */
function makeLoader(version) {
    const state = { text: SKILL_OLD, stamp: '100:1700000000', version };
    const detail = () => ({
        id: 'alan',
        name: '阿岚',
        displayName: '阿岚',
        version: state.version,
        role: 'user',
        rootKind: 'user',
        archivePath: '/tmp/alan.ondra.zip',
        archiveName: 'alan.ondra.zip',
        triggerWords: [],
        tags: [],
        tagsSource: 'none',
        language: 'zh',
        skillChars: Array.from(state.text).length,
        fileCount: 1,
        archiveBytes: 100,
        stamp: state.stamp,
        profile: {},
        source: {},
        structure: {},
        safety: {},
        license: {},
        declaredFiles: {},
        files: [{ path: 'SKILL.md', bytes: 100, declared: true }],
    });
    return {
        state,
        get: id => (id === 'alan' ? detail() : undefined),
        activeId: () => 'alan',
        active: () => detail(),
        readText: () => state.text,
    };
}

// ── 1. 没写 version 的人设：改文件必须生效 ──────────────────────────────
const loader = makeLoader('');
const repo = new PersonaCoreRepository(() => loader, log, completeConfig({ personaId: 'alan' }));

const first = repo.compose({ personaId: 'alan' });
check(first !== undefined, '首次组装拿得到内核', '首次组装就拿不到（桩就不对，先查这个）');
check(first?.sections?.[0]?.text?.includes('先想再答'), '首次内核是旧文本', '首次内核文本不对');

// 同一个 id、同一个（空的）version，只改文件：stamp 与正文一起变。
loader.state.text = SKILL_NEW;
loader.state.stamp = '140:1700000900';

const second = repo.compose({ personaId: 'alan' });
check(
    second?.sections?.[0]?.text?.includes('我上次说错了'),
    '没写 version 的人设改 SKILL.md 后下一轮就生效',
    `改了文件仍是旧内核（缓存没失效）：${JSON.stringify(second?.sections?.[0]?.text?.slice(0, 24))}`,
);
// 比较的是**缓存条目**（`ensure` 的返回值），不是 `compose` 的产物：
// `compose` 每次都包一层新对象（它要按 relation/overrides 现拼两段），
// 拿它的引用来判缓存命中与否，永远都会「不相等」，那条断言等于什么都没验。
const entryAfterEdit = repo.ensure('alan');
check(entryAfterEdit !== undefined && entryAfterEdit.view.personaId === 'alan', '改文件后仍能组装（新条目有效）', '改文件后组装不出来');

// ── 2. 文件没变就不能白重组装 ──────────────────────────────────────────
const e1 = repo.ensure('alan');
const e2 = repo.ensure('alan');
check(e1 === e2, '文件没变时命中同一条缓存（不做无谓重组装）', '文件没变却重新组装了');

// ── 3. 写不写 version 都走同一条路 ─────────────────────────────────────
const versioned = makeLoader('1.2.0');
const repo2 = new PersonaCoreRepository(() => versioned, log, completeConfig({ personaId: 'alan' }));
const a = repo2.ensure('alan');
versioned.state.text = SKILL_NEW;
versioned.state.stamp = '140:1700000900';
const b = repo2.ensure('alan');
check(b !== a, '写了 version 的人设同样按指纹失效', '写了 version 的人设改文件后没失效');

// ── 4. 换人不带旧人的内核 ──────────────────────────────────────────────
const twoPeople = makeLoader('');
twoPeople.state.text = SKILL_OLD;
const repo3 = new PersonaCoreRepository(() => {
    const base = twoPeople;
    return {
        ...base,
        get: id => (id === 'alan' || id === 'suyu' ? { ...base.get('alan'), id, stamp: id === 'alan' ? '100:1' : '100:2' } : undefined),
        activeId: () => 'alan',
        readText: (id, file) => {
            void file;
            return id === 'suyu' ? SKILL_NEW : SKILL_OLD;
        },
    };
}, log, completeConfig({ personaId: 'alan' }));
const alanView = repo3.compose({ personaId: 'alan' });
const suyuView = repo3.compose({ personaId: 'suyu' });
check(alanView?.personaId === 'alan', '甲的内核记着自己是甲', `甲的内核 personaId=${alanView?.personaId}`);
check(suyuView?.personaId === 'suyu', '乙的内核记着自己是乙（不串号）', `乙的内核 personaId=${suyuView?.personaId}`);
check(
    alanView?.sections?.[0]?.text !== suyuView?.sections?.[0]?.text,
    '两个人的内核文本不同（换人真的换了内核）',
    '两个人的内核文本一样——换人没换内核',
);

/*
 * ── 5. 换人不带成长（§11 后半）──────────────────────────────────────────
 *
 * 成长数据原来是**全局一份**：换个人设，新人格立刻继承了前任的互动次数与漂移历史。
 * 症状是「换人之后她好像已经在跟你处了很久」——基线在界面上是对的，漂移量却没归零。
 * 这里用内存桩按 `where` 过滤，验证两个人设各记各的。
 */
const { EvolveStore } = await import(`${ONDRA}/cordis-plugin-ondra-persona-evolve/lib/store.js`);

/** 极简存储桩：只实现 EvolveStore 用到的那几个方法，`where` 支持 eq。 */
function makeMemoryStore() {
    const tables = new Map();
    const rowsOf = name => {
        if (!tables.has(name))
            tables.set(name, new Map());
        return tables.get(name);
    };
    const matches = (row, where) => (where ?? []).every(clause => row[clause.column] === clause.value);
    return {
        provider: 'memory',
        ensureTable: spec => {
            rowsOf(spec.name);
            return { issues: [], added: [], created: true };
        },
        select: (name, query) => [...rowsOf(name).values()].filter(row => matches(row, query?.where)),
        get: (name, key) => rowsOf(name).get(key.id),
        insert: (name, row) => rowsOf(name).set(row.id, { ...row }),
        upsert: (name, row) => rowsOf(name).set(row.id, { ...row }),
        update: (name, key, patch) => {
            const current = rowsOf(name).get(key.id);
            if (current !== undefined)
                rowsOf(name).set(key.id, { ...current, ...patch });
        },
        exec: () => undefined,
    };
}

const memStore = makeMemoryStore();
let currentPersona = 'alan';
const evolve = new EvolveStore(memStore, log, () => currentPersona);
evolve.ensure();

evolve.saveInteractions(5, 1700000000000);
check(evolve.loadInteractions() === 5, '甲记下 5 次互动', `甲记下 ${evolve.loadInteractions()} 次`);
check(evolve.personaId === 'alan', '当前人设是甲', `当前人设是 ${evolve.personaId}`);

currentPersona = 'suyu';
evolve.ensure();
check(evolve.loadInteractions() === 0, '换人之后互动次数从 0 开始（不继承前任）', `换人之后读到了 ${evolve.loadInteractions()} 次`);

evolve.saveInteractions(2, 1700000500000);
check(evolve.loadInteractions() === 2, '乙自己记 2 次', `乙读到 ${evolve.loadInteractions()} 次`);

currentPersona = 'alan';
check(evolve.loadInteractions() === 5, '换回甲仍是 5 次（各自记账，没被覆盖）', `换回甲读到 ${evolve.loadInteractions()} 次`);

// 漂移日志同样按人设隔离
evolve.insertDelta({ id: 'd1', trait: 'warmth', delta: 0.2, reason: '她说想我', source: 'chat', at: 1700001000000, rolledBack: false });
check(evolve.loadDeltas().length === 1, '甲有 1 条漂移', `甲有 ${evolve.loadDeltas().length} 条漂移`);
currentPersona = 'suyu';
check(evolve.loadDeltas().length === 0, '乙看不到甲的漂移（换人不带历史）', `乙看到了 ${evolve.loadDeltas().length} 条漂移`);

if (fail.length > 0) {
    console.error(`FAIL 人设热换：${fail.length} 项不合规 / ${ok.length} 项通过`);
    for (const line of fail)
        console.error(`  - ${line}`);
    process.exit(1);
}
console.log(`OK 人设热换门禁通过（${ok.length} 项断言）`);
process.exit(0);
