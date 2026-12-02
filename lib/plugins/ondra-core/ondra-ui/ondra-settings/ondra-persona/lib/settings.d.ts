/** 配置真源：三个字段。文案与语气不在配置里——那是包的事。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly defaultPack: string;
    readonly hotSwitch: boolean;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后不注入人设段，回到通用助手口吻。";
}, {
    readonly key: "defaultPack";
    readonly note: "启动时用哪个包（slug）；空表示取磁盘上第一个。";
}, {
    readonly key: "hotSwitch";
    readonly note: "允许运行期切换；关掉后只能重启生效。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
