/**
 * ondra-emotion：情绪插件（合并版）。
 *
 * 旧版拆成 emotion-core / diffuse / express / project / stage / breath / absence
 * 等近十个包。新版合并：**它们共用一份状态**，拆开之后「表情变了但正在输入还亮着」
 * 这种穿帮就得靠事件对时去补。
 */
/**
 * 本仓插件一律是**函数插件**：不 import `@deepseek-ai/cordis`。
 *
 * 早先这里写的是 `class EmotionPluginService extends Service`（官方包的写法），
 * 后果是 profile 里没有 `@deepseek-ai/cordis` 这个包——它是宿主内置的，
 * 装配时 loader 解析不到，插件被静默跳过：patch 里有条目、`--dump-config`
 * 里看得见、日志里一个字都没有。
 */
type Context = any;
import { type ConfigShape } from './settings.js';
export declare const name = "ondra-emotion";
export interface Config extends Partial<ConfigShape> {
}
export declare function apply(ctx: Context, config?: Config): void;
export {};
