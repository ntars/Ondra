export class RuntimeService {
    maxRestarts;
    backoffMs;
    state = 'idle';
    restarts = 0;
    constructor(maxRestarts, backoffMs) {
        this.maxRestarts = maxRestarts;
        this.backoffMs = backoffMs;
    }
    current() { return this.state; }
    begin() {
        this.state = this.restarts === 0 ? 'starting' : 'restarting';
    }
    ready() {
        this.state = 'ready';
        this.restarts = 0;
    }
    /** 失败：算下一次要等多久。超过上限就停在 failed，不再自动重试。 */
    fail() {
        this.restarts += 1;
        if (this.restarts > this.maxRestarts) {
            this.state = 'failed';
            return { delayMs: null };
        }
        this.state = 'restarting';
        return { delayMs: this.backoffMs * 2 ** (this.restarts - 1) };
    }
    /** 健康检查结果归一：非 2xx、超时、解析失败都算不健康。 */
    check(status, elapsedMs, timeoutMs) {
        if (elapsedMs > timeoutMs)
            return { ok: false, detail: '超时' };
        if (status < 200 || status >= 300)
            return { ok: false, detail: `HTTP ${status}` };
        return { ok: true };
    }
    get attempts() { return this.restarts; }
}
