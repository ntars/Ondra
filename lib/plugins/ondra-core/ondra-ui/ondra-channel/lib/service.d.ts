/**
 * 通道服务：适配器注册 + 一条投递队列。
 *
 * 适配器（QQ / 飞书 / 邮件）只负责「怎么收发」，排队、群聊判定、忙时策略都在这里，
 * 否则同一个群里三个通道会出现三套不同的礼让规则。
 */
export type ChannelId = 'qq' | 'feishu' | 'mail' | (string & {});
export interface InboundMessage {
    channel: ChannelId;
    chatId: string;
    fromId: string;
    text: string;
    isGroup: boolean;
    at: number;
}
export interface ChannelAdapter {
    readonly id: ChannelId;
    send(chatId: string, text: string): Promise<void>;
}
export declare class ChannelService {
    private readonly allowGroups;
    private readonly policy;
    private readonly maxQueue;
    private readonly adapters;
    private queue;
    private busy;
    constructor(allowGroups: boolean, policy: 'queue' | 'steer' | 'drop', maxQueue: number);
    register(adapter: ChannelAdapter): void;
    /** 入站：群聊拦截 → 忙时策略 → 入队。返回 false 表示这条被丢弃。 */
    accept(msg: InboundMessage): boolean;
    /** 取一条待处理消息（出队）。 */
    next(): InboundMessage | undefined;
    reply(msg: InboundMessage, text: string): Promise<boolean>;
    get pending(): number;
}
