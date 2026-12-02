export interface StoreOptions {
    keepSnapshots?: number;
    compactEvery?: number;
    log?: { warn: (...args: unknown[]) => void };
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
    private quarantine;
    write(key: string, value: unknown): Promise<void>;
    read<T>(key: string, fallback: T): Promise<T>;
    snapshot(key: string, keep?: number): Promise<string>;
    remove(key: string): Promise<{ ok: boolean; absent?: boolean; error?: string }>;
    keys(): Promise<string[]>;
    today(at?: Date | number): string;
    get writeCount(): number;
}
