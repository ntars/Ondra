/** 配置真源：四个字段。 */
export interface ConfigShape {
    readonly enable: boolean;
    readonly allowUnverified: boolean;
    readonly keepBackup: boolean;
    readonly roots: string[];
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "enable";
    readonly note: "总开关；关掉后只读，不安装也不卸载。";
}, {
    readonly key: "allowUnverified";
    readonly note: "允许安装未签名/来源未知的包。";
}, {
    readonly key: "keepBackup";
    readonly note: "卸载前把包复制到备份目录。";
}, {
    readonly key: "roots";
    readonly note: "四个分类目录（core / extensions / dsh-base / custom）。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
