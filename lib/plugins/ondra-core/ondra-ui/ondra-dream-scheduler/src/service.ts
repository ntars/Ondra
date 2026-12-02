/**
 * 数空闲、到点叫醒。**只做这两件事。**
 *
 * 决策（叫哪一支、叫几次）写成纯函数 `decide()`，副作用全部关在 `SchedulerService` 里：
 * 这样「空闲 2 分钟该叫浅睡、5 分钟该叫深睡、叫过就不再叫」可以脱离定时器被断言。
 */
import { MATERIAL_SLICE, MAX_CALLS_PER_IDLE, type DREAM_KEYS } from './types.js'
import type { ConfigShape } from './settings.js'

/** 一次叫醒。 */
export interface Wakeup {
  /** 叫哪一支。 */
  branch: 'light' | 'gate' | 'surreal'
  /** 轻量的睡眠档（浅/深）。其它分支没有。 */
  stage?: 'shallow' | 'deep'
}

/** 已叫过哪些（每段空闲重置）。 */
export interface FiredFlags {
  shallow: boolean
  deep: boolean
  gate: boolean
  surreal: boolean
}

export function noFired(): FiredFlags {
  return { shallow: false, deep: false, gate: false, surreal: false }
}

/**
 * 这一 tick 该叫谁。纯函数：同样的输入永远同样的输出，便于直接断言。
 *
 * 顺序固定（浅 → 深 → 闸式 → 荒诞），同一 tick 最多返回一条：
 * 同一秒里既浅睡又深睡没有意义，深睡那一趟本来就会把浅睡的活重做一遍。
 */
export function decide(idleMs: number, fired: FiredFlags, settings: ConfigShape): Wakeup | null {
  if (idleMs >= settings.shallowMs && !fired.shallow) return { branch: 'light', stage: 'shallow' }
  if (idleMs >= settings.deepMs && !fired.deep) return { branch: 'light', stage: 'deep' }
  if (idleMs >= settings.gateAfterMs && !fired.gate) return { branch: 'gate' }
  if (idleMs >= settings.surrealAfterMs && !fired.surreal) return { branch: 'surreal' }
  return null
}

/** 一条工具信号（喂给轻量分支的五类卡片规则）。 */
export interface ToolSignal {
  at: number
  tool: string
  ok: boolean
}

/** 素材（做梦的原料）：一行原话。 */
export interface MaterialItem {
  source: 'user' | 'assistant'
  text: string
}

export interface SchedulerDeps {
  settings: ConfigShape
  log: { info: (...args: unknown[]) => void; warn: (...args: unknown[]) => void }
  now: () => number
  /** 按服务键现取：三个实例可能晚于本插件装载。 */
  dream: (key: string) => any
  /** 今天的原话（gate/surreal 的素材）。缺席时返回空数组。 */
  material: (limit: number) => MaterialItem[]
  keys: typeof DREAM_KEYS
}

/** 一次叫醒的结果摘要。 */
export interface WakeupResult {
  branch: string
  ok: boolean
  written: number
  cards: number
  talk: number
  note: string
}

/**
 * 定时器本体。
 *
 * 状态只有四样：最后一次活动时刻、本段空闲已叫过谁、工具信号环形缓冲、累计叫醒次数。
 * 全在内存：重启后「空闲」从启动那一刻重新数，最坏多睡一场，比把空闲时长落盘便宜。
 */
export class SchedulerService {
  private settings: ConfigShape
  private readonly deps: SchedulerDeps
  private lastActivityAt: number
  private fired: FiredFlags = noFired()
  private signals: ToolSignal[] = []
  private calls = 0
  private lastNote = ''
  private running = false

  constructor(deps: SchedulerDeps) {
    this.deps = deps
    this.settings = deps.settings
    // 启动即视为「刚活动过」：否则一开机就是深睡，第一场梦的素材是空的。
    this.lastActivityAt = deps.now()
  }

  /** 换配置（诊断/热更用）。不动计时状态。 */
  reconfigure(settings: ConfigShape): void {
    this.settings = settings
  }

  /** 有人说话/有事件：重置本段空闲，闸全部打开。 */
  noteActivity(at: number = this.deps.now()): void {
    this.lastActivityAt = at
    this.fired = noFired()
    this.calls = 0
    this.lastNote = ''
  }

  /** 记一条工具信号（保留最近 500 条，够五类规则看连续失败与调用频次）。 */
  noteToolSignal(signal: ToolSignal): void {
    this.signals.push(signal)
    if (this.signals.length > 500) this.signals.splice(0, this.signals.length - 500)
  }

  /** 当前空挂了多久。 */
  idleMs(at: number = this.deps.now()): number {
    return Math.max(0, at - this.lastActivityAt)
  }

