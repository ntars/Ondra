/**
 * O-021 `ondra-dream-scheduler` 的装配。
 *
 * 依赖全是**软**的：三个做梦实例、日记（素材）都可能晚到或不在。
 * 硬依赖只有一个——`setInterval` 本身。所以这里不用 `ctx.inject`，
 * 每一次叫醒都现取服务（晚装载也能用上，缺席就跳过并说清原因）。
 */
import {
  CONFIG_SECTION,
  CONFIG_SECTION_ID,
  completeConfig,
  isRecord,
  normalizeUserLayer,
  valuesToConfigShape,
  type ConfigShape,
} from './settings.js'
import { SchedulerService, decide, noFired, type MaterialItem, type ToolSignal } from './service.js'
import { DREAM_KEYS, SCHEDULER_SERVICE_KEY } from './types.js'

export { CONFIG_SECTION, CONFIG_SECTION_ID, DEFAULT_CONFIG, FIELD_SPECS, SECTION_KEYS, completeConfig } from './settings.js'
export { DREAM_KEYS, KEY_PATTERN, MATERIAL_SLICE, MAX_CALLS_PER_IDLE, SCHEDULER_SERVICE_KEY } from './types.js'
export { SchedulerService, decide, noFired } from './service.js'
export type { FiredFlags, MaterialItem, ToolSignal, Wakeup } from './service.js'
export type { ConfigShape } from './settings.js'

/** 函数插件名，与 `package.json` 的 `name` 一致。 */
export const name = 'ondra-dream-scheduler'

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value)
}

/** 本地日期（`YYYY-MM-DD`）。与 `ondra-diary` 同一口径：UTC 会把凌晨算成前一天。 */
export function dayOf(at: number): string {
  const d = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** 从会话事件里抠一条工具信号。抠不出就返回 null（不猜）。 */
export function toolSignalOf(event: any, at: number): ToolSignal | null {
  const type = event?.type
  if (type !== 'tool/result' && type !== 'tool/end') return null
  const data = event?.data ?? event
  const tool = data?.name ?? data?.tool ?? data?.toolName
  if (typeof tool !== 'string' || tool === '') return null
  const ok = data?.isError !== true && data?.error === undefined && data?.ok !== false
  return { at, tool, ok }
}

/**
 * 装配。
 * @param ctx 宿主上下文。
 * @param config 配置行内容。
 */
export function apply(ctx: any, config: unknown): void {
  const raw = isRecord(config) ? config : {}
  // 等 `ondra-config-schema` 再装配：**不是**为了配置，而是为了日志。
  // 无依赖的插件最早装载，那时日志 exporter 还没挂上，`log.info` 会静默丢掉
  // （`ondra-memory-dream` 的注释里记过同一件事：apply 早期只能用 `console.warn`）。
  // 让装配晚一步，启动摘要才看得见——「装上了」与「生效了」之间的差别就是这一行。
  if (ctx.get('ondra-config-schema') === undefined && typeof ctx.inject === 'function') {
    ctx.inject(['ondra-config-schema'], (scoped: any) => build(scoped, raw))
    return
  }
  build(ctx, raw)
}

/** 真正的装配。 */
function build(ctx: any, raw: Record<string, unknown>): void {
  const log = ctx.logger ? ctx.logger('ondra.dream-scheduler') : console
  let effective: unknown = raw
  const schema = ctx.get('ondra-config-schema')
  if (schema !== undefined) {
    try {
      ctx.effect(() => schema.register(CONFIG_SECTION, name), 'ondra-dream-scheduler: 注册配置段')
      const resolved = schema.resolve(CONFIG_SECTION_ID, { user: normalizeUserLayer(raw) })
      if (resolved !== undefined) {
        effective = valuesToConfigShape(resolved.values)
        if (resolved.fallbackCount > 0) log.warn('配置有 %d 个字段校验失败，已逐个回退默认值', resolved.fallbackCount)
      }
    } catch (error) {
      log.warn('配置段注册/解析失败，退回插件实例配置：%s', messageOf(error))
    }
  }
  const settings: ConfigShape = completeConfig(effective)

  const service = new SchedulerService({
    settings,
    log,
    now: () => Date.now(),
    dream: (key: string) => ctx.get(key),
    material: (limit: number): MaterialItem[] => readTodayMaterial(ctx, limit, Date.now(), log),
    keys: DREAM_KEYS,
  })

  ctx.effect(() => ctx.provide(SCHEDULER_SERVICE_KEY, service), 'ondra-dream-scheduler: 注册定时器服务')

  // 1. 活动与工具信号。任何事件都算「人还在」，把本段空闲的闸全部打开。
  ctx.effect(
    () =>
      ctx.on('session/event', (_session: unknown, event: any) => {
        try {
          const at = typeof event?.at === 'number' ? event.at : Date.now()
          service.noteActivity(at)
          const signal = toolSignalOf(event, at)
          if (signal !== null) service.noteToolSignal(signal)
        } catch (error) {
          // 监听器里抛错会打断整条事件链，别人还要靠它干活。
          log.warn('做梦定时：处理会话事件失败（跳过这条）：%s', messageOf(error))
        }
      }),
    'ondra-dream-scheduler: 计数活动',
  )

  // 2. 唯一的一个定时器。
  if (!settings.enable) {
    log.info('做梦定时已关闭（enable=false）：三支仍在，但没人叫它们')
    return
  }
  ctx.effect(() => {
    const timer = setInterval(() => {
      service.tick().catch((error: unknown) => log.warn('做梦定时：tick 失败（下次照跑）：%s', messageOf(error)))
    }, settings.tickMs)
    // `unref`：定时器不该把进程钉在后台；Node 有，别的宿主没有。
    if (typeof (timer as any).unref === 'function') (timer as any).unref()
    return () => clearInterval(timer)
  }, 'ondra-dream-scheduler: 空闲 tick')

  const present = Object.entries(DREAM_KEYS)
    .filter(([, key]) => ctx.get(key) !== undefined)
    .map(([branch]) => branch)
  log.info(
    '做梦定时就绪：每 %d 秒看一次，浅睡 %d 秒 / 深睡 %d 秒；三支在位 %s',
    Math.round(settings.tickMs / 1000),
    Math.round(settings.shallowMs / 1000),
    Math.round(settings.deepMs / 1000),
    present.length === 0 ? '（装载顺序在后，tick 时现取；此刻还没到）' : present.join('/'),
  )
}

/**
 * 取今天的原话当素材。
 *
 * 为什么用日记而不是记忆库：闸式的引文要求「逐字出现在素材里」，而记忆库里已经是
 * 提炼过的句子——拿它当素材，等于让模型给一条已经改写过的句子再补一次出处。
 * 日记是唯一保住原话的地方，这也是 P2-01 与 P2-02 该接在一起的原因。
 */
function readTodayMaterial(ctx: any, limit: number, at: number, log: any): MaterialItem[] {
  const diary = ctx.get('ondra-diary')
  if (diary === undefined || typeof diary.read !== 'function') {
    log.info('做梦定时：没有日记服务（ondra-diary），闸式/荒诞这一趟没有素材')
    return []
  }
  const day = dayOf(at)
  const rows = diary.read(day)
  if (!Array.isArray(rows) || rows.length === 0) return []
  return rows.slice(-limit).map((row: any) => ({
    source: row?.role === 'assistant' ? 'assistant' : 'user',
    text: String(row?.text ?? ''),
  }))
}
