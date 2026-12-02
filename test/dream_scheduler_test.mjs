/**
 * `ondra-dream-scheduler`：数空闲、到点叫醒。
 *
 * 判据（手册 T-P2-02）：三支做梦接上，`idle 2min/5min` 触发。
 * 这里断言的是「该叫谁、叫几次、叫的时候递了什么」，不看模型怎么想——
 * 想得好不好是 `ondra-memory-dream` 的判据，不是定时器的。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { SchedulerService, decide, noFired } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-dream-scheduler/lib/service.js'
import { completeConfig } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-dream-scheduler/lib/settings.js'
import { DREAM_KEYS } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-dream-scheduler/lib/types.js'
import { dayOf, toolSignalOf } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-dream-scheduler/lib/index.js'

const settings = completeConfig({})

/** 假的三支做梦服务：只记「谁被叫了、递了什么」。 */
function fakeDreams() {
  const calls = []
  const make = (mode) => ({
    async run(input) {
      calls.push({ mode, input })
      return { ok: true, written: [{ text: 'x' }], cards: mode === 'lightweight' ? [{ title: 'c' }] : [], talk: mode === 'surreal' ? [{ text: '梦话' }] : [], note: '' }
    },
  })
  return {
    calls,
    dream: (key) =>
      key === DREAM_KEYS.gate ? make('gate') : key === DREAM_KEYS.light ? make('lightweight') : key === DREAM_KEYS.surreal ? make('surreal') : undefined,
  }
}

function makeService(overrides = {}) {
  const fakes = fakeDreams()
  let now = 1_700_000_000_000
  const warnings = []
  const service = new SchedulerService({
    settings: overrides.settings ?? settings,
    log: { info() {}, warn: (...args) => warnings.push(args.join(' ')) },
    now: () => now,
    dream: overrides.dream ?? fakes.dream,
    material: overrides.material ?? (() => []),
    keys: DREAM_KEYS,
  })
  return {
    service,
    calls: fakes.calls,
    warnings,
    at: () => now,
    advance(ms) {
      now += ms
      return now
    },
  }
}

test('门槛：不到 2 分钟不叫，到 2 分钟叫浅睡', () => {
  assert.equal(decide(119_999, noFired(), settings), null)
  assert.deepEqual(decide(120_000, noFired(), settings), { branch: 'light', stage: 'shallow' })
})

test('同一段空闲里，浅睡先于深睡', () => {
  assert.deepEqual(decide(300_000, noFired(), settings), { branch: 'light', stage: 'shallow' })
  assert.deepEqual(decide(300_000, { ...noFired(), shallow: true }, settings), { branch: 'light', stage: 'deep' })
  assert.deepEqual(decide(130_000, { ...noFired(), shallow: true }, settings), null, '130 秒不到深睡门槛，什么都不该叫')
})

test('深睡之后才轮到闸式与荒诞，且各只叫一次', () => {
  const after = { shallow: true, deep: true, gate: false, surreal: false }
  assert.deepEqual(decide(300_000, after, settings), { branch: 'gate' })
  assert.deepEqual(decide(300_000, { ...after, gate: true }, settings), { branch: 'surreal' })
  assert.equal(decide(600_000, { shallow: true, deep: true, gate: true, surreal: true }, settings), null, '都叫过了就安静')
})

test('tick 真的把浅睡叫起来，并带上 idleMs 与信号', async () => {
  const h = makeService()
  h.service.noteActivity(1_700_000_000_000)
  h.service.noteToolSignal({ at: 1_700_000_000_001, tool: 'bash', ok: false })
  h.advance(120_000)
  const result = await h.service.tick()
  assert.equal(result.branch, 'light')
  assert.equal(h.calls.length, 1)
  const input = h.calls[0].input
  assert.equal(input.mode, 'lightweight')
  assert.equal(input.sleep.idleMs, 120_000, '空闲时长要如实传下去（做梦那一侧还要拿它判浅/深）')
  assert.equal(input.sleep.signals.length, 1)
  assert.equal(input.sleep.signals[0].tool, 'bash')
})

