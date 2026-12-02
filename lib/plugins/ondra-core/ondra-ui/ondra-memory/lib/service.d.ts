/**
 * 记忆服务：一个 Map 加四条规则。
 *
 * 为什么不拆成「抽取 / 去重 / 衰减 / 召回」四个插件：它们改的是同一份数据，
 * 拆开之后「谁最后写」要靠事件顺序去猜，而顺序一错，记忆就会自相矛盾。
 * 合并成一个服务，写入只有一条路径，读的时候才敢解释「为什么是这条」。
 */
import type { MemoryPoint, RecallHit } from './types.js';
import { type ConfigShape } from './settings.js';
export declare class MemoryStore {
    private readonly points;
    private config;
    constructor(config?: ConfigShape);
    configure(next: ConfigShape): void;
    /** 写入一条。重复文本不新建，只累加引用——这就是「去重」。 */
    remember(text: string, kind?: MemoryPoint['kind'], now?: number): MemoryPoint;
    /** 两件事连起来。双向存，读时取并集，避免「A 认识 B、B 不认识 A」。 */
    link(a: string, b: string): boolean;
    /** 召回：关键词 + 最近被用到 + 一跳邻居，三者取大。 */
    recall(query: string, now?: number): RecallHit[];
    /** 被召回就记一次引用：衰减看的是这个时间，不是写入时间。 */
    touch(ids: readonly string[], now?: number): void;
    snapshot(): MemoryPoint[];
    private expired;
    /** 超容量时按 lastUsedAt 淘汰——不是按写入时间，越常用越该留下。 */
    private evictIfNeeded;
}
