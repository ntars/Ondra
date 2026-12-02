/**
 * 日记的落盘逻辑。
 *
 * ## 三条硬规矩
 *
 * 1. **只追加，不重写。** 手册「日常必做」第 2 条：整份重写会改掉未改动行的
 *    字节，链式指纹对不上。这里每一行都是 `appendFile`（`O_APPEND`），
 *    昨天的文件今天一个字节都不会动。
 * 2. **原文零丢失。** `text` 原样入档，不摘要、不改写、不截断，并且额外记
 *    `chars`——读回时 `text.length === chars` 就是「没被截」的机器证据。
 * 3. **失败不冒泡到对话。** 写盘挂了只记日志并计数，回复已经发出去了，
 *    不该因为磁盘满而让这一轮变成错误。
 *
 * ## 为什么「去重」只在内存里
 *
 * 宿主重连时会补发最近的事件。同一 `session + turn + role + at` 重复到达时，
 * 再写一行就是「一句话记了两遍」。进程内的表足够挡这种情况；跨重启的重复
 * 交给日后的指纹校验（P2-05 那一类活），不在这里加库。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { dayOf, type AppendReceipt, type DiaryEntry } from './types.js'
import type { ConfigShape } from './settings.js'

/** 落盘端口。默认是 `node:fs`，测试可以换成本地实现或临时目录。 */
export interface DiaryPorts {
  ensureDir(dir: string): void
  appendLine(file: string, line: string): void
  readText(file: string): string
  list(dir: string): string[]
  exists(file: string): boolean
}

export const nodePorts: DiaryPorts = {
  ensureDir(dir) {
    mkdirSync(dir, { recursive: true })
  },
  appendLine(file, line) {
    // `mode` 只在创建时生效；已存在的文件不会因为这里改权限。
    appendFileSync(file, line, { encoding: 'utf8', mode: 0o600 })
  },
  readText(file) {
    return readFileSync(file, 'utf8')
  },
  list(dir) {
    return readdirSync(dir)
  },
  exists(file) {
    return existsSync(file)
  },
}

export interface DiaryLogger {
  info?(message: string): void
  warn?(message: string): void
}

export interface DiaryDeps {
  readonly settings: ConfigShape
  readonly log: DiaryLogger
  /** `~/.ondra/user` 这一级；layout 缺席时由 index 给兜底值。 */
  readonly baseDir: () => string
  readonly ports?: DiaryPorts
  readonly now?: () => number
}

export interface DiaryStats {
  /** 今天写了几条。 */
  readonly today: number
  /** 一共几个「天」文件。 */
  readonly days: number
  /** 写失败次数（本进程内）。 */
  readonly failed: number
}

/** 日记里的一行（落盘形状，比 `DiaryEntry` 多一个自校验字段）。 */
interface StoredLine extends DiaryEntry {
  readonly chars: number
}

export class DiaryService {
  private readonly ports: DiaryPorts
  private readonly recent = new Map<string, true>()
  private failed = 0

  constructor(private readonly deps: DiaryDeps) {
    this.ports = deps.ports ?? nodePorts
  }

  /** 日记目录（绝对路径）。 */
  get dir(): string {
    return join(this.deps.baseDir(), this.deps.settings.dir)
  }

  /** 某天的文件路径。 */
  fileOf(day: string): string {
    return join(this.dir, `${day}.jsonl`)
  }

  /**
   * 追加一条原文。
   *
   * @param input 一条消息（`at` 可省，默认现在）。
   * @returns 回执；失败时 `ok=false` 并带原因。
   */
  append(input: {
    at?: number
    role: 'user' | 'assistant'
    text: string
    session?: string
    turn?: string
  }): AppendReceipt {
    if (!this.deps.settings.enable) return { ok: false, reason: '已关闭' }
    const text = input.text
    // 判空用 `trim()`，但写进去的还是原串：只有空白的一条不算「说过话」，
    // 而首尾的空格与缩进属于原文，不能为了判空把它削掉。
    if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: '空文本' }

    const at = input.at ?? this.now()
    const day = dayOf(at)

    const key = `${input.session ?? ''}|${input.turn ?? ''}|${input.role}|${at}|${text.length}`
    if (this.recent.has(key)) return { ok: false, reason: '重复事件' }
    this.remember(key)

    const file = this.fileOf(day)
    const record: StoredLine = {
      at,
      day,
      role: input.role,
      text,
      ...(input.session === undefined ? {} : { session: input.session }),
      ...(input.turn === undefined ? {} : { turn: input.turn }),
      chars: text.length,
    }

    try {
      this.ports.ensureDir(this.dir)
      const before = this.lineCount(file)
      this.ports.appendLine(file, JSON.stringify(record) + '\n')
      return { ok: true, file, line: before + 1 }
    } catch (error) {
      this.failed += 1
      // 日志里只写长度不写正文：日志是给人翻的，不该成为第二份对话存档。
      this.deps.log.warn?.(
        `日记写入失败（${day}，${text.length} 字）：${error instanceof Error ? error.message : String(error)}`,
      )
      return { ok: false, reason: '写入失败' }
    }
  }

  /** 读回某天的全部条目；文件不在就是空。坏行跳过，不抛。 */
  read(day: string): StoredLine[] {
    const file = this.fileOf(day)
    if (!this.ports.exists(file)) return []
    const out: StoredLine[] = []
    for (const line of this.ports.readText(file).split('\n')) {
      const trimmed = line.trim()
      if (trimmed === '') continue
      try {
        out.push(JSON.parse(trimmed) as StoredLine)
      } catch {
        // 半行（写到一半断电）不该让整天读不出来。
      }
    }
    return out
  }

  /** 有记录的日期，升序。 */
  days(): string[] {
    if (!this.ports.exists(this.dir)) return []
    return this.ports
      .list(this.dir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => name.slice(0, -'.jsonl'.length))
      .sort()
  }

  /**
   * 原文有没有丢。
   *
   * 判据是逐条 `text.length === chars`：写的时候是多少字，读回来还是多少字。
   * 不做「相似度」判定——摘要不会改变字符数太多，但会换词，那种丢失这里查不出来，
   * 所以本插件干脆不摘要。
   */
  verify(day: string): { ok: boolean; total: number; broken: number[] } {
    const rows = this.read(day)
    const broken: number[] = []
    rows.forEach((row, index) => {
      if (typeof row.text !== 'string' || row.text.length !== row.chars) broken.push(index + 1)
    })
    return { ok: broken.length === 0, total: rows.length, broken }
  }

  /** 面板/自检用的计数。 */
  stats(): DiaryStats {
    const today = dayOf(this.now())
    return {
      today: this.read(today).length,
      days: this.days().length,
      failed: this.failed,
    }
  }

  private now(): number {
    return this.deps.now === undefined ? Date.now() : this.deps.now()
  }

  private lineCount(file: string): number {
    if (!this.ports.exists(file)) return 0
    return this.ports
      .readText(file)
      .split('\n')
      .filter((line) => line.trim() !== '').length
  }

  /** 记住最近 512 个事件键，挡宿主补发造成的重复行。 */
  private remember(key: string): void {
    this.recent.set(key, true)
    if (this.recent.size <= 512) return
    const oldest = this.recent.keys().next()
    if (!oldest.done) this.recent.delete(oldest.value)
  }
}
