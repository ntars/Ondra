/** 单个对端的关系行。 */
export interface RelationRow {
    peerId: string;
    trust: number;
    stage: number;
    knownDays: number;
    firstSeenAt: number;
    updatedAt: number;
}
interface StorePort {
    ensureTable(spec: any): {
        issues?: Array<{
            code: string;
            detail: string;
        }>;
    };
    select(table: any, query: unknown): Array<Record<string, unknown>>;
    upsert(table: any, row: Record<string, unknown>): unknown;
}
interface LogPort {
    info(...args: unknown[]): void;
    warn(...args: unknown[]): void;
}
export interface ServiceDeps {
    store: StorePort;
    log: LogPort;
    settings: {
        enable: boolean;
        proactiveDailyCap: number;
        cooldownMinutes: number;
        trustPerTurn: number;
    };
    now?: () => number;
}
/** 单用户场景：所有对话都归到这一个对端。 */
export declare const DEFAULT_PEER = "owner";
/** 关系服务。 */
export declare class RelationshipService {
    private readonly deps;
    private available;
    private memory;
    private proactiveUsed;
    private proactiveDay;
    /** 今天已经加过多少信任（单日上限用）。日内状态，不落库。 */
    private dayGain;
    private dayKey;
    private lastSpokeAt;
    constructor(deps: ServiceDeps);
    /** 建表。失败不抛：关系是可降级的，插件的存在比落盘重要。 */
    ensure(): boolean;
    private now;
    /** 读一条关系；内存态或没有行时给初值。 */
    read(peer?: string): RelationRow;
    private fresh;
    private write;
    /** 一轮有效对话：加信任、按双闸抬阶、刷新在场时间。 */
    touch(peer?: string): RelationRow;
    /** 当前阶段（数字 1–5）。 */
    stage(peer?: string): number;
    /** 面板视图：阶段、信任、认识几天。 */
    snapshot(peer?: string): Readonly<{
        peerId: string;
        trust: number;
        stage: number;
        stageLabel: string;
        knownDays: number;
        updatedAt: number;
    }>;
    /**
     * 能不能主动开口：阶段、冷却、单日额度三道闸，全过才允许。
     * 只回答「能不能」，说什么由表达那一层决定。
     */
    mayProactive(now?: number): {
        ok: boolean;
        reason: string;
    };
    /** 隔了多久没说话（毫秒）；从没说过是 `Infinity`。 */
    silence(now?: number): number;
    /** 是不是落库可用（面板/日志用）。 */
    get availableNow(): boolean;
    /** 服务键，供日志与诊断核对。 */
    get serviceKey(): string;
}
export {};
