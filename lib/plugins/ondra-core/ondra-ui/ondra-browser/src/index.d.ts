import type { Context } from '@deepseek-ai/cordis';
export declare const name = "ondra-browser";
export interface AllowedSite {
    host: string;
    note?: string;
}
export declare function apply(ctx: Context): void;
