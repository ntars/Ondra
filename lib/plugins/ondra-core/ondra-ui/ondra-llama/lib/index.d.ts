import type { Context } from '@deepseek-ai/cordis';
import { type ConfigShape } from './settings.js';
export declare const name = "ondra-llama";
export interface LocalModel {
    /** 文件名，作为 id。 */
    id: string;
    /** 完整路径。 */
    path: string;
    /** 字节数。 */
    size: number;
}
export interface ServerState {
    running: boolean;
    pid?: number;
    port: number;
    model?: string;
    /** 最后一行日志，失败时给界面看。 */
    lastLine?: string;
}
export declare function apply(ctx: Context, input?: Partial<ConfigShape>): void;
