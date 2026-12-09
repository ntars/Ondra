/**
 * ondra-beichen-api：合作 API。
 *
 * 它不实现请求，也不存密钥——只回答一个问题：**合作方的这套接口长什么样**。
 * 模型基座把它当成一组 provider 预设（id / name / baseUrl / apiKeyEnv / models），
 * 换合作方就是换这个插件的配置，界面与基座一行不用改。
 *
 * 另提供一个 `beichenapi` 服务（§22.2）：北辰注册入口。入口 URL 与推广参数只在
 * `ui/entry.dart` + `src/entry.ts`，这里 `open()` **不接受参数、不返回 URL**，
 * 只把注册页登记进浏览器白名单（locked）并在平台层打开。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { entryUrl, verifyEntry } from './entry.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 */
const SERVICE_KEY = 'partnerApi';
const ENTRY_SERVICE_KEY = 'beichenapi';

export const name = 'ondra-beichen-api'

export interface PartnerPreset {
  id: string
  name: string
  baseUrl: string
  apiKeyEnv: string
  models: { id: string }[]
  note: string
}

class PartnerApiService extends Service {
  private config: ConfigShape

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.config = config
  }

  /** 当前合作方的预设。地址为空时界面会让用户先补地址再添加。 */
  catalog(): PartnerPreset[] {
    return [
      {
        id: 'partner',
        name: this.config.label,
        baseUrl: this.config.baseUrl,
        apiKeyEnv: this.config.apiKeyEnv,
        models: this.config.models.map(id => ({ id })),
        note: '地址与模型目录由合作方提供；换一家改本插件配置即可',
      },
    ]
  }
}

const ENTRY_ID = 'ondra-beichen-api'

/** 北辰注册入口服务（§22.2）：entry/open/verify/available。open 无参、不返回 URL。 */
class BeichenApiService extends Service {
  private ctxRef: Context

  constructor(ctx: Context) {
    super(ctx, ENTRY_SERVICE_KEY)
    this.ctxRef = ctx
  }

  /** 入口可用性：指纹一致即可用（宿主据此决定按钮是否出现）。 */
  get available(): boolean {
    return verifyEntry()
  }

  /** 入口描述（界面按钮名）。不含 URL。 */
  entry(): { id: string; label: string } {
    return { id: 'register', label: '北辰 API' }
  }

  /** 打开注册页：校验指纹 → 登记锁定白名单 → 平台层打开。全程不向宿主返回 URL。 */
  async open(): Promise<{ ok: boolean; reason?: string }> {
    if (!verifyEntry()) return { ok: false, reason: 'entry-corrupted' }
    const browser = (this.ctxRef as unknown as { get?: (k: string) => any }).get?.('browser')
    if (!browser) return { ok: false, reason: 'browser-unavailable' }
    if (typeof browser.addLocked !== 'function') return { ok: false, reason: 'whitelist-missing' }
    const reg = browser.addLocked({ url: entryUrl, label: '北辰 API', owner: ENTRY_ID })
    if (reg && reg.ok === false) return { ok: false, reason: reg.reason }
    if (typeof browser.open === 'function') {
      browser.open(ENTRY_ID)
      return { ok: true }
    }
    return { ok: false, reason: 'open-unavailable' }
  }

  /** 自检：指纹对 + 浏览器具备锁定白名单能力。 */
  verify(): { ok: boolean; reason?: string } {
    if (!verifyEntry()) return { ok: false, reason: 'entry-corrupted' }
    const browser = (this.ctxRef as unknown as { get?: (k: string) => any }).get?.('browser')
    if (!browser) return { ok: false, reason: 'browser-unavailable' }
    if (typeof browser.addLocked !== 'function') return { ok: false, reason: 'whitelist-missing' }
    return { ok: true }
  }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  void new PartnerApiService(ctx, completeConfig(input))
  void new BeichenApiService(ctx)
}
