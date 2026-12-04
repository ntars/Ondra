/** 补全后的形状。 */
export interface ConfigShape {
    readonly enable: boolean;
    /** `~/.ondra/user/` 下的子目录名。 */
    readonly dir: string;
}
/** 字段规格，交给 `ondra-config-schema` 渲染与校验。 */
export declare const FIELD_SPECS: Readonly<{
    enable: {
        kind: "boolean";
        default: boolean;
    };
    dir: {
        kind: "string";
        default: string;
        pattern: string;
    };
}>;
/** kebab → camel。 */
export declare const SECTION_KEYS: Readonly<Record<string, keyof ConfigShape>>;
/** 段描述。 */
export declare const CONFIG_SECTION: Readonly<{
    id: "diary";
    title: "日记";
    owner: "ondra-diary";
    fields: Readonly<{
        [k: string]: {
            kind: "boolean";
            default: boolean;
        } | {
            kind: "string";
            default: string;
            pattern: string;
        };
    }>;
}>;
export declare const DEFAULT_CONFIG: ConfigShape;
/**
 * 把插件实例配置（camel 或 kebab 都可能）翻成 schema 的 user 层。
 *
 * 未知键**原样保留**：那是用户写错了字段名，应该由 O-005 报 `unknown-field`，
 * 在这里悄悄丢掉等于替他改配置。
 */
export declare function normalizeUserLayer(raw: unknown): Record<string, unknown>;
/** schema 层（kebab）→ 运行时形状（camel）。 */
export declare function valuesToConfigShape(values: Record<string, unknown>): Partial<ConfigShape>;
/**
 * 补全 + 校验。非法值回退默认，绝不抛。
 *
 * @param partial 已合并的配置。
 * @returns 一定可用的配置。
 */
export declare function completeConfig(partial: Partial<ConfigShape> | undefined): ConfigShape;
