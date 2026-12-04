/** 配置真源：五个字段。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly allowGroups: boolean;
    readonly sandbox: boolean;
    readonly busyPolicy: 'queue' | 'steer' | 'drop';
    readonly maxQueue: number;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后不再受理任何入站消息。";
}, {
    readonly key: "allowGroups";
    readonly note: "是否回应群聊；关掉只回应私聊。";
}, {
    readonly key: "sandbox";
    readonly note: "QQ 沙箱环境：先在测试频道跑通。";
}, {
    readonly key: "busyPolicy";
    readonly note: "通道繁忙时：排队 / 插话 / 丢弃。";
}, {
    readonly key: "maxQueue";
    readonly note: "排队上限，超过按策略处理。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
