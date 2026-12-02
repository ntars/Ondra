/**
 * ondra-model：模型网关（运行时侧）。
 *
 * 与界面侧的 `ondra-models`（设置页）共用同一套字段，但职责不同：
 * 界面负责编辑，这里负责解析与校验——两边各写一遍，迟早会走形。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { ModelService, type Provider } from './service.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'modelBase';

export const name = 'ondra-model'

class ModelPluginService extends Service {
  private readonly core = new ModelService()
  private readonly config: ConfigShape

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.config = config
  }

  setProviders(list: Provider[]) { this.core.setProviders(list) }
  providers() { return this.core.providers_() }
  check(p: Provider, m: Provider) { return this.core.checkModel(p, m.models[0]) }
  resolve() {
    if (!this.config.enable) return undefined
    return this.core.resolve(this.config.defaultModel)
  }
  timeout() { return this.config.providerTimeoutMs }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  new ModelPluginService(ctx, completeConfig(input))
}
