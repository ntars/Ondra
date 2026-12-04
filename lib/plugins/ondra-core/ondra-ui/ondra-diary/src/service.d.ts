import { type AppendReceipt, type DiaryEntry } from './types.js';
import type { ConfigShape } from './settings.js';
/** 落盘端口。默认是 `node:fs`，测试可以换成本地实现或临时目录。 */
export interface DiaryPorts {
    ensureDir(dir: string): void;
    appendLine(file: string, line: string): void;
    readText(file: string): string;
    list(dir: string): string[];
    exists(file: string): boolean;
}
export declare const nodePorts: DiaryPorts;
export interface DiaryLogger {
    info?(message: string): void;
    warn?(message: string): void;
}
export interface DiaryDeps {
    readonly settings: ConfigShape;
    readonly log: DiaryLogger;
    /** `~/.ondra/user` 这一级；layout 缺席时由 index 给兜底值。 */
    readonly baseDir: () => string;
    readonly ports?: DiaryPorts;
    readonly now?: () => number;
}
export interface DiaryStats {
    /** 今天写了几条。 */
    readonly today: number;
    /** 一共几个「天」文件。 */
    readonly days: number;
    /** 写失败次数（本进程内）。 */
    readonly failed: number;
}
/** 日记里的一行（落盘形状，比 `DiaryEntry` 多一个自校验字段）。 */
interface StoredLine extends DiaryEntry {
    readonly chars: number;
}
export declare class DiaryService {
    private readonly deps;
    private readonly ports;
    private readonly recent;
    private failed;
    constructor(deps: DiaryDeps);
    /** 日记目录（绝对路径）。 */
    get dir(): string;
    /** 某天的文件路径。 */
    fileOf(day: string): string;
    /**
     * 追加一条原文。
     *
     * @param input 一条消息（`at` 可省，默认现在）。
     * @returns 回执；失败时 `ok=false` 并带原因。
     */
    append(input: {
        at?: number;
        role: 'user' | 'assistant';
        text: string;
        session?: string;
        turn?: string;
    }): AppendReceipt;
    /** 读回某天的全部条目；文件不在就是空。坏行跳过，不抛。 */
    read(day: string): StoredLine[];
    /** 有记录的日期，升序。 */
    days(): string[];
    /**
     * 原文有没有丢。
     *
     * 判据是逐条 `text.length === chars`：写的时候是多少字，读回来还是多少字。
     * 不做「相似度」判定——摘要不会改变字符数太多，但会换词，那种丢失这里查不出来，
     * 所以本插件干脆不摘要。
     */
    verify(day: string): {
        ok: boolean;
        total: number;
        broken: number[];
    };
    /** 面板/自检用的计数。 */
    stats(): DiaryStats;
    private now;
    private lineCount;
    /** 记住最近 512 个事件键，挡宿主补发造成的重复行。 */
    private remember;
}
export {};
