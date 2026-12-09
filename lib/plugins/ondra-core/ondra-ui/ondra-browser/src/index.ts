/**
 * ondra-browser：内嵌浏览器与白名单。
 *
 * 只做两件事：**谁能打开、打开什么**。真正的渲染在平台层（WKWebView），
 * 白名单判定放在这里，后续「读网页」的工具也要走同一个判定。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 */
const SERVICE_KEY = 'browser';

export const name = 'ondra-browser'

export interface AllowedSite {
  host: string
  note?: string
  /** 锁定项：设置页不显示「移除」，`remove()` 也删不掉（§22.5）。 */
  locked?: boolean
  /** 锁定项只做精确 host 匹配，不放行子域。 */
  exactHost?: boolean
  /** 锁定项的展示名（只在内部用，不进用户白名单列表）。 */
  label?: string
  /** 锁定项的完整入口 URL（只给平台层加载，不对外返回）。 */
  origin?: string
  /** 锁定项稳定标识，`open(id)` 用它定位。 */
  id?: string
}

class BrowserService extends Service {
  private sites: AllowedSite[] = []

  constructor(ctx: Context) {
    super(ctx, SERVICE_KEY)
  }

  /** 用户可见白名单：锁定项（如注册入口）不展示。 */
  list(): AllowedSite[] {
    return this.sites.filter(s => !s.locked).map(s => ({ ...s }))
  }

  add(url: string): string | null {
    const host = normalize(url)
    if (!host) return '地址不合法'
    if (this.sites.some(s => s.host === host)) return '已在白名单里'
    this.sites.push({ host })
    return null
  }

  remove(host: string): void {
    // 锁定项移除不动（§22.5：配置改不了）。
    this.sites = this.sites.filter(s => !(s.host === host && !s.locked))
  }

  /** 只有白名单里的 host 才允许加载；普通项子域按后缀匹配，锁定项精确匹配。 */
  allows(url: string): boolean {
    const host = normalize(url)
    if (!host) return false
    return this.sites.some(s =>
      s.locked && s.exactHost
        ? host === s.host
        : (host === s.host || host.endsWith(`.${s.host}`)),
    )
  }

  /**
   * 登记一条锁定白名单（注册入口专用，§22.5）：不显示、删不掉、只精确匹配。
   * 幂等：同 id 覆盖更新。返回 `{ error? }`。
   */
  addLocked(input: { id: string; host: string; label: string; origin: string }): { error?: string } {
    const host = normalize(input.host)
    if (!host) return { error: '地址不合法' }
    const existing = this.sites.find(s => s.id === input.id)
    if (existing) {
      existing.host = host
      existing.locked = true
      existing.exactHost = true
      existing.label = input.label
      existing.origin = input.origin
      return {}
    }
    this.sites.push({ id: input.id, host, locked: true, exactHost: true, label: input.label, origin: input.origin })
    return {}
  }

  /** 打开一条锁定白名单（按 id）：返回给平台层加载的 URL；对 host 端不暴露。 */
  open(id: string): string | null {
    const s = this.sites.find(x => x.id === id)
    return s ? (s.origin ?? `https://${s.host}`) : null
  }
}

function normalize(url: string): string | null {
  try {
    const u = new URL(url.includes('://') ? url : `https://${url}`)
    return u.host
  } catch {
    return null
  }
}

export function apply(ctx: Context): void {
  void new BrowserService(ctx)
}
