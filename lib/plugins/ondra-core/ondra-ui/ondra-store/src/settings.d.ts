/** 配置真源：四个字段。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly dir: string;
    readonly keepSnapshots: number;
    readonly compactEvery: number;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后 read/write 直接抛错，避免半截写入。";
}, {
    readonly key: "dir";
    readonly note: "数据目录；空表示用运行时默认目录。";
}, {
    readonly key: "keepSnapshots";
    readonly note: "保留多少份快照，默认 7。";
}, {
    readonly key: "compactEvery";
    readonly note: "每多少次写入做一次整理，0 表示不做。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
