/** 配置真源：四个字段。形态（阈值、文案）不进配置，否则每台机器的「她」都不一样。 */
export interface ConfigShape {
  readonly enable: boolean
  readonly expressLevel: ExpressFloor
  readonly breath: boolean
  readonly awayAfterMs: number
}

/** 表达门槛：低于这个强度就不表现——她不需要把每次波动都说出来。 */
export type ExpressFloor = 'subtle' | 'open'

/**
 * 段键。与 `cordis.patch.yml` 里那一项的名字一致。
 *
 * 设置页写到 profile 的 `config` 块，装配时原样交给 `apply(ctx, config)`：
 * 段 id 对不上，写进去的值就只是躺在那里的文字。
 */
export const CONFIG_SECTION_ID = 'emotion'

/** 字段声明表 —— **本插件全部默认值的唯一存放处**。顺序即界面渲染顺序。 */
export const FIELD_SPECS = Object.freeze({
  enable: {
    kind: 'boolean',
    default: true,
    doc: '总开关。关掉后状态仍记录，只是不表现。',
  },
  expressLevel: {
    kind: 'enum',
    options: ['subtle', 'open'],
    default: 'subtle',
    doc: '表达门槛：subtle 起就表现，open 只在强情绪时表现。',
  },
  breath: {
    kind: 'boolean',
    default: true,
    doc: '呼吸感动作（单日上限由内核定，不在这里开口子）。',
  },
  awayAfterMs: {
    kind: 'number',
    default: 90_000,
    min: 15_000,
    max: 600_000,
    doc: '多久没动静算「不在屏幕前」，默认 90 秒。',
  },
} as const)

/** 默认配置。**由声明表派生**，不手写第二份。 */
export const DEFAULT_CONFIG: ConfigShape = {
  enable: FIELD_SPECS.enable.default,
  expressLevel: FIELD_SPECS.expressLevel.default as ExpressFloor,
  breath: FIELD_SPECS.breath.default,
  awayAfterMs: FIELD_SPECS.awayAfterMs.default,
}

/**
 * Config 键（camelCase）→ 段字段键（kebab）的唯一映射。
 *
 * §8.4 的配置键正则不认大写，而 Cordis 插件实例配置历来是 camelCase。
 * 映射必须双向唯一，否则两个字段会抢同一个段键——表现是「改 A 生效在 B 上」。
 */
const KEY_PAIRS: Readonly<Record<keyof ConfigShape, string>> = Object.freeze({
  enable: 'enable',
  expressLevel: 'express-level',
  breath: 'breath',
  awayAfterMs: 'away-after-ms',
})

/** 段字段键（kebab）→ Config 键（camel）。由 KEY_PAIRS 反向生成。 */
export const SECTION_KEYS: Readonly<Record<string, keyof ConfigShape>> =
  Object.freeze(
    Object.fromEntries(
      Object.entries(KEY_PAIRS).map(([camel, kebab]) => [kebab, camel]),
    ) as Record<string, keyof ConfigShape>,
  )

/** 交给 O-005 的段声明。字段表由 FIELD_SPECS + KEY_PAIRS 派生，不复制。 */
export const CONFIG_SECTION = Object.freeze({
  id: CONFIG_SECTION_ID,
  title: '情绪',
  fields: Object.freeze(
    Object.fromEntries(
      (Object.keys(KEY_PAIRS) as (keyof ConfigShape)[]).map((camel) => [
        KEY_PAIRS[camel],
        FIELD_SPECS[camel],
      ]),
    ),
  ),
  owner: 'ondra-emotion',
})

/** 判空对象。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把用户层归一化成段字段键（kebab）。
 *
 * 未知键原样保留，交给 O-005 报 `unknown-field`——在这里悄悄吞掉，
 * 用户就只会看到「我填了怎么没生效」。
 */
export function normalizeUserLayer(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {}
  const pairs = KEY_PAIRS as Record<string, string>
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    out[pairs[key] ?? key] = value
  }
  return out
}

/** 把 O-005 的解析结果（kebab 键）回填成 Config 形状（camel 键）。 */
export function valuesToConfigShape(
  values: unknown,
): Partial<ConfigShape> {
  if (!isRecord(values)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    out[SECTION_KEYS[key] ?? key] = value
  }
  return out as Partial<ConfigShape>
}

export function completeConfig(input: Partial<ConfigShape> = {}): ConfigShape {
  const away =
    typeof input.awayAfterMs === 'number' && Number.isFinite(input.awayAfterMs)
      ? Math.min(600_000, Math.max(15_000, Math.trunc(input.awayAfterMs)))
      : DEFAULT_CONFIG.awayAfterMs
  return {
    enable: input.enable ?? DEFAULT_CONFIG.enable,
    expressLevel: input.expressLevel === 'open' ? 'open' : 'subtle',
    breath: input.breath ?? DEFAULT_CONFIG.breath,
    awayAfterMs: away,
  }
}
