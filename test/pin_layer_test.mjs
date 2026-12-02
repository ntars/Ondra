/**
 * 珍视层（`memory_pin`）：硬上限 10 条 / 单条 300 字，超限**拒绝**，不退化成第二个普通池。
 *
 * 判据（手册 T-P2-03，`Ondra-引擎开发手册.md:988`）：「珍视层硬上限 10 条 / 300 字 →
 * 超限拒绝，不退化成第二个普通池」。
 *
 * 三个必须钉住的行为：
 * 1. 第 11 条钉子被**拒绝**（`pin-full`），表里仍然只有 10 行——上限是存储上限，不是提示。
 * 2. 301 字被**拒绝**（`pin-too-long`），**不截断**：截断 = 收下「差不多的版本」，
 *    珍视层一旦接受半句，它就退化成第二个普通记忆池了。
 * 3. 300 字整**原样收下**，逐字一致；同一条重复钉是刷新、不占第二格。
 *
 * 装箱配额 8 条（§2.6 八块装配 ②）是**另一个数**：那是每轮 prompt 最多装 8 条，不是存储上限。
 * 这里刻意断言 `pinCap === 10`，防止有人把两个数顺手改成一样。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { AuditRepository } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-audit/lib/service.js'
import { AuditError } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-audit/lib/types.js'
import { FIELD_SPECS, completeConfig } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-audit/lib/settings.js'

const SILENT = { info() {}, warn() {}, error() {}, debug() {} }

/** 内存版存储端口：只实现 PinStore 用到的那几个面。 */
function fakeStore() {
  const rows = new Map()
  return {
    provider: 'fake',
    rows,
    ensureTable() {
      return { issues: [] }
    },
    get(_table, where) {
      return rows.get(where.id)
    },
    upsert(_table, row) {
      rows.set(row.id, { ...row })
      return 1
    },
    delete(_table, where) {
      return rows.delete(where.id) ? 1 : 0
    },
    select(_table, options) {
      const list = [...rows.values()]
      const order = options?.orderBy?.[0]
      if (order !== undefined) {
        list.sort((a, b) => (order.direction === 'desc' ? b[order.column] - a[order.column] : a[order.column] - b[order.column]))
      }
      return list
    },
    count() {
      return rows.size
    },
  }
}

/** 记忆内核替身：`getFact` 认得 `f1..f20`。 */
function fakeCore() {
  return {
    available: true,
    getFact(id) {
      return /^f\d+$/.test(id) ? { id, text: `记忆 ${id}` } : undefined
    },
  }
}

/** 造一个可用的审计仓库。 */
function makeRepo() {
  const store = fakeStore()
  const repo = new AuditRepository(store, fakeCore(), undefined, undefined, completeConfig({}), SILENT, () => 1_800_000_000_000)
  assert.equal(repo.ready(), true)
  assert.equal(repo.available, true)
  return { repo, store }
}

test('珍视层上限是 10 条，不是装箱配额的 8 条', () => {
  assert.equal(FIELD_SPECS.pinCap.default, 10)
  assert.equal(FIELD_SPECS.pinNoteMaxChars.default, 300)
  // 段字段键必须是 kebab（§8.4）：声明表里的 camelCase 只活在插件实例配置一侧。
  assert.equal(completeConfig({}).pinCap, 10)
})

test('钉满 10 条后，第 11 条被拒绝且表里仍是 10 行', () => {
  const { repo, store } = makeRepo()
  for (let i = 1; i <= 10; i += 1) {
    const pin = repo.pin(`f${i}`, `第 ${i} 件不能忘的事`, 1_800_000_000_000 + i)
    assert.equal(pin.id, `f${i}`)
  }
  assert.equal(store.count(), 10)

  assert.throws(
    () => repo.pin('f11', '第 11 件不能忘的事', 1_800_000_000_100),
    (error) => error instanceof AuditError && error.code === 'pin-full',
  )
  // 拒绝就是拒绝：不淘汰旧的、也不偷偷多写一行。
  assert.equal(store.count(), 10)
  assert.equal(store.get('memory_pin', { id: 'f11' }), undefined)
  assert.ok(repo.issues.some((item) => item.code === 'pin-full'))
})

test('301 字被拒（pin-too-long），不截断、不落行', () => {
  const { repo, store } = makeRepo()
  const long = '珍'.repeat(301)
  assert.throws(
    () => repo.pin('f1', long, 1_800_000_000_000),
    (error) => error instanceof AuditError && error.code === 'pin-too-long',
  )
  assert.equal(store.count(), 0, '被拒的钉子不能落盘')
  assert.ok(repo.issues.some((item) => item.code === 'pin-too-long'))
})

test('300 字整原样收下，逐字一致（不砍）', () => {
  const { repo, store } = makeRepo()
  const exactly = '珍'.repeat(300)
  const pin = repo.pin('f1', exactly, 1_800_000_000_000)
  assert.equal(Array.from(pin.note).length, 300)
  assert.equal(pin.note, exactly)
  assert.equal(store.get('memory_pin', { id: 'f1' }).note, exactly)
})

test('同一条重复钉是刷新，不占第二格（不是第二个普通池）', () => {
  const { repo, store } = makeRepo()
  repo.pin('f1', '第一次', 1_800_000_000_001)
  repo.pin('f1', '改了说法', 1_800_000_000_002)
  repo.pin('f2', '另一件事', 1_800_000_000_003)
  assert.equal(store.count(), 2, '重复钉同一条不该膨胀成第三条')
  assert.equal(store.get('memory_pin', { id: 'f1' }).note, '改了说法')
})

test('钉满之后拔一根就能再钉（拒绝不等于死锁）', () => {
  const { repo, store } = makeRepo()
  for (let i = 1; i <= 10; i += 1) repo.pin(`f${i}`, `第 ${i} 件`, 1_800_000_000_000 + i)
  assert.equal(repo.unpin('f3'), true)
  assert.equal(store.count(), 9)
  repo.pin('f11', '腾出位置之后这件能进', 1_800_000_000_200)
  assert.equal(store.count(), 10)
})

test('上限本身可配（改成 3 就只装 3 条）', () => {
  const store = fakeStore()
  const repo = new AuditRepository(store, fakeCore(), undefined, undefined, completeConfig({ pinCap: 3, pinNoteMaxChars: 300 }), SILENT, () => 1_800_000_000_000)
  assert.equal(repo.ready(), true)
  for (let i = 1; i <= 3; i += 1) repo.pin(`f${i}`, `第 ${i} 件`, 1_800_000_000_000 + i)
  assert.throws(() => repo.pin('f4', '第四件', 1_800_000_000_100), /珍视层硬上限/)
  assert.equal(store.count(), 3)
})