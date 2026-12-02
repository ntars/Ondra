/**
 * 存量重复：`scan()` 只出清单，**人工确认**才合并（手册 §2.7「无损自动 + 有损人审」）。
 *
 * 判据（手册 `:990`）：「清存量重复：`scan()` 出清单，人工确认后合并 → 面板显示「M 件不同的事」」。
 *
 * 三条必须钉住的性质：
 * 1. **不确认就不动**。合并要选主条、要改写正文，这两个决定只有人能做。
 * 2. **合并 ≠ 遗忘**。绝不调 `forget()`（它会写墓碑，同一句正文以后再也写不进来）；
 *    成员走 `seal()`：退出活跃面、**行还在**。
 * 3. **M 与 scan 同口径**。`count(distinct text)` 只认字面完全相同；措辞不同的同一件事
 *    （「用户叫陈默」/「用户叫陈默啊」）它数不出来，所以「M 件不同的事」按包含度算。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DedupeRepository } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-dedupe/lib/service.js'
import { DedupeError } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-dedupe/lib/types.js'
import { completeConfig } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-dedupe/lib/settings.js'

const SILENT = { info() {}, warn() {}, error() {}, debug() {} }
const T0 = 1_800_000_000_000

/** 内存版记忆内核：只实现 dedupe 真正调用的那几个面。 */
function fakeCore(seed) {
  const rows = new Map()
  let seq = 0
  for (const row of seed) {
    rows.set(row.id, {
      id: row.id,
      text: row.text,
      createdAt: T0 + (seq += 1),
      archived: 0,
      sealed: 0,
      category: 'misc',
      kind: 'fact',
      timesSaid: 1,
      revisions: 0,
    })
  }
  return {
    available: true,
    rows,
    forgetCalls: 0,
    stats() {
      return { provider: 'fake' }
    },
    listFacts(query) {
      let list = [...rows.values()]
      if (query?.state === 'active') list = list.filter((row) => row.archived === 0 && row.sealed === 0)
      if (typeof query?.limit === 'number') list = list.slice(0, query.limit)
      return list
    },
    countFacts(query) {
      return this.listFacts({ ...query, limit: undefined }).length
    },
    getFact(id) {
      return rows.get(id)
    },
    revise(id, newText, at) {
      const row = rows.get(id)
      assert.ok(row !== undefined, `revise 目标必须存在：${id}`)
      row.oldText = row.text
      row.text = newText
      row.revisions += 1
      row.lastSeenAt = at
      return row
    },
    seal(id, at) {
      const row = rows.get(id)
      assert.ok(row !== undefined, `seal 目标必须存在：${id}`)
      row.sealed = 1
      row.lastSeenAt = at
      return row
    },
    forget() {
      this.forgetCalls += 1
      throw new Error('合并时不许调 forget（会写墓碑，正文以后再也写不进来）')
    },
  }
}

/** 决策日志替身：记下每次 append。 */
function fakeLog() {
  const entries = []
  return {
    entries,
    available: true,
    append(entry) {
      entries.push(entry)
      return true
    },
    count() {
      return entries.length
    },
  }
}

function makeRepo(seed) {
  const core = fakeCore(seed)
  const logStore = fakeLog()
  const repo = new DedupeRepository(core, completeConfig({}), SILENT, () => T0 + 10_000, logStore)
  return { repo, core, logStore }
}

/** 一对真重复 + 三条各自独立的。 */
const SEED = [
  { id: 'm-a', text: '用户叫陈默' },
  { id: 'm-b', text: '用户叫陈默啊' },
  { id: 'm-c', text: '陈默在杭州做后端' },
  { id: 'm-d', text: '陈默养了一只叫豆豆的猫' },
  { id: 'm-e', text: '下周三要去上海出差' },
]

test('scan() 出清单：一组成员是「最早那条 + 复述」，只报告不改内容', () => {
  const { repo, core } = makeRepo(SEED)
  const groups = repo.scan()
  assert.equal(groups.length, 1, '只有「用户叫陈默」这一组达到包含度 0.4')
  assert.equal(groups[0].anchorId, 'm-a', '锚点是最早写入的那条（原始表述）')
  assert.deepEqual(groups[0].members.map((item) => item.id), ['m-a', 'm-b'])
  assert.ok(groups[0].maxContainment >= 0.4)
  // 只报告：正文一个字都没动。
  assert.equal(core.rows.get('m-a').text, '用户叫陈默')
  assert.equal(core.rows.get('m-b').text, '用户叫陈默啊')
  assert.equal(core.rows.get('m-b').sealed, 0)
})

