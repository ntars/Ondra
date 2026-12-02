/**
 * 键名对齐垫片：合并版装进来之后，读旧键的包**一行不改**仍然拿得到东西——
 * 而且**拿不到的时候不会崩**。
 *
 * 判据（手册 `:997`）：「写键名对齐垫片 `aliases/` → 装入合并版后 23 个读旧键的包不退化」。
 * 实测读旧键的包数：`ondra-store-sqlite` **25**、`ondra-emotion-core` 10、`ondra-llm-gateway` 8
 * —— 手册的 23 是旧数，以实测为准。
 *
 * 五条必须钉住的性质：
 * 1. **能力闸门**：新服务必须真的具备旧读者会调的方法，否则拒绝别名。
 *    合并版 `store` 是 `write/read/snapshot`（文件式 KV），读者要的是
 *    `ensureTable/select/upsert`（SQL 端口）——直接别名不报错，直到读者调 `ensureTable`
 *    才 TypeError，那时错误出现在某个插件的业务路径里，最难查。
 * 2. **懒绑定**：`ctx.get()` 在加载瞬间拿不到东西（T-P2-02 的荒诞梦就这么「永远没有网关」过）。
 * 3. **不抢已有键**：细分包还在跑时旧键已有主，`provide` 会撞车 → 跳过 + warn。
 * 4. **拒绝不等于崩**：闸门拒绝后什么都不 provide，旧读者走 `available === false` 降级。
 * 5. **能关**：排查「谁提供了这个键」时第一件事就是关垫片。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ALIAS_TABLE, apply, name } from '../lib/plugins/ondra-core/aliases/lib/index.js'

/** 实测的读者方法集（与 ALIAS_TABLE 的 requires 对拍，防漂移）。 */
const STORE_METHODS = ['ensureTable', 'get', 'select', 'upsert', 'insert', 'update', 'delete', 'count', 'exec', 'transaction']
const EMOTION_METHODS = ['state', 'stats', 'setAxis', 'temperament', 'feel', 'save', 'load']
const MODEL_METHODS = ['resolve', 'complete', 'probe', 'stats']

/** 造一个「能力齐全」的假服务。 */
function withMethods(methods, extra = {}) {
  const service = { ...extra }
  for (const method of methods) service[method] = () => {}
  return service
}

/**
 * 假 cordis 上下文：只实现垫片真正用到的四个面。
 *
 * `inject` 的回调**不自动跑**（真实 cordis 是等依赖齐了才跑），由用例显式 `flush()`，
 * 这样「新键没出现时不 provide」才是被验证过的，而不是碰巧。
 */
function makeCtx() {
  const services = new Map()
  const provided = []
  const pending = []
  const effects = []
  return {
    services,
    provided,
    pending,
    effects,
    ctx: {
      get(key) {
        return services.get(key)
      },
      provide(key, value) {
        provided.push({ key, value })
        services.set(key, value)
      },
      effect(callback, label) {
        effects.push(label)
        callback()
      },
      inject(deps, callback) {
        pending.push({ deps, callback })
      },
    },
    flush() {
      const ready = services
      const still = []
      for (const item of pending) {
        if (item.deps.every((dep) => ready.has(dep))) item.callback(this.ctx)
        else still.push(item)
      }
      pending.length = 0
      pending.push(...still)
    },
  }
}

test('对照表：只列实测有读者的三组，且每组都带能力闸门', () => {
  assert.equal(name, 'ondra-aliases')
  const table = ALIAS_TABLE.map((spec) => `${spec.from}→${spec.to.join(',')}`)
  assert.deepEqual(table, ['store→ondra-store-sqlite', 'emotion→ondra-emotion-core', 'modelBase→ondra-llm-gateway'])
  assert.deepEqual([...ALIAS_TABLE[0].requires], STORE_METHODS)
  assert.deepEqual([...ALIAS_TABLE[1].requires], EMOTION_METHODS)
  assert.deepEqual([...ALIAS_TABLE[2].requires], MODEL_METHODS)
  // voice / relationship 的旧键（asr、tts、first-meet、proactive-*、rhythm）在运行态里
  // 一个都不存在：造一个没人读的键只会让「垫片装好了」变成一句自我安慰。
  for (const spec of ALIAS_TABLE) assert.equal(spec.facet, undefined)
})

