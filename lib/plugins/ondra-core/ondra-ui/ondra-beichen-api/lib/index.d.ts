import type { Context } from '@deepseek-ai/cordis';
import { type ConfigShape } from './settings.js';
export declare const name = "ondra-beichen-api";
export interface PartnerPreset {
    id: string;
    name: string;
    baseUrl: string;
    apiKeyEnv: string;
    models: {
        id: string;
    }[];
    note: string;
}
export declare function apply(ctx: Context, input?: Partial<ConfigShape>): void;
