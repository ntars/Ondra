/** Cordis 函数插件名。 */
export declare const name = "ondra-diary";
/** 本插件的上下文（只用结构化面，不 import cordis）。 */
type Context = any;
export declare function apply(ctx: Context, config?: unknown): void;
export { DIARY_SERVICE_KEY, CONFIG_SECTION_ID } from './types.js';
export { CONFIG_SECTION, DEFAULT_CONFIG, FIELD_SPECS, completeConfig } from './settings.js';
export { DiaryService } from './service.js';
export { dayOf } from './types.js';
