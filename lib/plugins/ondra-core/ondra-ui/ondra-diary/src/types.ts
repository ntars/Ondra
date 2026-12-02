/**
 * `ondra-diary` 的类型与常量。
 *
 * ## 「一天一条」的口径
 *
 * 手册的判据是 `ls ~/.ondra/user/raw-days` + 文件行数。所以「一天」= **一个文件**
 * （`2026-12-02.jsonl`），「一条」= 该天里的一条原文（一行）。
 *
 * 为什么不是「一天一条记录」：一天的对话有几十条，压成一条要么摘要（手册明令
 * 不许），要么把几十条拼成一大段（换行进去以后「行数」就失去意义）。一天一个
 * 文件是唯一能让 `ls` 与 `wc -l` 同时说真话的形状。
 */

/** 服务键。别的插件要读日记时 `ctx.get('ondra-diary')`。 */
export const DIARY_SERVICE_KEY = 'ondra-diary'

/** 配置段 id。与 `cordis.patch.yml` 里的 `config` 块对应。 */
export const CONFIG_SECTION_ID = 'diary'

/** 默认落在 `~/.ondra/user/` 下的子目录名。 */
export const DEFAULT_DIR = 'raw-days'

/** 一行日记的形状。 */
export interface DiaryEntry {
  /** 这一条发生的时刻（毫秒）。 */
  readonly at: number
  /** 本地日期 `YYYY-MM-DD`——「一天」是按用户所在时区算的，不是 UTC。 */
  readonly day: string
  /** 谁说的。 */
  readonly role: 'user' | 'assistant'
  /** **原文**。不摘要、不改写、不截断。 */
  readonly text: string
  /** 会话标识，便于回溯是哪一窗说的。 */
  readonly session?: string
  /** 轮次标识，若事件带了。 */
  readonly turn?: string
}

/** 一条日记落盘后的回执。 */
export interface AppendReceipt {
  readonly ok: boolean
  /** 写进了哪个文件（绝对路径）。 */
  readonly file?: string
  /** 这一行在该文件里的序号（1 起）。 */
  readonly line?: number
  /** 没写的原因。 */
  readonly reason?: string
}

/**
 * 把毫秒时间戳转成本地日期 `YYYY-MM-DD`。
 *
 * 不能用 `toISOString().slice(0, 10)`：那是 UTC 日期，东八区的 00:30 会被算成
 * 前一天，跨年那一晚会把「今天」写成去年。
 *
 * @param at 毫秒时间戳。
 * @returns 本地日期。
 */
export function dayOf(at: number): string {
  const d = new Date(at)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

/** 目录名白名单：只允许小写字母、数字、下划线、连字符。 */
export const DIR_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/
