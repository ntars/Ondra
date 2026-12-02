/** 配置真源：四个字段，kebab 键落 `cordis.patch.yml` 的 `config` 块。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly proactiveDailyCap: number;
    readonly cooldownMinutes: number;
    readonly trustPerTurn: number;
}
/** 段 id。与 `types.ts` 的 `CONFIG_SECTION_ID` 必须一致。 */
export declare const CONFIG_SECTION_ID = "relationship";
/** 字段声明。`kind` 决定 O-005 的校验臂。 */
export declare const FIELD_SPECS: Readonly<{
    enable: {
        kind: "boolean";
        default: boolean;
    };
    proactiveDailyCap: {
        kind: "number";
        default: number;
        min: number;
        max: number;
    };
    cooldownMinutes: {
        kind: "number";
        default: number;
        min: number;
        max: number;
    };
    trustPerTurn: {
        kind: "number";
        default: number;
        min: number;
        max: number;
    };
}>;
/** kebab 键 → 字段规格。 */
export declare const SECTION_KEYS: Readonly<{
    [k: string]: {
        kind: "boolean";
        default: boolean;
    } | {
        kind: "number";
        default: number;
        min: number;
        max: number;
    } | {
        kind: "number";
        default: number;
        min: number;
        max: number;
    } | {
        kind: "number";
        default: number;
        min: number;
        max: number;
    };
}>;
/** 交给 O-005 的段声明。 */
export declare const CONFIG_SECTION: Readonly<{
    id: "relationship";
    title: "关系";
    fields: Readonly<{
        [k: string]: {
            kind: "boolean";
            default: boolean;
        } | {
            kind: "number";
            default: number;
            min: number;
            max: number;
        } | {
            kind: "number";
            default: number;
            min: number;
            max: number;
        } | {
            kind: "number";
            default: number;
            min: number;
            max: number;
        };
    }>;
    owner: "ondra-relationship";
}>;
export declare const DEFAULT_CONFIG: ConfigShape;
/** 是不是普通对象（排除数组与 null）。 */
export declare function isRecord(value: unknown): value is Record<string, unknown>;
/**
 * 用户层（camelCase）→ 段层（kebab）。
 *
 * 未知键**原样保留**：丢掉它们等于把用户写错键这件事藏起来，O-005 的
 * `unknown-field` 就永远报不出来。
 */
export declare function normalizeUserLayer(raw: Record<string, unknown>): Record<string, unknown>;
/** 段层（kebab）→ 运行配置（camelCase）。 */
export declare function valuesToConfigShape(values: Record<string, unknown>): Partial<ConfigShape>;
/** 补齐与夹紧。没有 O-005 时的本地最后一层。 */
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
