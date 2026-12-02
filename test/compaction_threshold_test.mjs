/**
 * 压缩触发线：**按 provider 算**，不是一套默认值打天下（手册 §0B.3 / T-P2-04）。
 *
 * 判据（手册 `:989`）：「压缩参数对齐（触发线按 provider 算，§0B.3）→ 压缩后事实全在，
 * 时间线单独保留」。
 *
 * 为什么必须按 provider 算：手册 §0B.3 的账是
 *
 *   thresholdTokens = min(W × ratio, W − 预留 − headroom)
 *
 *   1,000,000 → min(800000, 678464) = 678464
 *     262,144 → min(209715, −59392) = **−59392（负数）**
 *
 * 262144 窗口上第二项为负，`min()` 直接取下界 → **压缩永不触发**，症状是「聊到 26 万
 * token 后模型开始丢开头」，而不是报错。所以这一卡不是「调一个数」，是给每条路由各算一次。
 *
 * 本文件三件事，全部对**真代码 / 真配置**断言：
 * 1. 配置层：`plugin-profile/cordis.patch.yml` 里三条 modelPolicies 的数值与算式一致；
 * 2. 解析层：真 `BasicCompactionEngine` 接受这份配置，且真解析器会拒绝非法配置；
 * 3. 分层层：「压缩后事实全在」不是靠压缩时小心，而是压缩器**根本不碰**事实库——静态证。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { BasicCompactionEngine } from '../runtime/macos-arm64/dsh/node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js'

const PATCH = new URL('../plugin-profile/cordis.patch.yml', import.meta.url)
const ENGINE_LIB = new URL(
  '../runtime/macos-arm64/dsh/node_modules/@deepseek-ai/dsh-compaction-basic/lib/index.js',
  import.meta.url,
)

/** 手册 §0B.3 的算式，一字不差地照着实现。 */
function thresholdOf({ window: w, reserved, headroom, ratio }) {
  return Math.floor(Math.min(w * ratio, w - reserved - headroom))
}

/** 手册 §0B.3 的派活判据。 */
function judge({ window: w, reserved, headroom }) {
  return w - reserved - headroom > w * 0.3
}

/** 从 patch 里抠出 compaction-basic 的三条 modelPolicies（不引 yaml 依赖）。 */
function readPolicies() {
  const text = readFileSync(PATCH, 'utf8')
  const at = text.indexOf('id: compaction-basic')
  assert.ok(at > 0, 'patch 里必须有 compaction-basic 段')
  const tail = text.slice(at)
  const chunks = tail.split('- provider:').slice(1)
  return chunks.map((chunk) => ({
    provider: chunk.split('\n')[0].trim(),
    model: /model:\s*(\S+)/.exec(chunk)[1],
    maxTokens: Number(/maxTokens:\s*(\d+)/.exec(chunk)[1]),
    headroomTokens: Number(/headroomTokens:\s*(\d+)/.exec(chunk)[1]),
    thresholdRatio: Number(/thresholdRatio:\s*([\d.]+)/.exec(chunk)[1]),
  }))
}

/** 三个 provider 的真实窗口（与 patch 的 llm 段一致）。 */
const WINDOWS = {
  'ondra-ui-magpie': 1048576,
  magpie: 1000000,
  'local-qwen': 262144,
}

test('patch 里三条路由各有自己的策略，缺一条都算没对齐', () => {
  const policies = readPolicies()
  assert.equal(policies.length, 3)
  assert.deepEqual(
    policies.map((item) => item.provider),
    ['ondra-ui-magpie', 'magpie', 'local-qwen'],
  )
  for (const policy of policies) {
    assert.ok(WINDOWS[policy.provider] !== undefined, `未知 provider ${policy.provider}`)
    assert.equal(policy.thresholdRatio, 0.8)
    assert.equal(policy.headroomTokens, 65536)
  }
})

test('每条路由的触发线都为正，且过 §0B.3 的 0.3 判据', () => {
  for (const policy of readPolicies()) {
    const spec = {
      window: WINDOWS[policy.provider],
      reserved: policy.maxTokens,
      headroom: policy.headroomTokens,
      ratio: policy.thresholdRatio,
    }
    const threshold = thresholdOf(spec)
    assert.ok(threshold > 0, `${policy.provider}: 触发线 ${threshold} 不能是负数或零`)
    assert.ok(judge(spec), `${policy.provider}: W − 预留 − headroom 必须大于 W×0.3`)
    assert.ok(threshold < WINDOWS[policy.provider], `${policy.provider}: 触发线不能越过窗口`)
  }
})

