/**
 * P5 假机器人平台（手册 §17.10 P5：用假平台定契约，不接真平台）。
 *
 * 它实现了手册 §17.6.1 必须五的完整适配器接口 `start/stop/status/send/on`，
 * 并额外提供三个**仅供门禁驱动**的方法：`emit()` 推入站原值、`disconnect()` 模拟掉线、
 * `waitConnected()` 等重连收敛。适配器自身不拼 threadKey、不做幂等、不做限流——
 * 那些都是 `bot-core` 的职责，假平台故意什么都不替它做。
 */
import { ReconnectController } from '../../plugin-profile/node_modules/@ondra/cordis-plugin-ondra-bot-core/lib/reconnect.js';

export class FakeBotPlatform {
    /**
     * @param {object} options
     * @param {string} options.platform 平台名（qq / feishu / ...）。
     * @param {string} options.botId 机器人 id。
     * @param {number} options.connectFailures 前 N 次建连失败（测退避）。
     * @param {number} options.baseMs 退避基线（测试里调小，默认仍是 1000ms）。
     * @param {number} options.capMs 退避上限。
     * @param {object} options.log 日志。
     */
    constructor({
        platform = 'qq', botId = 'bot-fake', connectFailures = 0,
        baseMs = 1000, capMs = 60_000, log,
    } = {}) {
        this.platform = platform;
        this.botId = botId;
        this.handlers = new Set();
        this.sent = [];
        this.connectCalls = 0;
        this.disconnectCalls = 0;
        this.failuresRemaining = connectFailures;
        this.controller = new ReconnectController({
            connect: async () => {
                this.connectCalls += 1;
                if (this.failuresRemaining > 0) {
                    this.failuresRemaining -= 1;
                    throw new Error(`fake ${platform} connect refused #${this.connectCalls}`);
                }
            },
            disconnect: async () => {
                this.disconnectCalls += 1;
            },
            baseMs,
            capMs,
            log,
        });
    }

    /** 建连。重复调用不重复建连。 */
    async start() {
        return this.controller.start();
    }

    /** 幂等停止：连续调用只断连一次。 */
    async stop() {
        return this.controller.stop();
    }

    /** 全程可读，UI 可直接渲染。 */
    status() {
        return {
            platform: this.platform,
            botId: this.botId,
            ...this.controller.status(),
            connectCalls: this.connectCalls,
            disconnectCalls: this.disconnectCalls,
            sentCount: this.sent.length,
        };
    }

    /** 投递：只记录，不判定幂等/限流。 */
    async send(threadKey, payload = {}) {
        this.sent.push({
            threadKey,
            text: payload.text,
            clientToken: payload.clientToken,
            at: Date.now(),
        });
        return { ok: true, messageId: `fake-${this.sent.length}` };
    }

    /** 订阅入站事件，返回退订函数。 */
    on(handler) {
        this.handlers.add(handler);
        return () => this.handlers.delete(handler);
    }

    /**
     * 推入站原值。刻意不接受 threadKey——它只能由 bot-core 归一时构造。
     * @returns {Promise<unknown[]>} 各订阅者处理完成的时刻（门禁据此断言顺序）。
     */
    emit(raw) {
        return Promise.all([...this.handlers].map((handler) => handler(raw)));
    }

    /** 模拟掉线：触发 bot-core 共用的指数退避状态机。 */
    disconnect(reason = 'fake connection reset') {
        return this.controller.noteDisconnect(new Error(reason));
    }

    /** 等待重连收敛（测试夹具，带超时避免挂死）。 */
    async waitConnected(timeoutMs = 2000) {
        const deadline = Date.now() + timeoutMs;
        while (!this.status().connected && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 2));
        }
        return this.status();
    }
}
