/**
 * `ondra-diary`：一天一个文件、原文零丢失、只追加不重写。
 *
 * 判据（手册 T-P2-01）：连续 7 天每天 1 条，原文零丢失。这里用注入的时钟把
 * 七天跑完——真等七天在测试里不可能，而「按天分片」与「原文不动」这两件事
 * 与真实时间无关，只与 `dayOf(at)` 有关。
 *
 * 全部断言对**真文件**：临时目录里建真文件、真追加、真读回，不看内存里的影子状态。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

import { DiaryService } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-diary/lib/service.js'
import { dayOf } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-diary/lib/types.js'
import { completeConfig } from '../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-diary/lib/settings.js'

const roots = []
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function makeDir() {
  const root = mkdtempSync(join(tmpdir(), 'ondra-diary-'))
  roots.push(root)
  return root
}

function makeService({ dir = 'raw-days', enable = true, clock } = {}) {
  const base = makeDir()
  let now = clock ?? Date.UTC(2026, 11, 2, 6, 0) // 东八区 14:00
  const warnings = []
  const service = new DiaryService({
    settings: completeConfig({ enable, dir }),
    log: { info() {}, warn: (m) => warnings.push(m) },
    baseDir: () => base,
    now: () => now,
  })
  return {
    service,
    base,
    warnings,
    at(ms) {
      now = ms
    },
    advance(ms) {
      now += ms
    },
  }
}

const DAY = 86_400_000

test('连续 7 天每天都有文件，每天的行数对得上，原文一条不少', () => {
  const h = makeService({ clock: Date.UTC(2026, 11, 2, 6, 0) })
  const said = []
  for (let d = 0; d < 7; d += 1) {
    const at = Date.UTC(2026, 11, 2, 6, 0) + d * DAY
    h.at(at)
    const user = `第 ${d + 1} 天：为什么桂花只在秋天落`
    const model = `第 ${d + 1} 天：因为它把整个夏天的糖都攒在这个月用完`
    h.service.append({ at, role: 'user', text: user, session: 's1' })
    h.service.append({ at: at + 1, role: 'assistant', text: model, session: 's1' })
    said.push({ at, user, model })
  }

  const files = readdirSync(join(h.base, 'raw-days')).filter((n) => n.endsWith('.jsonl')).sort()
  assert.equal(files.length, 7, '应有 7 个「天」文件')
  assert.deepEqual(
    files.map((n) => n.replace('.jsonl', '')),
    ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'],
  )

  for (const [index, day] of files.map((n) => n.replace('.jsonl', '')).entries()) {
    const raw = readFileSync(join(h.base, 'raw-days', `${day}.jsonl`), 'utf8')
    const lines = raw.split('\n').filter((l) => l.trim() !== '')
    assert.equal(lines.length, 2, `${day} 应有两行（一问一答）`)
    const rows = lines.map((l) => JSON.parse(l))
    assert.equal(rows[0].text, said[index].user, `${day} 用户原文逐字一致`)
    assert.equal(rows[1].text, said[index].model, `${day} 回复原文逐字一致`)
    assert.equal(h.service.verify(day).ok, true, `${day} 自校验通过`)
  }
  assert.equal(h.service.days().length, 7)
})

test('只追加：第二天再写，第一天的文件一个字节都不动', () => {
  const h = makeService()
  const first = Date.UTC(2026, 11, 2, 6, 0)
  h.at(first)
  h.service.append({ at: first, role: 'user', text: '第一天的原话', session: 's1' })
  const file1 = join(h.base, 'raw-days', `${dayOf(first)}.jsonl`)
  const before = createHash('sha256').update(readFileSync(file1)).digest('hex')

  h.at(first + DAY)
  h.service.append({ at: first + DAY, role: 'user', text: '第二天的原话', session: 's1' })
  const after = createHash('sha256').update(readFileSync(file1)).digest('hex')

  assert.equal(after, before, '旧文件字节不应变化（链式指纹靠这个）')
  assert.equal(readFileSync(file1, 'utf8').split('\n').filter(Boolean).length, 1)
})

test('不截断：十万字的一条原样进档', () => {
  const h = makeService()
  const long = '落'.repeat(100_000)
  const at = Date.UTC(2026, 11, 2, 6, 0)
  const receipt = h.service.append({ at, role: 'assistant', text: long, session: 's1' })
  assert.equal(receipt.ok, true)
  const rows = h.service.read(dayOf(at))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].text.length, 100_000, '长度应完整')
  assert.equal(rows[0].text, long, '内容应逐字一致')
})

test('长文本里带换行与引号也不破坏「一行一条」', () => {
  const h = makeService()
  const at = Date.UTC(2026, 11, 2, 6, 0)
  const text = '第一行\n第二行 "带引号" \\ 反斜杠\n\t制表'
  h.service.append({ at, role: 'assistant', text, session: 's1' })
  const file = join(h.base, 'raw-days', `${dayOf(at)}.jsonl`)
  assert.equal(readFileSync(file, 'utf8').split('\n').filter(Boolean).length, 1, '换行被转义，行数仍是 1')
  assert.equal(h.service.read(dayOf(at))[0].text, text)
})

test('同一事件重复到达不写第二行', () => {
  const h = makeService()
  const at = Date.UTC(2026, 11, 2, 6, 0)
  const input = { at, role: 'user', text: '重连补发的同一句', session: 's1', turn: 't1' }
  assert.equal(h.service.append(input).ok, true)
  const again = h.service.append(input)
  assert.equal(again.ok, false)
  assert.equal(again.reason, '重复事件')
  assert.equal(h.service.read(dayOf(at)).length, 1)
})

test('关掉开关、空文本都不写，也不抛', () => {
  const off = makeService({ enable: false })
  assert.equal(off.service.append({ role: 'user', text: '不该写' }).ok, false)
  assert.equal(readdirSync(off.base).length, 0)

  const on = makeService()
  assert.equal(on.service.append({ role: 'user', text: '   ' }).ok, false, '纯空白当成没说话')
  assert.equal(on.service.append({ role: 'user', text: '' }).ok, false)
})

test('半行（写到一半断电）不让整天读不出来', () => {
  const h = makeService()
  const at = Date.UTC(2026, 11, 2, 6, 0)
  h.service.append({ at, role: 'user', text: '完整的一条', session: 's1' })
  const file = join(h.base, 'raw-days', `${dayOf(at)}.jsonl`)
  writeFileSync(file, readFileSync(file, 'utf8') + '{"at":123,"role":"us')
  const rows = h.service.read(dayOf(at))
  assert.equal(rows.length, 1, '坏行跳过，好行照读')
})

test('「一天」按本地时区算，不按 UTC', () => {
  // 本地 2026-12-02 00:30 的 UTC 表示是 12-01 16:30（东八区）。
  const localMidnight = new Date(2026, 11, 2, 0, 30).getTime()
  assert.equal(dayOf(localMidnight), '2026-12-02', '本地凌晨属于当天')
  assert.notEqual(new Date(localMidnight).toISOString().slice(0, 10), '2026-12-02', 'UTC 口径会算成前一天')
})

test('目录名不合法时回退默认，不写到奇怪的地方', () => {
  assert.equal(completeConfig({ dir: '../../etc' }).dir, 'raw-days')
  assert.equal(completeConfig({ dir: 'My Diary' }).dir, 'raw-days')
  assert.equal(completeConfig({ dir: 'raw_days-2' }).dir, 'raw_days-2')
})
