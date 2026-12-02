/** 配置真源：四个字段，kebab 键落 `cordis.patch.yml` 的 `config` 块。 */
export interface ConfigShape {
  readonly enable: boolean
  readonly proactiveDailyCap: number
  readonly cooldownMinutes: number
  readonly trustPerTurn: number
}

/** 段 id。与 `types.ts` 的 `CONFIG_SECTION_ID` 必须一致。 */
export const CONFIG_SECTION_ID = 'relationship'

/** 字段声明。`kind` 决定 O-005 的校验臂。 */
export const FIELD_SPECS = Object.freeze({
  enable: { kind: 'boolean' as const, default: true },
  proactiveDailyCap: { kind: 'number' as const, default: 1, min: 0, max: 3 },
  cooldownMinutes: { kind: 'number' as const, default: 180, min: 0, max: 1440 },
  trustPerTurn: { kind: 'number' as const, default: 0.01, min: 0, max: 0.05 },
})

/** camelCase ↔ kebab-case。唯一一份。 */
const KEY_PAIRS = Object.freeze({
  enable: 'enable',
  proactiveDailyCap: 'proactive-daily-cap',
  cooldownMinutes: 'cooldown-minutes',
  trustPerTurn: 'trust-per-turn',
} as const)

/** kebab 键 → 字段规格。 */
export const SECTION_KEYS = Object.freeze(
  Object.fromEntries(
    Object.entries(KEY_PAIRS).map(([camel, kebab]) => [kebab, FIELD_SPECS[camel as keyof typeof FIELD_SPECS]]),
  ),
)

/** 交给 O-005 的段声明。 */
export const CONFIG_SECTION = Object.freeze({
  id: CONFIG_SECTION_ID,
  title: '关系',
  fields: SECTION_KEYS,
  owner: 'ondra-relationship',
})

export const DEFAULT_CONFIG: ConfigShape = Object.freeze({
  enable: true,
  proactiveDailyCap: 1,
  cooldownMinutes: 180,
  trustPerTurn: 0.01,
})

/** 是不是普通对象（排除数组与 null）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 用户层（camelCase）→ 段层（kebab）。
 *
 * 未知键**原样保留**：丢掉它们等于把用户写错键这件事藏起来，O-005 的
 * `unknown-field` 就永远报不出来。
 */
export function normalizeUserLayer(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    const kebab = (KEY_PAIRS as Record<string, string>)[key]
    out[kebab ?? key] = value
  }
  return out
}

/** 段层（kebab）→ 运行配置（camelCase）。 */
export function valuesToConfigShape(values: Record<string, unknown>): Partial<ConfigShape> {
  const out: Record<string, unknown> = {}
  for (const [camel, kebab] of Object.entries(KEY_PAIRS)) {
    if (kebab in values) out[camel] = values[kebab]
  }
  return out as Partial<ConfigShape>
}

/** 补齐与夹紧。没有 O-005 时的本地最后一层。 */
export function completeConfig(input: Partial<ConfigShape> = {}): ConfigShape {
  const num = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback
    return Math.min(max, Math.max(min, n))
  }
  return {
    enable: input.enable ?? DEFAULT_CONFIG.enable,
    proactiveDailyCap: Math.trunc(num(input.proactiveDailyCap, 1, 0, 3)),
    cooldownMinutes: Math.trunc(num(input.cooldownMinutes, 180, 0, 1440)),
    // 信任是 0…1 的数，每轮增量必须是小量：默认 0.01，一百轮才到 1.0。
    trustPerTurn: num(input.trustPerTurn, 0.01, 0, 0.05),
  }
}
