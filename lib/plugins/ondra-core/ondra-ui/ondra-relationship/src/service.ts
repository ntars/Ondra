/**
 * 关系服务：一条信任曲线 + 一个主动额度，落一张表。
 *
 * ## 为什么落库而不是留在内存
 *
 * 信任是「慢变量」，但它慢不等于可以丢。留在内存的话，每次重启都回到
 * `stranger`：用户看到的是「昨天还熟，今天又陌生」，而日志里一切正常——
 * 这种倒退比数字不动更伤人。所以第一版就必须有表。
 *
 * ## 为什么额度不落库
 *
 * 「今天主动过几次」是日内状态，跨重启本来就该重置（手册：每天重置）。
 * 落盘反而要处理「跨天清零」的边界，而那时钟一乱（用户改了系统时间）
 * 就会多给或少给额度。内存 + 日期比对，简单且不会错得离谱。
 */
import {
  DAILY_CAP,
  RELATIONSHIP_SERVICE_KEY,
  RELATIONSHIP_TABLE,
  TABLE_RELATIONSHIP,
  STAGE_GATES,
  viewOf,
} from './types.js'

/** 单个对端的关系行。 */
export interface RelationRow {
  peerId: string
  trust: number
  stage: number
  knownDays: number
  firstSeenAt: number
  updatedAt: number
}

interface StorePort {
  // `any` 而不是 `unknown`：表的形状是「宿主认的结构」，本插件不重复声明一遍；
  // 写成 unknown 会让 `ensureTable(RELATIONSHIP_TABLE)` 在类型层被拒，
  // 而运行时它完全正确。
  ensureTable(spec: any): { issues?: Array<{ code: string; detail: string }> }
  select(table: any, query: unknown): Array<Record<string, unknown>>
  upsert(table: any, row: Record<string, unknown>): unknown
}

interface LogPort {
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
}

export interface ServiceDeps {
  store: StorePort
  log: LogPort
  settings: {
    enable: boolean
    proactiveDailyCap: number
    cooldownMinutes: number
    trustPerTurn: number
  }
  now?: () => number
}

/** 单用户场景：所有对话都归到这一个对端。 */
export const DEFAULT_PEER = 'owner'

const DAY_MS = 86_400_000

/** 关系服务。 */
export class RelationshipService {
  private available = false
  private memory: RelationRow | undefined
  private proactiveUsed = 0
  private proactiveDay = ''
  /** 今天已经加过多少信任（单日上限用）。日内状态，不落库。 */
  private dayGain = 0
  private dayKey = ''
  private lastSpokeAt = 0

  constructor(private readonly deps: ServiceDeps) {}

