/**
 * 配置的单一真源。
 *
 * 只有六个字段：其余都是形态（怎么切词、怎么排序），形态不进配置——
 * 做成配置项就等于每台机器上「她记得什么」都不一样，而这正是最不该可配的东西。
 */
export interface FieldSpec {
    key: keyof ConfigShape;
    /** 手册口径写在这里，改配置的人知道边界在哪。 */
    note: string;
}
export interface ConfigShape {
    readonly enable: boolean;
    readonly recallLimit: number;
    readonly retainDays: number;
    readonly capacity: number;
    readonly autoSummarize: boolean;
    readonly decay: boolean;
}
export declare const FIELD_SPECS: readonly FieldSpec[];
export declare const DEFAULT_CONFIG: ConfigShape;
/** 极端值兜底：配置是用户能改的，改坏了不该让记忆整库失效。 */
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
