/** 配置真源：五个字段。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly port: number;
    readonly maxRestarts: number;
    readonly backoffMs: number;
    readonly healthTimeoutMs: number;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后不自动拉起进程。";
}, {
    readonly key: "port";
    readonly note: "监听端口，默认 9060 的下一跳 3080。";
}, {
    readonly key: "maxRestarts";
    readonly note: "连续失败重启上限，超过就停在失败态。";
}, {
    readonly key: "backoffMs";
    readonly note: "重启退避基数，按次数翻倍。";
}, {
    readonly key: "healthTimeoutMs";
    readonly note: "健康检查超时。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
