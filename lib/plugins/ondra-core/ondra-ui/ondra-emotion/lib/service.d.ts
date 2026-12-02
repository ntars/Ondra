/**
 * 情绪服务：状态 + 表现 + 在场。
 *
 * 三者共用一份状态是刻意的——情绪变了，表情与「正在输入」必须同时变；
 * 拆成三个插件时，两边只能靠事件对时，一慢就是一秒的穿帮。
 */
import type { EmotionLevel, EmotionState, Express, Presence } from './types.js';
import { type ConfigShape } from './settings.js';
export declare class EmotionService {
    private config;
    private state;
    private lastActivity;
    private breathUsed;
    private breathDay;
    constructor(config?: ConfigShape);
    configure(next: ConfigShape): void;
    current(): EmotionState;
    /** 记一次波动。level 用整数档，cause 只给日志看，不进模型上下文。 */
    set(level: EmotionLevel, cause?: string): EmotionState;
    /** 该不该表现。门槛在配置里：低档不表现，避免每句话都带表情。 */
    express(): Express;
    /** 在不在屏幕前：打字阶段亮「正在输入」，走神的长停顿一律熄灭。 */
    presence(phase?: 'typing' | 'thinking' | 'idle', now?: number): Presence;
    /** 呼吸感动作：一天最多两次，同一动作一天最多一次。 */
    breathAction(): string | null;
}