  /** 建表。失败不抛：关系是可降级的，插件的存在比落盘重要。 */
  ensure(): boolean {
    try {
      const result = this.deps.store.ensureTable(RELATIONSHIP_TABLE)
      for (const issue of result.issues ?? []) {
        this.deps.log.warn('关系表有问题（%s）：%s', issue.code, issue.detail)
      }
      this.available = true
      return true
    } catch (error) {
      this.available = false
      this.deps.log.warn(
        '建关系表失败，本次运行只在内存里记：%s',
        error instanceof Error ? error.message : String(error),
      )
      return false
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }

  /** 读一条关系；内存态或没有行时给初值。 */
  read(peer = DEFAULT_PEER): RelationRow {
    if (!this.available) return this.memory ?? this.fresh(peer)
    try {
      const rows = this.deps.store.select(TABLE_RELATIONSHIP, {
        where: [{ column: 'peer_id', op: 'eq', value: peer }],
        limit: 1,
      })
      const row = rows[0]
      if (row === undefined) return this.fresh(peer)
      return {
        peerId: String(row['peer_id'] ?? peer),
        trust: Number(row['trust'] ?? 0.05),
        stage: Math.trunc(Number(row['stage'] ?? 1)),
        knownDays: Math.trunc(Number(row['known_days'] ?? 0)),
        firstSeenAt: Number(row['first_seen_at'] ?? 0),
        updatedAt: Number(row['updated_at'] ?? 0),
      }
    } catch (error) {
      this.deps.log.warn('读关系失败，按初值处理：%s', String(error))
      return this.fresh(peer)
    }
  }

  private fresh(peer: string): RelationRow {
    const at = this.now()
    return { peerId: peer, trust: 0.05, stage: 1, knownDays: 0, firstSeenAt: at, updatedAt: at }
  }

  private write(row: RelationRow): void {
    if (!this.available) {
      this.memory = row
      return
    }
    try {
      this.deps.store.upsert(TABLE_RELATIONSHIP, {
        peer_id: row.peerId,
        trust: row.trust,
        stage: row.stage,
        known_days: row.knownDays,
        first_seen_at: row.firstSeenAt,
        updated_at: row.updatedAt,
      })
    } catch (error) {
      this.deps.log.warn('写关系失败，本次改动只在内存里：%s', String(error))
      this.memory = row
    }
  }

  /** 一轮有效对话：加信任、按双闸抬阶、刷新在场时间。 */
  touch(peer = DEFAULT_PEER): RelationRow {
    const at = this.now()
    const row = this.read(peer)
    const firstSeen = row.firstSeenAt > 0 ? row.firstSeenAt : at
    // `Math.max(0, …)` 不能省：`firstSeen` 是**读的时候**取的 `now()`，可能比
    // 这里的 `at` 晚几毫秒，`floor(-0.0001)` 会给出 −1 天——一个刚认识的人
    // 显示「认识 −1 天」。
    const knownDays = Math.max(0, Math.floor((at - firstSeen) / DAY_MS))
    // 单日上限 +0.06。
    //
    // 判据必须是「今天已经加了多少」，不是「本行上次更新是不是同一天」：
    // 后者只回答「是不是今天动过」，而每轮 +0.01 的增量本身远小于 0.06，
    // 于是上限永远不生效——一天聊一百轮，信任照样刷满。
    //
    // 累计量放内存（`dayGain`），不落库：它是日内状态，跨重启重来一次
    // 最多多给 0.06，比为此加一列并处理跨天清零的边界要便宜得多。
    const today = new Date(at).toISOString().slice(0, 10)
    if (today !== this.dayKey) {
      this.dayKey = today
      this.dayGain = 0
    }
    const room = DAILY_CAP.up - this.dayGain
    const gain = Math.max(0, Math.min(this.deps.settings.trustPerTurn, room))
    this.dayGain += gain
    const trust = Math.min(1, Math.max(0, row.trust + gain))

    let stage = row.stage
    for (const gate of STAGE_GATES) {
      if (stage >= gate.stage) continue
      if (trust >= gate.trust && knownDays >= gate.days) stage = gate.stage
    }

    const next: RelationRow = {
      peerId: peer,
      trust,
      stage,
      knownDays,
      firstSeenAt: firstSeen,
      updatedAt: at,
    }
    this.write(next)
    this.lastSpokeAt = at
    return next
  }

  /** 当前阶段（数字 1–5）。 */
  stage(peer = DEFAULT_PEER): number {
    return this.read(peer).stage
  }

  /** 面板视图：阶段、信任、认识几天。 */
  snapshot(peer = DEFAULT_PEER) {
    const row = this.read(peer)
    return viewOf({
      peer_id: row.peerId,
      trust: row.trust,
      stage: row.stage,
      known_days: row.knownDays,
      updated_at: row.updatedAt,
    })
  }

  /**
   * 能不能主动开口：阶段、冷却、单日额度三道闸，全过才允许。
   * 只回答「能不能」，说什么由表达那一层决定。
   */
  mayProactive(now = this.now()): { ok: boolean; reason: string } {
    if (!this.deps.settings.enable) return { ok: false, reason: '已关闭' }
    // 阶段闸用「还没到试探期」而不是具体数字：阶段是慢变量，这里只想知道
    // 「熟到能主动了吗」。
    if (this.stage() < 2) return { ok: false, reason: '还不熟' }
    if (this.lastSpokeAt > 0 && now - this.lastSpokeAt < this.deps.settings.cooldownMinutes * 60_000) {
      return { ok: false, reason: '冷却中' }
    }
    const today = new Date(now).toISOString().slice(0, 10)
    if (today !== this.proactiveDay) {
      this.proactiveDay = today
      this.proactiveUsed = 0
    }
    if (this.proactiveUsed >= this.deps.settings.proactiveDailyCap) {
      return { ok: false, reason: '今日额度用完' }
    }
    this.proactiveUsed += 1
    this.lastSpokeAt = now
    return { ok: true, reason: 'ok' }
  }

  /** 隔了多久没说话（毫秒）；从没说过是 `Infinity`。 */
  silence(now = this.now()): number {
    return this.lastSpokeAt === 0 ? Infinity : now - this.lastSpokeAt
  }

  /** 是不是落库可用（面板/日志用）。 */
  get availableNow(): boolean {
    return this.available
  }

  /** 服务键，供日志与诊断核对。 */
  get serviceKey(): string {
    return RELATIONSHIP_SERVICE_KEY
  }
}
