export { RELATIONSHIP_SERVICE_KEY, CONFIG_SECTION_ID, STAGE_ZH } from './types.js';
export { CONFIG_SECTION, DEFAULT_CONFIG, FIELD_SPECS, completeConfig } from './settings.js';
export { RelationshipService } from './service.js';
/** Cordis 函数插件名。与 `package.json` 的 `name` 完全一致。 */
export declare const name = "ondra-relationship";
/** 宿主上下文的最小形状（不 import 宿主类型：profile 里没有那个包）。 */
type Context = any;
/** 插件入口。 */
export declare function apply(ctx: Context, config?: unknown): void;
