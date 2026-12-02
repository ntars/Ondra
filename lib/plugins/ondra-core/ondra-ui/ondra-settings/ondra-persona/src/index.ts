/**
 * ondra-persona：人设插件（合并版）。
 *
 * 旧版把 loading / vars / assemble / evolve 拆成四个包，新版一个：
 * 它们操作的是同一个对象——当前身份，以及它渲染出的那一段提示词。
 */
import { Service } from '@deepseek-ai/cordis'
import type { Context } from '@deepseek-ai/cordis'
import { completeConfig, type ConfigShape } from './settings.js'
import { PersonaService, type PersonaPack } from './service.js'

/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'persona';

export const name = 'ondra-persona'

class PersonaPluginService extends Service {
  private readonly core = new PersonaService()
  private readonly config: ConfigShape

  constructor(ctx: Context, config: ConfigShape) {
    super(ctx, SERVICE_KEY)
    this.config = config
    this.core.setEnabled(config.enable)
  }

  /** 由装配方灌入已解析的包（读盘在包加载器里，不在这里）。 */
  install(packs: PersonaPack[]): void {
    this.core.load(packs, this.config.defaultPack)
  }

  switch(id: string): boolean {
    return this.config.hotSwitch ? this.core.switch(id) : false
  }

  active(): PersonaPack | undefined { return this.core.active() }
  list(): PersonaPack[] { return this.core.list() }
  segment(): string { return this.core.segment() }
}

export function apply(ctx: Context, input: Partial<ConfigShape> = {}): void {
  new PersonaPluginService(ctx, completeConfig(input))
}