test('三条路由的触发线各不相同——「按 provider 算」不是一句口号', () => {
  const thresholds = readPolicies().map((policy) =>
    thresholdOf({
      window: WINDOWS[policy.provider],
      reserved: policy.maxTokens,
      headroom: policy.headroomTokens,
      ratio: policy.thresholdRatio,
    }),
  )
  // 838861 / 800000 / 163840：三条全不同，且小窗口那条是被第二项压下来的。
  assert.deepEqual(thresholds, [838860, 800000, 163840])
  assert.equal(new Set(thresholds).size, 3)
})

test('local-qwen 是唯一「第二项真正起作用」的路由', () => {
  const policy = readPolicies().find((item) => item.provider === 'local-qwen')
  const w = WINDOWS['local-qwen']
  const first = w * policy.thresholdRatio
  const second = w - policy.maxTokens - policy.headroomTokens
  assert.ok(second < first, '小窗口上第二项必须小于第一项，否则说明 headroom/预留配错了')
  assert.equal(thresholdOf({ window: w, reserved: policy.maxTokens, headroom: policy.headroomTokens, ratio: policy.thresholdRatio }), second)
})

test('手册 §0B.3 的反例仍然复现：262144 + 预留 256000 = 负数', () => {
  const bad = { window: 262144, reserved: 256000, headroom: 65536, ratio: 0.8 }
  assert.equal(thresholdOf(bad), -59392)
  assert.equal(judge(bad), false, '这条配置必须被判据挡掉')
})

test('loader 的 zod 契约接受这份配置（真 schema，不是我自己写的校验）', () => {
  const policies = readPolicies()
  const config = {
    auto: true,
    thresholdRatio: 0.8,
    headroomTokens: 65536,
    modelPolicies: policies,
  }
  const parsed = BasicCompactionEngine.Config['~standard'].validate(config)
  assert.equal(parsed.issues, undefined, JSON.stringify(parsed.issues))
  assert.equal(parsed.value.modelPolicies.length, 3)
  assert.deepEqual(
    parsed.value.modelPolicies.map((item) => [item.provider, item.model, item.maxTokens]),
    [
      ['ondra-ui-magpie', 'group/ntars', 8192],
      ['magpie', 'group/ntars', 8192],
      ['local-qwen', 'qwen3.6-35b-a3b', 32768],
    ],
  )
})

test('真 schema 会拦下非法策略（少算一个字段都装不进去）', () => {
  // 漏掉 provider：modelPolicies 里每一条都必须指明路由，否则「按 provider 算」无从谈起。
  const missingProvider = BasicCompactionEngine.Config['~standard'].validate({
    auto: true,
    modelPolicies: [{ model: 'group/ntars', maxTokens: 8192 }],
  })
  assert.ok(missingProvider.issues !== undefined, '缺 provider 必须被拦')

  // 类型错：maxTokens 写成字符串，loader 必须拒。
  const badType = BasicCompactionEngine.Config['~standard'].validate({
    auto: true,
    modelPolicies: [{ provider: 'local-qwen', model: 'qwen3.6-35b-a3b', maxTokens: '8192' }],
  })
  assert.ok(badType.issues !== undefined, 'maxTokens 写成字符串必须被拦')
})

test('压缩器根本不碰事实库：事实全在是分层保证的', () => {
  const source = readFileSync(ENGINE_LIB, 'utf8')
  for (const table of ['memory_fact', 'memory_pin', 'memory_tombstone', 'raw-days', 'dream_card', 'dream_talk']) {
    assert.equal(source.includes(table), false, `压缩器不该出现 ${table}：事实与时间线的真源不在上下文里`)
  }
  // 它只动 surface：靠 shadowed 区间把中间那段换成摘要，尾部节点原样保留。
  assert.ok(source.includes('shadowedSeqs'))
  assert.ok(source.includes('shadowedRange'))
})