/**
 * 配置的单一真源。默认值只在这里写一份，`cordis.patch.yml` 不抄第二份。
 *
 * 门槛数值的出处：手册 §1.7「空闲 2 分钟浅睡 / 5 分钟深睡」。
 * 与 `ondra-memory-dream` 的 `idleShallowMs/idleDeepMs` 默认值一致——这不是重复声明，
 * 而是「叫醒的人」和「判断的人」用同一把尺；尺的**真源在做梦那一侧**，这里只是照着喊。
 */
export declare const CONFIG_SECTION_ID = "dream-scheduler";
export interface ConfigShape {
    enable: boolean;
    tickMs: number;
    shallowMs: number;
    deepMs: number;
    gateAfterMs: number;
    surrealAfterMs: number;
    materialLimit: number;
}
export declare const FIELD_SPECS: Readonly<{
    enable: {
        kind: string;
        default: boolean;
        doc: string;
    };
    tickMs: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
    shallowMs: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
    deepMs: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
    gateAfterMs: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
    surrealAfterMs: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
    materialLimit: {
        kind: string;
        default: number;
        min: number;
        max: number;
        doc: string;
    };
}>;
export declare const SECTION_KEYS: Record<string, string>;
export declare const CONFIG_SECTION: Readonly<{
    id: "dream-scheduler";
    title: "做梦定时";
    fields: Readonly<{
        [k: string]: any;
    }>;
    owner: "ondra-dream-scheduler";
}>;
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
/** 用户层（camel 或 kebab 都收）→ 段字段键。未知键原样保留，交回 O-005 报错。 */
export declare function normalizeUserLayer(raw: unknown): Record<string, unknown>;
export declare function valuesToConfigShape(values: unknown): Record<string, unknown>;
/**
 * 补全并夹紧。**永不抛错**（坏配置退默认，不让插件因为一个数写错就不加载）。
 *
 * 两处保序：
 * 1. `deepMs ≥ shallowMs` —— 否则深睡比浅睡先到，浅睡这一段永远进不去。
 * 2. `gateAfterMs/surrealAfterMs ≥ shallowMs` —— 否则用户刚离开就叫模型，白花钱。
 */
export declare function completeConfig(value: unknown): ConfigShape;
