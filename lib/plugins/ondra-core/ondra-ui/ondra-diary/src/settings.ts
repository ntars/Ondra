/**
 * 日记的配置段与四层合并。
 *
 * 字段只有两个：开关与目录名。**没有「每条最多多少字」**——手册这一卡的判据是
 * 「原文零丢失」，任何截断上限都会让判据在某个长度上突然不成立，而且失效是
 * 静默的（前 20 条都对，第 21 条开始悄悄少半句）。
 */
import { CONFIG_SECTION_ID, DEFAULT_DIR, DIR_NAME_PATTERN } from './types.js'

/** 补全后的形状。 */
export interface ConfigShape {
  readonly enable: boolean
  /** `~/.ondra/user/` 下的子目录名。 */
  readonly dir: string
}

/** 字段规格，交给 `ondra-config-schema` 渲染与校验。 */
export const FIELD_SPECS = Object.freeze({
  enable: { kind: 'boolean' as const, default: true },
  dir: { kind: 'string' as const, default: DEFAULT_DIR, pattern: '^[a-z0-9][a-z0-9_-]*$' },
})

/** camelCase → kebab-case。schema 层的键一律 kebab。 */
const KEY_PAIRS: Readonly<Record<keyof ConfigShape, string>> = Object.freeze({
  enable: 'enable',
  dir: 'dir',
})

/** kebab → camel。 */
export const SECTION_KEYS: Readonly<Record<string, keyof ConfigShape>> = Object.freeze(
  Object.fromEntries(Object.entries(KEY_PAIRS).map(([camel, kebab]) => [kebab, camel])) as Record<
    string,
    keyof ConfigShape
  >,
)

/** 段描述。 */
export const CONFIG_SECTION = Object.freeze({
  id: CONFIG_SECTION_ID,
  title: '日记',
  owner: 'ondra-diary',
  fields: Object.freeze(
    Object.fromEntries(Object.entries(KEY_PAIRS).map(([camel, kebab]) => [kebab, FIELD_SPECS[camel as keyof ConfigShape]])),
  ),
})

export const DEFAULT_CONFIG: ConfigShape = Object.freeze({ enable: true, dir: DEFAULT_DIR })

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 把插件实例配置（camel 或 kebab 都可能）翻成 schema 的 user 层。
 *
 * 未知键**原样保留**：那是用户写错了字段名，应该由 O-005 报 `unknown-field`，
 * 在这里悄悄丢掉等于替他改配置。
 */
export function normalizeUserLayer(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) return {}
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw)) {
    out[KEY_PAIRS[key as keyof ConfigShape] ?? key] = value
  }
  return out
}

/** schema 层（kebab）→ 运行时形状（camel）。 */
export function valuesToConfigShape(values: Record<string, unknown>): Partial<ConfigShape> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(values)) {
    const camel = SECTION_KEYS[key]
    if (camel !== undefined) out[camel] = value
  }
  return out as Partial<ConfigShape>
}

/**
 * 补全 + 校验。非法值回退默认，绝不抛。
 *
 * @param partial 已合并的配置。
 * @returns 一定可用的配置。
 */
export function completeConfig(partial: Partial<ConfigShape> | undefined): ConfigShape {
  const enable = typeof partial?.enable === 'boolean' ? partial.enable : DEFAULT_CONFIG.enable
  const rawDir = typeof partial?.dir === 'string' ? partial.dir.trim() : DEFAULT_CONFIG.dir
  const dir = DIR_NAME_PATTERN.test(rawDir) ? rawDir : DEFAULT_CONFIG.dir
  return { enable, dir }
}
