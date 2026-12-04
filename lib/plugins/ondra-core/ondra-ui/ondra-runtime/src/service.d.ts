/**
 * 运行时状态机：idle → starting → ready → failed，失败按退避重来。
 *
 * 只管状态与节奏，不真的 spawn——进程拉起是平台层（ondra-flutter）的事。
 * 分开的理由：状态机可测，spawn 不可测。
 */
export type RuntimeState = 'idle' | 'starting' | 'ready' | 'restarting' | 'failed';
export interface HealthResult {
    ok: boolean;
    detail?: string;
}
export declare class RuntimeService {
    private readonly maxRestarts;
    private readonly backoffMs;
    private state;
    private restarts;
    constructor(maxRestarts: number, backoffMs: number);
    current(): RuntimeState;
    begin(): void;
    ready(): void;
    /** 失败：算下一次要等多久。超过上限就停在 failed，不再自动重试。 */
    fail(): {
        delayMs: number | null;
    };
    /** 健康检查结果归一：非 2xx、超时、解析失败都算不健康。 */
    check(status: number, elapsedMs: number, timeoutMs: number): HealthResult;
    get attempts(): number;
}
