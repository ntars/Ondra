/** 配置真源：四个字段。形态（阈值、文案）不进配置，否则每台机器的「她」都不一样。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly expressLevel: ExpressFloor;
    readonly breath: boolean;
    readonly awayAfterMs: number;
}
/** 表达门槛：低于这个强度就不表现——她不需要把每次波动都说出来。 */
export type ExpressFloor = 'subtle' | 'open';
/**
 * 段键。与 `cordis.patch.yml` 里那一项的名字一致。
 *
 * 设置页写到 profile 的 `config` 块，装配时原样交给 `apply(ctx, config)`：
 * 段 id 对不上，写进去的值就只是躺在那里的文字。
 */
export declare const CONFIG_SECTION_ID = "emotion";
/** 字段声明表 —— **本插件全部默认值的唯一存放处**。顺序即界面渲染顺序。 */
export declare const FIELD_SPECS: Readonly<{
    readonly enable: {
        readonly kind: "boolean";
        readonly default: true;
        readonly doc: "总开关。关掉后状态仍记录，只是不表现。";
    };
    readonly expressLevel: {
        readonly kind: "enum";
        readonly options: readonly ["subtle", "open"];
        readonly default: "subtle";
        readonly doc: "表达门槛：subtle 起就表现，open 只在强情绪时表现。";
    };
    readonly breath: {
        readonly kind: "boolean";
        readonly default: true;
        readonly doc: "呼吸感动作（单日上限由内核定，不在这里开口子）。";
    };
    readonly awayAfterMs: {
        readonly kind: "number";
        readonly default: 90000;
        readonly min: 15000;
        readonly max: 600000;
        readonly doc: "多久没动静算「不在屏幕前」，默认 90 秒。";
    };
}>;
/** 默认配置。**由声明表派生**，不手写第二份。 */
export declare const DEFAULT_CONFIG: ConfigShape;
/** 段字段键（kebab）→ Config 键（camel）。由 KEY_PAIRS 反向生成。 */
export declare const SECTION_KEYS: Readonly<Record<string, keyof ConfigShape>>;
/** 交给 O-005 的段声明。字段表由 FIELD_SPECS + KEY_PAIRS 派生，不复制。 */
export declare const CONFIG_SECTION: Readonly<{
    id: "emotion";
    title: "情绪";
    fields: Readonly<{
        [k: string]: {
            readonly kind: "boolean";
            readonly default: true;
            readonly doc: "总开关。关掉后状态仍记录，只是不表现。";
        } | {
            readonly kind: "enum";
            readonly options: readonly ["subtle", "open"];
            readonly default: "subtle";
            readonly doc: "表达门槛：subtle 起就表现，open 只在强情绪时表现。";
        } | {
            readonly kind: "boolean";
            readonly default: true;
            readonly doc: "呼吸感动作（单日上限由内核定，不在这里开口子）。";
        } | {
            readonly kind: "number";
            readonly default: 90000;
            readonly min: 15000;
            readonly max: 600000;
            readonly doc: "多久没动静算「不在屏幕前」，默认 90 秒。";
        };
    }>;
    owner: "ondra-emotion";
}>;
/** 判空对象。 */
export declare function isRecord(value: unknown): value is Record<string, unknown>;
/**
 * 把用户层归一化成段字段键（kebab）。
 *
 * 未知键原样保留，交给 O-005 报 `unknown-field`——在这里悄悄吞掉，
 * 用户就只会看到「我填了怎么没生效」。
 */
export declare function normalizeUserLayer(raw: unknown): Record<string, unknown>;
/** 把 O-005 的解析结果（kebab 键）回填成 Config 形状（camel 键）。 */
export declare function valuesToConfigShape(values: unknown): Partial<ConfigShape>;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
