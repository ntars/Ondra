/**
 * 配置的单一真源。默认值只在这里写一份，`cordis.patch.yml` 不抄第二份。
 *
 * 门槛数值的出处：手册 §1.7「空闲 2 分钟浅睡 / 5 分钟深睡」。
 * 与 `ondra-memory-dream` 的 `idleShallowMs/idleDeepMs` 默认值一致——这不是重复声明，
 * 而是「叫醒的人」和「判断的人」用同一把尺；尺的**真源在做梦那一侧**，这里只是照着喊。
 */
export const CONFIG_SECTION_ID = 'dream-scheduler'

export interface ConfigShape {
  enable: boolean
  tickMs: number
  shallowMs: number
  deepMs: number
  gateAfterMs: number
  surrealAfterMs: number
  materialLimit: number
}

export const FIELD_SPECS = Object.freeze({
  enable: {
    kind: 'boolean',
    default: true,
    doc: '总开关。关掉后不装定时器（三支仍在，靠别处调用）。',
  },
  tickMs: {
    kind: 'number',
    default: 30000,
    min: 5000,
    max: 600000,
    doc: '多久看一次「现在空闲了多久」。30 秒足够：梦是慢的，叫晚 20 秒没人察觉。',
  },
  shallowMs: {
    kind: 'number',
    default: 120000,
    min: 10000,
    max: 3600000,
    doc: '浅睡门槛（毫秒）。手册 §1.7：空闲 2 分钟。',
  },
  deepMs: {
    kind: 'number',
    default: 300000,
    min: 10000,
    max: 7200000,
    doc: '深睡门槛（毫秒）。手册 §1.7：空闲 5 分钟。深睡才扫记忆库出事实卡。',
  },
  gateAfterMs: {
    kind: 'number',
    default: 300000,
    min: 10000,
    max: 7200000,
    doc: '闸式做梦的起叫门槛。闸式要花模型的钱，所以和深睡同档，不更早。',
  },
  surrealAfterMs: {
    kind: 'number',
    default: 300000,
    min: 10000,
    max: 7200000,
    doc: '荒诞联想的起叫门槛。与闸式同档：两者互斥（裁决⑤），同一段空闲里谁先谁后不影响结果。',
  },
  materialLimit: {
    kind: 'number',
    default: 12,
    min: 1,
    max: 200,
    doc: '递过去的素材条数（取今天最后 N 条原话）。闸式的引文必须逐字出自素材，宁少不凑。',
  },
})

/** 段字段键（kebab）。与 camel 一一对应，不手写第二份默认值。 */
const KEY_PAIRS: Record<string, string> = {
  enable: 'enable',
  tickMs: 'tick-ms',
  shallowMs: 'shallow-ms',
  deepMs: 'deep-ms',
  gateAfterMs: 'gate-after-ms',
  surrealAfterMs: 'surreal-after-ms',
  materialLimit: 'material-limit',
}

export const SECTION_KEYS: Record<string, string> = Object.fromEntries(
  Object.entries(KEY_PAIRS).map(([camel, kebab]) => [kebab, camel]),
)

export const CONFIG_SECTION = Object.freeze({
  id: CONFIG_SECTION_ID,
  title: '做梦定时',
  fields: Object.freeze(
    Object.fromEntries(Object.keys(KEY_PAIRS).map((camel) => [KEY_PAIRS[camel], (FIELD_SPECS as any)[camel]])),
  ),
  owner: 'ondra-dream-scheduler',
})

export const DEFAULT_CONFIG: ConfigShape = Object.freeze({
  enable: FIELD_SPECS.enable.default,
  tickMs: FIELD_SPECS.tickMs.default,
  shallowMs: FIELD_SPECS.shallowMs.default,
  deepMs: FIELD_SPECS.deepMs.default,
  gateAfterMs: FIELD_SPECS.gateAfterMs.default,
  surrealAfterMs: FIELD_SPECS.surrealAfterMs.default,
  materialLimit: FIELD_SPECS.materialLimit.default,
})

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 用户层（camel 或 kebab 都收）→ 段字段键。未知键原样保留，交回 O-005 报错。 */
export function normalizeUserLayer(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    out[KEY_PAIRS[key] ?? key] = value
  }
  return out
}

export function valuesToConfigShape(values: unknown): Record<string, unknown> {
  if (!isRecord(values)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    out[SECTION_KEYS[key] ?? key] = value
  }
  return out
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.trunc(Math.min(max, Math.max(min, value)))
}

/**
 * 补全并夹紧。**永不抛错**（坏配置退默认，不让插件因为一个数写错就不加载）。
 *
 * 两处保序：
 * 1. `deepMs ≥ shallowMs` —— 否则深睡比浅睡先到，浅睡这一段永远进不去。
 * 2. `gateAfterMs/surrealAfterMs ≥ shallowMs` —— 否则用户刚离开就叫模型，白花钱。
 */
export function completeConfig(value: unknown): ConfigShape {
  const raw = isRecord(value) ? value : {}
  const shallowMs = clampInt(raw['shallowMs'], DEFAULT_CONFIG.shallowMs, 10000, 3600000)
  const deepMs = Math.max(shallowMs, clampInt(raw['deepMs'], DEFAULT_CONFIG.deepMs, 10000, 7200000))
  return Object.freeze({
    enable: raw['enable'] === undefined ? DEFAULT_CONFIG.enable : raw['enable'] === true,
    tickMs: clampInt(raw['tickMs'], DEFAULT_CONFIG.tickMs, 5000, 600000),
    shallowMs,
    deepMs,
    gateAfterMs: Math.max(shallowMs, clampInt(raw['gateAfterMs'], DEFAULT_CONFIG.gateAfterMs, 10000, 7200000)),
    surrealAfterMs: Math.max(
      shallowMs,
      clampInt(raw['surrealAfterMs'], DEFAULT_CONFIG.surrealAfterMs, 10000, 7200000),
    ),
    materialLimit: clampInt(raw['materialLimit'], DEFAULT_CONFIG.materialLimit, 1, 200),
  })
}
