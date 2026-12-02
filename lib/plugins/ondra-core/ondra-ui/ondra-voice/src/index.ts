/**
 * ondra-voice：语音插件（合并版）。
 *
 * 旧版 asr / tts / tts-gate / oral 四个包。新版一个：听与说是一条链路，
 * 识别的断句决定朗读的换气位置，拆开就会各说各的。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { VoiceService } from './service.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'voice';

export const name = 'ondra-voice'

class VoicePluginService extends Service {
  private readonly core: VoiceService
  private readonly enabled: boolean

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.enabled = config.enable
    this.core = new VoiceService(config.tts, config.timbre, config.rate)
  }

  plan(answer: string) { return this.enabled ? this.core.plan(answer) : [] }
  startListening() { if (this.enabled) this.core.startListening() }
  stopListening() { this.core.stopListening() }
  heard(text: string, elapsedMs: number) { return this.core.heard(text, elapsedMs) }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  new VoicePluginService(ctx, completeConfig(input))
}