test('叫过一次就不再叫，除非用户回来重新开始', async () => {
  const h = makeService()
  h.service.noteActivity(h.at())
  h.advance(120_000)
  assert.notEqual(await h.service.tick(), null)
  assert.equal(await h.service.tick(), null, '同空闲段第二次 tick 不该再叫')

  h.service.noteActivity(h.at())
  h.advance(120_000)
  assert.notEqual(await h.service.tick(), null, '用户回来说话后又空闲 2 分钟，应重新叫')
})

test('5 分钟时三支按序补齐：浅 → 深 → 闸式 → 荒诞', async () => {
  const h = makeService()
  h.service.noteActivity(h.at())
  h.advance(300_000)
  await h.service.tick() // 浅
  await h.service.tick() // 深
  await h.service.tick() // 闸式
  await h.service.tick() // 荒诞
  assert.deepEqual(
    h.calls.map((c) => c.input.mode),
    ['lightweight', 'lightweight', 'gate', 'surreal'],
  )
})

test('闸式与荒诞拿到的是今天的原话当素材，且单条截到 200 字', async () => {
  const long = '桂'.repeat(500)
  const h = makeService({ material: () => [{ source: 'user', text: long }] })
  h.service.noteActivity(h.at())
  h.advance(300_000)
  await h.service.tick()
  await h.service.tick()
  await h.service.tick() // gate
  const gate = h.calls.find((c) => c.input.mode === 'gate')
  assert.equal(gate.input.material.items.length, 1)
  assert.equal(gate.input.material.items[0].text.length, 200, '素材截断到 200 字')
  assert.equal(gate.input.material.items[0].source, 'user')
})

test('某一支没装：跳过并说清，不抛也不影响别的支', async () => {
  const h = makeService({ dream: (key) => (key === DREAM_KEYS.light ? undefined : fakeDreams().dream(key)) })
  h.service.noteActivity(h.at())
  h.advance(300_000)
  const result = await h.service.tick()
  assert.equal(result.ok, false)
  assert.match(result.note, /没有 ondra-memory-dream-light/)
  assert.equal(h.warnings.length, 1)
})

test('分支抛错不往上抛（它跑在定时器里，抛出去没人接）', async () => {
  const h = makeService({
    dream: () => ({
      async run() {
        throw new Error('模型超时')
      },
    }),
  })
  h.service.noteActivity(h.at())
  h.advance(120_000)
  const result = await h.service.tick()
  assert.equal(result.ok, false)
  assert.match(result.note, /模型超时/)
})

test('总开关关掉时 tick 什么都不做', async () => {
  const h = makeService({ settings: completeConfig({ enable: false }) })
  h.advance(600_000)
  assert.equal(await h.service.tick(), null)
  assert.equal(h.calls.length, 0)
})

test('启动那一刻算「刚活动过」，不会一开机就深睡', async () => {
  const h = makeService()
  assert.equal(await h.service.tick(), null, '刚启动 0 秒：不该做梦')
  h.advance(119_000)
  assert.equal(await h.service.tick(), null)
  h.advance(2_000)
  assert.notEqual(await h.service.tick(), null)
})

test('工具信号超过 500 条只留最近的', () => {
  const h = makeService()
  for (let i = 0; i < 620; i += 1) h.service.noteToolSignal({ at: i, tool: `t${i}`, ok: i % 2 === 0 })
  assert.equal(h.service.stats().signals, 500)
})

test('工具信号只从 tool/result 与 tool/end 抠，别的事件不猜', () => {
  assert.equal(toolSignalOf({ type: 'assistant/message', data: {} }, 1), null)
  assert.deepEqual(toolSignalOf({ type: 'tool/result', data: { name: 'bash', isError: true } }, 1), { at: 1, tool: 'bash', ok: false })
  assert.deepEqual(toolSignalOf({ type: 'tool/end', data: { tool: 'read' } }, 2), { at: 2, tool: 'read', ok: true })
  assert.equal(toolSignalOf({ type: 'tool/result', data: {} }, 3), null, '没有工具名就不猜')
})

test('「一天」按本地时区算（与日记同一口径）', () => {
  const localMidnight = new Date(2026, 11, 2, 0, 30).getTime()
  assert.equal(dayOf(localMidnight), '2026-12-02')
})
