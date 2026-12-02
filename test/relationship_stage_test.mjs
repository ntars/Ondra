/**
 * `ondra-relationship` 的阶段双闸与信任上限。
 *
 * 这些断言守的是手册 §6.5.6 那张表里**最容易写错的两处**：
 *
 * 1. 升阶是「信任够 **且** 天数够」。写成 `||` 的版本在真实使用里几乎是
 *    立刻把用户推进第 4 阶——因为聊十轮信任就到 0.15 了，而天数还是 0。
 * 2. 信任有单日上限（+0.06 / −0.15）。没有上限时，一次连着聊 100 轮
 *    就能把信任刷满，「慢变量」变成「手速变量」。
 *
 * 时间一律注入（`now`），不用 `Date.now()`：这组断言要跨「第 1 天 / 第 30 天」，
 * 真等是不可能的。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { RelationshipService } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-relationship/lib/service.js'
import { DAILY_CAP, STAGE_ZH } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-relationship/lib/types.js'

const DAY = 86_400_000

/** 内存假存储：形状与 `ondra-store-sqlite` 的端口一致，只实现本插件用到的三个方法。 */
function fakeStore() {
  const rows = new Map()
  return {
    rows,
    ensureTable() {
      return { issues: [] }
    },
    select(_table, query) {
      const want = query.where?.[0]?.value
      const row = rows.get(String(want))
      return row === undefined ? [] : [{ ...row }]
    },
    upsert(_table, row) {
      rows.set(String(row.peer_id), { ...row })
    },
  }
}

function makeService({ start = Date.UTC(2026, 0, 1), trustPerTurn = 0.01 } = {}) {
  const store = fakeStore()
  let clock = start
  const service = new RelationshipService({
    store,
    log: { info() {}, warn() {} },
    settings: { enable: true, proactiveDailyCap: 1, cooldownMinutes: 180, trustPerTurn },
    now: () => clock,
  })
  service.ensure()
  return {
    service,
    store,
    advance(ms) {
      clock += ms
    },
    at() {
      return clock
    },
  }
}

test('信任够但天数不够，不进第 3 阶', () => {
  const { service, store } = makeService({ trustPerTurn: 0.05 })
  // 单日上限把「当天就把信任刷到 0.30」这条路堵死了，所以这里手工预置
  // 一行「信任很高、但今天才认识」的记录——要测的正是这种组合：
  // 闸的两半是 **且**，天数那一半没满足，阶段就不许动。
  service.touch()
  const seeded = store.rows.get('owner')
  store.upsert('relationship', { ...seeded, trust: 0.5, known_days: 0, stage: 1 })
  const row = service.touch()
  assert.ok(row.trust >= 0.3, `信任应在 0.30 以上，实际 ${row.trust}`)
  assert.equal(row.knownDays, 0, '今天才认识')
  assert.equal(row.stage, 1, '一天都没过，任何一阶都不该进')
})

test('天数够但信任不够，也不进第 3 阶', () => {
  const { service, advance } = makeService({ trustPerTurn: 0.001 })
  // 先 touch 一次把 firstSeen 落下来：它是在**第一次读**时取的 now()，
  // 不先落一行就直接 advance，时钟会连着 firstSeen 一起往后跳，天数永远是 0。
  service.touch()
  advance(10 * DAY)
  const row = service.touch()
  assert.ok(row.knownDays >= 10, `应认识 10 天以上，实际 ${row.knownDays}`)
  assert.equal(row.stage, 1, '信任不够，连第 2 阶都不该进')
})

test('信任与天数都够，逐阶往上（一次只升一阶）', () => {
  const { service, advance } = makeService({ trustPerTurn: 0.06 })
  // 每天只聊一轮：单日上限 0.06 恰好等于单轮增量，信任因此按天线性涨。
  // 一起攒信任再跨天是测不出「逐阶」的——那样一次就满足第 3 阶的两个闸。
  const day0 = service.touch()
  assert.equal(day0.stage, 1, '第 0 天：天数不到 1，不能升')

  advance(1 * DAY)
  const day1 = service.touch() // 0.05 + 0.06×2 = 0.17 ≥ 0.15
  assert.ok(day1.trust >= 0.15, `第 1 天信任应过 0.15，实际 ${day1.trust}`)
  assert.equal(day1.stage, 2, '满 1 天 + 信任够 0.15：升到第 2 阶')

  // 之后每天一轮，直到信任过 0.30（单日上限 0.06，所以要跨几天）。
  // 这里不写死天数：把「第 3 阶的闸」绑在信任值上，改上限时测试不会假红，
  // 但一旦有人把 `&&` 写成 `||`，第二天就会升到 3 阶，断言立刻响。
  let last = day1
  let day = 1
  while (last.trust < 0.3 && day < 10) {
    advance(1 * DAY)
    last = service.touch()
    day += 1
    if (last.trust < 0.3) assert.equal(last.stage, 2, `第 ${day} 天信任还不够，应停在第 2 阶`)
  }
  assert.ok(last.trust >= 0.3, `信任最终应过 0.30，实际 ${last.trust}`)
  assert.ok(last.knownDays >= 3, `天数应过 3，实际 ${last.knownDays}`)
  assert.equal(last.stage, 3, '满 3 天 + 信任够 0.30：升到第 3 阶')
})

test('阶段只升不降：信任掉下去也不回头', () => {
  const { service, store, advance } = makeService({ trustPerTurn: 0.06 })
  // 每天一轮，连过六天：信任 0.05 + 6×0.06 → 越过 0.30，天数也已过 3。
  let up
  for (let day = 0; day < 6; day += 1) {
    up = service.touch()
    advance(DAY)
  }
  assert.equal(up.stage, 3, '六天后应已在第 3 阶')

  // 手动把信任压回 0——模拟「吵了一架」。阶段不该跟着掉。
  const row = store.rows.get('owner')
  store.upsert('relationship', { ...row, trust: 0.02 })
  assert.equal(service.stage(), 3, '阶段只升不降')
})

test('单日信任上限是 +0.06，不是「聊多少加多少」', () => {
  const { service, store } = makeService({ trustPerTurn: 0.05 })
  for (let i = 0; i < 10; i += 1) service.touch()
  const row = store.rows.get('owner')
  // 初值 0.05 + 上限 0.06 = 0.11。十轮 × 0.05 若不受限会是 0.55。
  assert.ok(row.trust <= 0.05 + DAILY_CAP.up + 1e-9, `信任被刷过头：${row.trust}`)
  assert.ok(row.trust > 0.05, '有增长')
})

test('阶段名与表结构对齐（日志与面板读的是同一份）', () => {
  assert.deepEqual(Object.keys(STAGE_ZH).map(Number), [1, 2, 3, 4, 5])
  assert.equal(STAGE_ZH[3], '心动')
})
