/**
 * ondra-chat：右栏与内核之间的接线。
 *
 * 一轮对话 = `ctx.agents` 取/建 agent → `handle.send()` 推一条用户消息 →
 * agent-loop 自己跑完「模型 → 工具 → 模型」，增量从事件流里出来。
 * 这里只管三件事：取 agent、转发增量、停止。
 */
import { Service } from '@deepseek-ai/cordis';
/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'ondraChat';

export const name = 'ondra-chat';
export const inject = ['agents'];
class ChatService extends Service {
    constructor(ctx) {
        super(ctx, SERVICE_KEY);
    }
    get agents() {
        return this.ctx.agents;
    }
    async *send(req) {
        const agent = req.sessionId
            ? this.agents.get(req.sessionId)
            : await this.agents.create({});
        if (!agent) {
            yield { type: 'error', message: `会话不存在：${req.sessionId}` };
            return;
        }
        for await (const event of agent.send(req.text)) {
            if (event.type === 'text')
                yield { type: 'text', text: event.text };
            else if (event.type === 'tool')
                yield { type: 'tool', name: event.name };
        }
        yield { type: 'done' };
    }
    stop(sessionId) {
        this.agents.get(sessionId)?.stop();
    }
    history(sessionId) {
        return this.agents.get(sessionId)?.history() ?? [];
    }
}
export function apply(ctx) {
    // 只暴露三个方法；右栏不再需要知道内核里的任何其他概念。
    void new ChatService(ctx);
}
