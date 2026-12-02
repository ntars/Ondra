/** 配置真源：五个字段。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly tts: boolean;
    readonly timbre: 'warm' | 'clear' | 'low';
    readonly rate: number;
    readonly asrLanguage: 'zh' | 'yue' | 'en';
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后既不朗读也不识别。";
}, {
    readonly key: "tts";
    readonly note: "朗读回复；长回答只念前两段。";
}, {
    readonly key: "timbre";
    readonly note: "音色：暖 / 清 / 沉。";
}, {
    readonly key: "rate";
    readonly note: "语速百分比，60–160。";
}, {
    readonly key: "asrLanguage";
    readonly note: "识别语言：普通话 / 粤语 / English。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