test('能力齐全 → 旧键拿到**同一个**服务对象（不是副本）', () => {
  const box = makeCtx()
  apply(box.ctx, { enable: true })
  assert.equal(box.provided.length, 0, '加载瞬间一个新键都还没有，不许 provide')

  const store = withMethods(STORE_METHODS, { provider: 'sqlite' })
  box.services.set('store', store)
  box.flush()

  const aliased = box.provided.find((item) => item.key === 'ondra-store-sqlite')
  assert.ok(aliased !== undefined, '旧键必须被提供')
  assert.equal(aliased.value, store, '必须是同一个对象：拿副本会让「一次写入」变成两份状态')
})

test('**能力闸门**：合并版 store 那套 write/read/snapshot 被拒绝别名（不崩，只降级）', () => {
  const box = makeCtx()
  apply(box.ctx)
  // 这就是合并版真实的样子：文件式 KV，没有 ensureTable/select/upsert。
  box.services.set('store', {
    write() {},
    read() {},
    snapshot() {},
    writes: 0,
    path() {},
  })
  box.flush()
  assert.equal(box.provided.length, 0, '能力不够时一个键都不许 provide')
  assert.equal(box.services.has('ondra-store-sqlite'), false)
})

test('**能力闸门**：只缺一个方法也拒绝（半套 API 比没有更难查）', () => {
  const box = makeCtx()
  apply(box.ctx)
  const almost = withMethods(STORE_METHODS.filter((method) => method !== 'ensureTable'))
  box.services.set('store', almost)
  box.flush()
  assert.equal(box.provided.length, 0)
})

test('懒绑定：只出现 store 时，另外两组仍然等着（不报错、不提前 provide）', () => {
  const box = makeCtx()
  apply(box.ctx)
  box.services.set('store', withMethods(STORE_METHODS))
  box.flush()
  assert.deepEqual(box.provided.map((item) => item.key), ['ondra-store-sqlite'])
  assert.equal(box.pending.length, 2, 'emotion 与 modelBase 两组还在等它们的新键')
})

test('不抢已存在的旧键：细分包还在跑时跳过，不覆盖', () => {
  const box = makeCtx()
  const oldService = withMethods(STORE_METHODS, { from: 'ondra-store-sqlite' })
  const newService = withMethods(STORE_METHODS, { from: 'store' })
  box.services.set('ondra-store-sqlite', oldService)
  apply(box.ctx)
  box.services.set('store', newService)
  box.flush()
  assert.equal(box.provided.length, 0, '旧键已有主，一个都不许 provide')
  assert.equal(box.services.get('ondra-store-sqlite'), oldService, '旧值必须原样留着')
})

test('缺新键：静默不动，不抛错（装错顺序不该让内核起不来）', () => {
  const box = makeCtx()
  assert.doesNotThrow(() => apply(box.ctx, { verbose: true }))
  box.flush()
  assert.equal(box.provided.length, 0)
  assert.equal(box.effects.length, 0)
})

test('enable:false 时连 inject 都不注册（关得干净）', () => {
  const box = makeCtx()
  apply(box.ctx, { enable: false })
  assert.equal(box.pending.length, 0, '关掉之后一条钩子都不该留')
  box.services.set('store', withMethods(STORE_METHODS))
  box.flush()
  assert.equal(box.provided.length, 0)
})

test('三组同时就绪 → 三个旧键全部到位，effect 标签可追溯', () => {
  const box = makeCtx()
  apply(box.ctx)
  box.services.set('store', withMethods(STORE_METHODS))
  box.services.set('emotion', withMethods(EMOTION_METHODS))
  box.services.set('modelBase', withMethods(MODEL_METHODS))
  box.flush()
  const keys = box.provided.map((item) => item.key).sort()
  assert.deepEqual(keys, ['ondra-emotion-core', 'ondra-llm-gateway', 'ondra-store-sqlite'])
  assert.equal(box.effects.length, 3)
  for (const label of box.effects) assert.match(label, /^ondra-aliases: .+ ← .+$/)
})