/**
 * ondra-channel：通道插件（合并版）。
 *
 * 旧版有 dsh-client / desktop-bridge 两个包，加上后来的各类机器人适配。
 * 新版一个：**一条通道一种适配，投递策略只有一套**。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { ChannelService, type ChannelAdapter, type InboundMessage } from './service.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'channel';

export const name = 'ondra-channel'

class ChannelPluginService extends Service {
  private readonly core: ChannelService
  private readonly enabled: boolean

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.enabled = config.enable
    this.core = new ChannelService(config.allowGroups, config.busyPolicy, config.maxQueue)
  }

  register(adapter: ChannelAdapter) { this.core.register(adapter) }
  accept(msg: InboundMessage) { return this.enabled && this.core.accept(msg) }
  next() { return this.core.next() }
  reply(msg: InboundMessage, text: string) { return this.core.reply(msg, text) }
  pending() { return this.core.pending }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  new ChannelPluginService(ctx, completeConfig(input))
}
