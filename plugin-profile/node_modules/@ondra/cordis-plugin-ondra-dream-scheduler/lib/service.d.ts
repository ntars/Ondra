/**
 * 数空闲、到点叫醒。**只做这两件事。**
 *
 * 决策（叫哪一支、叫几次）写成纯函数 `decide()`，副作用全部关在 `SchedulerService` 里：
 * 这样「空闲 2 分钟该叫浅睡、5 分钟该叫深睡、叫过就不再叫」可以脱离定时器被断言。
 */
import { type DREAM_KEYS } from './types.js';
import type { ConfigShape } from './settings.js';
/** 一次叫醒。 */
export interface Wakeup {
    /** 叫哪一支。 */
    branch: 'light' | 'gate' | 'surreal';
    /** 轻量的睡眠档（浅/深）。其它分支没有。 */
    stage?: 'shallow' | 'deep';
}
/** 已叫过哪些（每段空闲重置）。 */
export interface FiredFlags {
    shallow: boolean;
    deep: boolean;
    gate: boolean;
    surreal: boolean;
}
export declare function noFired(): FiredFlags;
/**
 * 这一 tick 该叫谁。纯函数：同样的输入永远同样的输出，便于直接断言。
 *
 * 顺序固定（浅 → 深 → 闸式 → 荒诞），同一 tick 最多返回一条：
 * 同一秒里既浅睡又深睡没有意义，深睡那一趟本来就会把浅睡的活重做一遍。
 */
export declare function decide(idleMs: number, fired: FiredFlags, settings: ConfigShape): Wakeup | null;
/** 一条工具信号（喂给轻量分支的五类卡片规则）。 */
export interface ToolSignal {
    at: number;
    tool: string;
    ok: boolean;
}
/** 素材（做梦的原料）：一行原话。 */
export interface MaterialItem {
    source: 'user' | 'assistant';
    text: string;
}
export interface SchedulerDeps {
    settings: ConfigShape;
    log: {
        info: (...args: unknown[]) => void;
        warn: (...args: unknown[]) => void;
    };
    now: () => number;
    /** 按服务键现取：三个实例可能晚于本插件装载。 */
    dream: (key: string) => any;
    /** 今天的原话（gate/surreal 的素材）。缺席时返回空数组。 */
    material: (limit: number) => MaterialItem[];
    keys: typeof DREAM_KEYS;
}
/** 一次叫醒的结果摘要。 */
export interface WakeupResult {
    branch: string;
    ok: boolean;
    written: number;
    cards: number;
    talk: number;
    note: string;
}
/**
 * 定时器本体。
 *
 * 状态只有四样：最后一次活动时刻、本段空闲已叫过谁、工具信号环形缓冲、累计叫醒次数。
 * 全在内存：重启后「空闲」从启动那一刻重新数，最坏多睡一场，比把空闲时长落盘便宜。
 */
export declare class SchedulerService {
    private settings;
    private readonly deps;
    private lastActivityAt;
    private fired;
    private signals;
    private calls;
    private lastNote;
    private running;
    constructor(deps: SchedulerDeps);
    /** 换配置（诊断/热更用）。不动计时状态。 */
    reconfigure(settings: ConfigShape): void;
    /** 有人说话/有事件：重置本段空闲，闸全部打开。 */
    noteActivity(at?: number): void;
    /** 记一条工具信号（保留最近 500 条，够五类规则看连续失败与调用频次）。 */
    noteToolSignal(signal: ToolSignal): void;
    /** 当前空挂了多久。 */
    idleMs(at?: number): number;
    /** 看一眼、叫一次。定时器每 `tickMs` 调它。 */
    tick(at?: number): Promise<WakeupResult | null>;
    /** 真正去叫。 */
    private wake;
    /** 递给做梦那一侧的素材：今天的最后几条原话。 */
    private materialItems;
    /** 诊断读数（自检与日志用）。 */
    stats(): {
        enable: boolean;
        idleMs: number;
        fired: {
            shallow: boolean;
            deep: boolean;
            gate: boolean;
            surreal: boolean;
        };
        signals: number;
        lastNote: string;
    };
}
