/**
 * 插件管理：只做四件事——导入、安装、卸载、导出。
 *
 * 有意不碰「插件跑起来之后的行为」：那些属于各插件自己。
 * 目录分布在四个分类下，所以每条记录都带 `root`，否则卸载时就不知道该删哪一份。
 */
export type PluginRoot = 'ondra-core' | 'ondra-extensions' | 'dsh-base' | 'ondra-custom';
export interface InstalledPlugin {
    id: string;
    version: string;
    root: PluginRoot;
    /** 是否可关闭；core 与 dsh-base 不可关闭。 */
    closable: boolean;
    /** 导入来源，便于审计。 */
    source?: string;
}
export interface PluginPackage {
    id: string;
    version: string;
    /** 包文件名，用于记录与回滚。 */
    file: string;
    verified: boolean;
}
export declare class PluginsService {
    private readonly allowUnverified;
    private installed;
    constructor(allowUnverified: boolean);
    list(): InstalledPlugin[];
    /** 导入：先校验 id 与来源，再决定落到哪个分类。 */
    inspect(pkg: PluginPackage, target: PluginRoot): string | null;
    install(pkg: PluginPackage, target: PluginRoot): InstalledPlugin;
    /** 卸载：不可关闭的插件拒绝卸载（只能禁用，且禁用也要走运行时）。 */
    uninstall(id: string): {
        ok: boolean;
        reason?: string;
    };
    /** 导出：只打包一个插件，不导出它的运行数据。 */
    export(id: string): {
        id: string;
        version: string;
    } | null;
    /** 按分类统计，插件页的标题行用。 */
    counts(): Record<PluginRoot, number>;
}