test('不确认就不动（merge-unconfirmed）', () => {
  const { repo, core } = makeRepo(SEED)
  assert.throws(() => repo.mergeGroup('m-a', ['m-b']), (error) => error instanceof DedupeError && error.code === 'merge-unconfirmed')
  assert.throws(
    () => repo.mergeGroup('m-a', ['m-b'], { confirm: 'yes' }),
    (error) => error instanceof DedupeError && error.code === 'merge-unconfirmed',
  )
  assert.equal(core.rows.get('m-b').sealed, 0, '没确认就一条都不许封')
  assert.equal(core.rows.get('m-a').revisions, 0)
})

test('成员不在组里就拒绝（merge-bad-members），防止拿过期清单合错东西', () => {
  const { repo, core } = makeRepo(SEED)
  assert.throws(
    () => repo.mergeGroup('m-a', ['m-e'], { confirm: 'merge' }),
    (error) => error instanceof DedupeError && error.code === 'merge-bad-members',
  )
  assert.equal(core.rows.get('m-e').sealed, 0)
})

test('确认后合并：主条改成信息更全的那句，成员封存但行还在，绝不 forget', () => {
  const { repo, core, logStore } = makeRepo(SEED)
  const result = repo.mergeGroup('m-a', ['m-b'], { confirm: 'merge' })

  // 主条：取有效字数更多的那句（「用户叫陈默啊」），旧正文进 oldText。
  assert.equal(result.anchorId, 'm-a')
  assert.equal(result.mergedText, '用户叫陈默啊')
  assert.equal(core.rows.get('m-a').text, '用户叫陈默啊')
  assert.equal(core.rows.get('m-a').oldText, '用户叫陈默')
  assert.equal(core.rows.get('m-a').revisions, 1)

  // 成员：封存（退出活跃面），但**没有删**。
  assert.deepEqual([...result.sealed], ['m-b'])
  assert.equal(core.rows.get('m-b').sealed, 1)
  assert.ok(core.rows.has('m-b'), '合并不能删行')
  assert.equal(core.forgetCalls, 0, '合并不是遗忘：一次 forget 都不许有')

  // 决策日志：回答了「我的记忆怎么少了一条」。
  assert.equal(result.logged, true)
  assert.equal(logStore.entries.length, 1)
  assert.equal(logStore.entries[0].action, 'merge')
  assert.equal(logStore.entries[0].targetId, 'm-a')
  assert.match(logStore.entries[0].reason, /人工确认/)
})

test('合并之后 scan 不再报这组（存量真的清了，不是只在面板上变好看）', () => {
  const { repo } = makeRepo(SEED)
  assert.equal(repo.scan().length, 1)
  repo.mergeGroup('m-a', ['m-b'], { confirm: 'merge' })
  assert.equal(repo.scan().length, 0, '封存后成员退出活跃面，清单应清空')
})

test('M 件不同的事：按包含度算，不按字面', () => {
  const { repo } = makeRepo(SEED)
  const before = repo.distinctCount()
  assert.equal(before.facts, 5)
  assert.equal(before.groups, 1)
  assert.equal(before.redundant, 1)
  assert.equal(before.distinct, 4, '5 条事实里有 1 条是复述 → 4 件不同的事')
  repo.mergeGroup('m-a', ['m-b'], { confirm: 'merge' })
  const after = repo.distinctCount()
  // 合并后活跃面只剩 4 条，且没有组 → 4 条就是 4 件。
  assert.equal(after.facts, 4)
  assert.equal(after.groups, 0)
  assert.equal(after.distinct, 4, '合并前后「件数」必须一致：合并没让记忆变少，只是不再重复')
})

test('三大组一起合：一次封存多条，主条仍是信息最全的那条', () => {
  const seed = [
    { id: 'm-a', text: '用户叫陈默' },
    { id: 'm-b', text: '用户叫陈默啊' },
    { id: 'm-c', text: '用户叫陈默，家在杭州' },
  ]
  const { repo, core } = makeRepo(seed)
  const groups = repo.scan()
  assert.equal(groups.length, 1)
  assert.equal(groups[0].members.length, 3)
  const result = repo.mergeGroup('m-a', ['m-b', 'm-c'], { confirm: 'merge' })
  assert.equal(result.sealed.length, 2)
  assert.equal(result.mergedText, '用户叫陈默，家在杭州', '最长的那句当主条正文')
  assert.equal(core.forgetCalls, 0)
  assert.equal(repo.distinctCount().distinct, 1)
})

test('内核不可用时明确拒绝，而不是静默什么都没做', () => {
  const core = fakeCore(SEED)
  core.available = false
  const repo = new DedupeRepository(core, completeConfig({}), SILENT, () => T0, fakeLog())
  assert.throws(
    () => repo.mergeGroup('m-a', ['m-b'], { confirm: 'merge' }),
    (error) => error instanceof DedupeError && error.code === 'merge-unavailable',
  )
})