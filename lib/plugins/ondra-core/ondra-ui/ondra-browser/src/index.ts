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
  /** 锁定项的展示名（副标题用它，不显示域名，§22.5）。 */
  label?: string
  /** 来源：系统插件登记 or 用户手动添加。 */
  origin?: 'system' | 'user'
  /** 锁定项的完整入口 URL（只给平台层加载，不对外返回）。 */
  url?: string
  /** 稳定标识：锁定项用 owner 作为 id。 */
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
    this.sites.push({ host, origin: 'user' })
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
   * 只允许系统插件调用；`owner` 既作稳定 id 又作来源校验。幂等（同 owner 覆盖）。
   */
  addLocked(input: { url: string; label: string; owner: string }): { ok: boolean; reason?: string } {
    if (!input || typeof input.owner !== 'string' || input.owner === '')
      return { ok: false, reason: 'owner-required' }
    const host = normalize(input.url)
    if (!host) return { ok: false, reason: '地址不合法' }
    const id = input.owner
    const rec: AllowedSite = {
      id,
      host,
      url: input.url,
      locked: true,
      exactHost: true,
      label: input.label,
      origin: 'system',
    }
    const existing = this.sites.find(s => s.id === id)
    if (existing) Object.assign(existing, rec)
    else this.sites.push(rec)
    return { ok: true }
  }

  /** 打开一条锁定白名单（按 id）：返回平台层加载的 URL；对宿主端不暴露。 */
  open(id: string): string | null {
    const s = this.sites.find(x => x.id === id)
    return s ? (s.url ?? `https://${s.host}`) : null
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
