/** 配置真源：三个字段；提供商与模型目录是数据，不是配置。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly defaultModel: string;
    readonly providerTimeoutMs: number;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后 resolve() 返回 undefined。";
}, {
    readonly key: "defaultModel";
    readonly note: "默认模型 id；空表示取第一个可用。";
}, {
    readonly key: "providerTimeoutMs";
    readonly note: "单次请求超时，默认 60 秒。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
