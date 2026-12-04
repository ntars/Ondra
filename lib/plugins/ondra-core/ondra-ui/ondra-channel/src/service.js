export class ChannelService {
    allowGroups;
    policy;
    maxQueue;
    adapters = new Map();
    queue = [];
    busy = false;
    constructor(allowGroups, policy, maxQueue) {
        this.allowGroups = allowGroups;
        this.policy = policy;
        this.maxQueue = maxQueue;
    }
    register(adapter) {
        this.adapters.set(adapter.id, adapter);
    }
    /** 入站：群聊拦截 → 忙时策略 → 入队。返回 false 表示这条被丢弃。 */
    accept(msg) {
        if (msg.isGroup && !this.allowGroups)
            return false;
        if (this.busy) {
            if (this.policy === 'drop')
                return false;
            if (this.policy === 'steer')
                this.queue.unshift(msg);
            else
                this.queue.push(msg);
        }
        else {
            this.queue.push(msg);
        }
        if (this.queue.length > this.maxQueue)
            this.queue.shift();
        return true;
    }
    /** 取一条待处理消息（出队）。 */
    next() {
        this.busy = this.queue.length > 0;
        return this.queue.shift();
    }
    async reply(msg, text) {
        const adapter = this.adapters.get(msg.channel);
        if (!adapter)
            return false;
        await adapter.send(msg.chatId, text);
        return true;
    }
    get pending() { return this.queue.length; }
}
