import type { Context } from '@deepseek-ai/cordis';
export declare const name = "ondra-chat";
export declare const inject: string[];
export interface SendRequest {
    /** 会话 id；不传表示开新会话。 */
    sessionId?: string;
    text: string;
}
export interface ChatChunk {
    type: 'text' | 'tool' | 'done' | 'error';
    text?: string;
    name?: string;
    message?: string;
}
export declare function apply(ctx: Context): void;
