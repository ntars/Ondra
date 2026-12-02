import type { Context } from '@deepseek-ai/cordis';
import { type ConfigShape } from './settings.js';
export declare const name = "ondra-memory";
export interface Config extends Partial<ConfigShape> {
}
export declare function apply(ctx: Context, config?: Config): void;
