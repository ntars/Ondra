/**
 * `ondra-diary`：把对话原文按天落成文件，一天一个 `YYYY-MM-DD.jsonl`。
 *
 * ## 为什么要有这个插件
 *
 * `memory_raw` 记的是「提炼用得上」的那部分原文，`memory_fact` 记的是事实。
 * 两者都不回答「12 月 2 日那天她到底听到了什么」——而编年史（P2）与冷启动
 * 交接信（P5-01「两天日记」）要的正是这个：**原始的一天**。
 *
 * ## 四个刻意的决定
 *
 * 1. **监听 `session/event` 的 `user/message` / `assistant/message`**，不监听
 *    `turn/end`。后者不带正文；前者逐条给原话，这是唯一稳的入口。
 * 2. **每条到达就写，不按轮攒。** 攒一轮再写看着更整齐，但拦截、超时、用户
 *    中途关窗都会让「攒了一半的轮次」永远等不到 `turn/end`——那些原话就丢了。
 *    这一卡的判据是零丢失，宁可文件里出现「问了没答」的残轮。
 * 3. **不摘要、不改写、不截断。** 摘要就是丢原文；截断是静默丢原文。
 * 4. **写盘失败只记日志。** 回复已经发出去了，磁盘满不该把这一轮变成错误。
 *
 * ## 刻意不做的事
 *
 * - 不判断「这句话值不值得记」。日记是流水账，判断属于提炼（`memory-intake`）。
 * - 不读取历史。只记**从本插件装上之后**发生的事；补历史会与 `memory_raw`
 *   打架，且没有可靠的时刻来源。
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CONFIG_SECTION, completeConfig, normalizeUserLayer, valuesToConfigShape } from './settings.js';
import { DiaryService } from './service.js';
import { CONFIG_SECTION_ID, DIARY_SERVICE_KEY } from './types.js';
/** Cordis 函数插件名。 */
export const name = 'ondra-diary';
/** 一条消息里只取 `text` 块：推理块与附件不是「她说的话」。 */
function textOf(message) {
    const parts = [];
    for (const block of message?.content ?? []) {
        if (block?.type === 'text' && typeof block.text === 'string')
            parts.push(block.text);
    }
    return parts.join('\n').trim();
}
/** `user/message` 与 `assistant/message` 的 `data` 本身就是消息；兼容包一层。 */
function messageOf(event) {
    const data = event?.data;
    if (data === undefined)
        return undefined;
    if (Array.isArray(data.content))
        return data;
    return data.message;
}
/** 会话标识：对象就用它的 `id`，字符串就原样。 */
function sessionIdOf(session) {
    if (typeof session === 'string')
        return session;
    const id = session?.id ?? session?.sessionId;
    return id === undefined ? undefined : String(id);
}
export function apply(ctx, config = {}) {
    const raw = typeof config === 'object' && config !== null ? config : {};
    let built = false;
    const build = (scoped) => {
        if (built)
            return;
        built = true;
        // 1. 配置：schema 在就用它，缺席就用实例配置。
        let effective = raw;
        const schema = scoped.get('ondra-config-schema');
        if (schema !== undefined) {
            try {
                scoped.effect(() => schema.register(CONFIG_SECTION), 'ondra-diary: 注册配置段');
                const resolved = schema.resolve(CONFIG_SECTION_ID, { user: normalizeUserLayer(raw) });
                effective = valuesToConfigShape(resolved.values);
            }
            catch (error) {
                // 早期 logger exporter 还没挂时 warn 会被丢掉，所以这里也用 console 兜一次。
                console.warn('[ondra-diary] 注册配置段失败，退回插件实例配置：' + String(error));
            }
        }
        const settings = completeConfig(effective);
        // 2. 目录：path-layout 是软依赖；它缺席时退回 `~/.ondra/user`。
        //
        // 每次调用都重新 `get`，而不是在这里取一次存起来：layout 可能比本插件晚
        // 几十毫秒才 provide（它也软依赖 identity），存快照的话会一辈子用兜底路径
        // ——而兜底路径与真路径在自定义 `ONDRA_HOME` 时并不相同，日记会写进
        // 用户以为不存在的地方。
        const baseDir = () => {
            const layout = scoped.get('ondra-path-layout');
            const user = layout?.areas?.user;
            return typeof user === 'string' && user !== '' ? user : join(homedir(), '.ondra', 'user');
        };
        const log = scoped.logger ? scoped.logger('ondra.diary') : console;
        const service = new DiaryService({ settings, log, baseDir });
        scoped.effect(() => scoped.provide(DIARY_SERVICE_KEY, service), 'ondra-diary: 注册日记服务');
        // 3. 订阅原文。fire-and-forget：任何异常都只记日志，不影响对话。
        scoped.effect(() => {
            const bus = scoped;
            const off = bus.on('session/event', (session, event) => {
                try {
                    if (event?.type !== 'user/message' && event?.type !== 'assistant/message')
                        return;
                    const message = messageOf(event);
                    if (message === undefined)
                        return;
                    const kind = message.source?.kind;
                    // `source.kind` 只有 user/model 是人类或她自己说的；工具与系统注入不算「这一天」。
                    if (kind !== undefined && kind !== 'user' && kind !== 'model')
                        return;
                    const text = textOf(message);
                    if (text === '')
                        return;
                    const role = event.type === 'user/message' ? 'user' : 'assistant';
                    service.append({
                        at: typeof event.time === 'number' ? event.time : undefined,
                        role,
                        text,
                        session: sessionIdOf(session),
                        turn: message.turn === undefined ? undefined : String(message.turn),
                    });
                }
                catch (error) {
                    log.warn('日记监听出错（本条跳过）：' + String(error));
                }
            });
            return off;
        }, 'ondra-diary: 监听对话原文');
        // 4. 报一次现状，让自检与日志都能读到（§12.2）。
        const stats = service.stats();
        log.info(`日记就绪：目录 ${service.dir}，今天 ${stats.today} 条，已有 ${stats.days} 天`);
    };
    // schema 与 layout 都可能晚到。先到 schema（配置取值依赖它），再补 layout。
    if (ctx.get('ondra-config-schema') !== undefined)
        build(ctx);
    else if (typeof ctx.inject === 'function')
        ctx.inject(['ondra-config-schema'], (scoped) => build(scoped));
    else
        build(ctx);
}
export { DIARY_SERVICE_KEY, CONFIG_SECTION_ID } from './types.js';
export { CONFIG_SECTION, DEFAULT_CONFIG, FIELD_SPECS, completeConfig } from './settings.js';
export { DiaryService } from './service.js';
export { dayOf } from './types.js';