  /** 看一眼、叫一次。定时器每 `tickMs` 调它。 */
  async tick(at: number = this.deps.now()): Promise<WakeupResult | null> {
    if (!this.settings.enable) return null
    // 上一次还在做梦（模型慢）：这一 tick 直接跳过，不叠第二场。
    if (this.running) return null
    const idleMs = this.idleMs(at)
    const wake = decide(idleMs, this.fired, this.settings)
    if (wake === null) return null

    this.running = true
    try {
      const result = await this.wake(wake, at, idleMs)
      return result
    } finally {
      this.running = false
    }
  }

  /** 真正去叫。 */
  private async wake(wake: Wakeup, at: number, idleMs: number): Promise<WakeupResult> {
    const { log } = this.deps
    if (wake.stage === 'shallow') this.fired.shallow = true
    if (wake.stage === 'deep') this.fired.deep = true
    if (wake.branch === 'gate') this.fired.gate = true
    if (wake.branch === 'surreal') this.fired.surreal = true
    this.calls += 1

    const key =
      wake.branch === 'gate'
        ? this.deps.keys.gate
        : wake.branch === 'surreal'
          ? this.deps.keys.surreal
          : this.deps.keys.light
    const service = this.deps.dream(key)
    if (service === undefined || service === null) {
      this.lastNote = `没有 ${key}（三支里这一支没装）`
      log.warn('做梦定时：想要 %s，但服务 %s 不在（这一支没装或装载失败）', wake.branch, key)
      return { branch: wake.branch, ok: false, written: 0, cards: 0, talk: 0, note: this.lastNote }
    }
    if (this.calls > MAX_CALLS_PER_IDLE) {
      this.lastNote = `本段空闲已叫 ${MAX_CALLS_PER_IDLE} 次，不再叫`
      return { branch: wake.branch, ok: false, written: 0, cards: 0, talk: 0, note: this.lastNote }
    }

    const input =
      wake.branch === 'light'
        ? { mode: 'lightweight', at, sleep: { idleMs, signals: [...this.signals] } }
        : { mode: wake.branch, at, material: { items: this.materialItems() } }

    let report: any
    try {
      report = await service.run(input)
    } catch (error) {
      // 分支异常不往上抛：它跑在定时器里，抛出去只会变成一条没人看的 unhandled。
      const message = error instanceof Error ? error.message : String(error)
      this.lastNote = `做梦抛错：${message}`
      log.warn('做梦定时：%s 抛错（不阻断）：%s', wake.branch, message)
      return { branch: wake.branch, ok: false, written: 0, cards: 0, talk: 0, note: this.lastNote }
    }

    const result: WakeupResult = {
      branch: wake.branch,
      ok: report?.ok === true,
      written: Array.isArray(report?.written) ? report.written.length : 0,
      cards: Array.isArray(report?.cards) ? report.cards.length : 0,
      talk: Array.isArray(report?.talk) ? report.talk.length : 0,
      note: typeof report?.note === 'string' ? report.note : '',
    }
    this.lastNote = result.note
    // 轻量跑完就把信号清掉：卡片规则看的是「刚过去的这段对话里工具怎么失败/重复的」，
    // 不清会一直重放同一段历史（虽然卡片去重能挡住，但白扫一遍）。
    if (wake.branch === 'light' && wake.stage === 'deep') this.signals = []
    log.info(
      '做梦定时：叫了 %s%s（空闲 %d 秒）→ %s，写入 %d 条，卡片 %d 张，梦话 %d 句%s',
      wake.branch,
      wake.stage === undefined ? '' : `/${wake.stage}`,
      Math.round(idleMs / 1000),
      result.ok ? 'ok' : '未成',
      result.written,
      result.cards,
      result.talk,
      result.note === '' ? '' : ` · ${result.note}`,
    )
    return result
  }

  /** 递给做梦那一侧的素材：今天的最后几条原话。 */
  private materialItems(): MaterialItem[] {
    let rows: MaterialItem[] = []
    try {
      rows = this.deps.material(this.settings.materialLimit) ?? []
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.deps.log.warn('做梦定时：取素材失败（本次空手）：%s', message)
      return []
    }
    return rows
      .filter((row) => typeof row?.text === 'string' && row.text.trim() !== '')
      .slice(-this.settings.materialLimit)
      .map((row) => ({ source: row.source, text: row.text.slice(0, MATERIAL_SLICE) }))
  }

  /** 诊断读数（自检与日志用）。 */
  stats() {
    return {
      enable: this.settings.enable,
      idleMs: this.idleMs(),
      fired: { ...this.fired },
      signals: this.signals.length,
      lastNote: this.lastNote,
    }
  }
}
