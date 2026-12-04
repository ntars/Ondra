import { type ToolSignal } from './service.js';
export { CONFIG_SECTION, CONFIG_SECTION_ID, DEFAULT_CONFIG, FIELD_SPECS, SECTION_KEYS, completeConfig } from './settings.js';
export { DREAM_KEYS, KEY_PATTERN, MATERIAL_SLICE, MAX_CALLS_PER_IDLE, SCHEDULER_SERVICE_KEY } from './types.js';
export { SchedulerService, decide, noFired } from './service.js';
export type { FiredFlags, MaterialItem, ToolSignal, Wakeup } from './service.js';
export type { ConfigShape } from './settings.js';
/** 函数插件名，与 `package.json` 的 `name` 一致。 */
export declare const name = "ondra-dream-scheduler";
/** 本地日期（`YYYY-MM-DD`）。与 `ondra-diary` 同一口径：UTC 会把凌晨算成前一天。 */
export declare function dayOf(at: number): string;
/** 从会话事件里抠一条工具信号。抠不出就返回 null（不猜）。 */
export declare function toolSignalOf(event: any, at: number): ToolSignal | null;
/**
 * 装配。
 * @param ctx 宿主上下文。
 * @param config 配置行内容。
 */
export declare function apply(ctx: any, config: unknown): void;
