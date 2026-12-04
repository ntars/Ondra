export interface StoreOptions {
    keepSnapshots?: number;
    compactEvery?: number;
    log?: {
        warn: (...args: unknown[]) => void;
    };
}
export declare class StoreService {
    private readonly dir;
    private readonly enabled;
    private writes;
    private readonly keepSnapshots;
    private readonly compactEvery;
    private readonly log;
    constructor(dir: string, enabled: boolean, options?: StoreOptions);
    private path;
    private ensureDir;
    /** 坏文件改名隔离，永不覆盖原件——原件是取证材料。 */
    private quarantine;
    /** 原子写：先写 .tmp，再改名；同目录改名是原子操作。 */
    write(key: string, value: unknown): Promise<void>;
    read<T>(key: string, fallback: T): Promise<T>;
    /** 快照：带时间戳，保留最近 N 份。 */
    snapshot(key: string, keep?: number): Promise<string>;
    remove(key: string): Promise<{
        ok: boolean;
        absent?: boolean;
        error?: string;
    }>;
    keys(): Promise<string[]>;
    /** 本地时区的今天；toISOString() 是 UTC，跨时区会差一天。 */
    today(at?: Date | number): string;
    get writeCount(): number;
}
