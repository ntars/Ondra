/**
 * ondra-runtime：运行时守护（合并版）。
 *
 * 旧版 process-host / sandbox / port-picker / startup-check / install-doctor / installer
 * 六个包。新版一个：这些判断必须一起看，否则「端口被占 → 重启 → 再被占」会无限循环。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { RuntimeService } from './service.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'runtime';

export const name = 'ondra-runtime'

class RuntimePluginService extends Service {
  private readonly core: RuntimeService
  private readonly config: ConfigShape

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.config = config
    this.core = new RuntimeService(config.maxRestarts, config.backoffMs)
  }

  state() { return this.core.current() }
  begin() { if (this.config.enable) this.core.begin() }
  ready() { this.core.ready() }
  fail() { return this.core.fail() }
  check(status: number, elapsedMs: number) {
    return this.core.check(status, elapsedMs, this.config.healthTimeoutMs)
  }
  port() { return this.config.port }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  new RuntimePluginService(ctx, completeConfig(input))
}
