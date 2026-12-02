import { CONFIG_SECTION, CONFIG_SECTION_ID, completeConfig, isRecord, normalizeUserLayer, valuesToConfigShape, } from './settings.js';
import { EmotionService } from './service.js';
import { EMOTION_SERVICE } from './types.js';
export const name = 'ondra-emotion';
/** 对外暴露的服务面。没有常驻资源，卸载时只需要把服务摘掉。 */
function createApi(core) {
    return {
        state: () => core.current(),
        set: (level, cause) => core.set(level, cause),
        express: () => core.express(),
        presence: (phase = 'idle') => core.presence(phase),
        breath: () => core.breathAction(),
        configure: (next) => core.configure(next),
    };
}
/**
 * 向 O-005 注册配置段。
 *
 * 注册放进 `ctx.effect` 里：段是本插件的资源，卸载时必须一起撤，
 * 否则重载后第二次注册会撞「段键已被占用」。
 */
function registerSection(ctx, schema) {
    try {
        ctx.effect(() => schema.register(CONFIG_SECTION, name), 'ondra-emotion: 注册配置段');
        return true;
    }
    catch (error) {
        // 早期 logger 的 exporter 还没挂，warn 会被静默丢弃；这一行必须走 stderr。
        // 早期的 logger exporter 还没挂，warn 会被静默丢弃；这一行走 stderr 才留得住。
        console.warn('[ondra-emotion] 注册配置段失败，退回插件实例配置：' + String(error));
        return false;
    }
}
export function apply(ctx, config = {}) {
    const raw = isRecord(config) ? config : {};
    // 只装一次。没有这道闸，schema 晚到时「先按默认值建、再按合并值建」会让服务
    // 被 provide 两遍——第二遍要么覆盖、要么撞「键已占用」，两种都难查。
    let built = false;
    const build = (scoped) => {
        if (built)
            return;
        built = true;
        let effective = raw;
        const schema = scoped.get('ondra-config-schema');
        if (schema !== undefined && registerSection(scoped, schema)) {
            try {
                // 用户层用 kebab 键交给 O-005（§8.4 只认小写），回来再换成 camel 键。
                const resolved = schema.resolve(CONFIG_SECTION_ID, {
                    user: normalizeUserLayer(raw),
                });
                if (resolved !== undefined) {
                    effective = valuesToConfigShape(resolved.values);
                }
            }
            catch {
                // 解析失败就用插件实例配置，绝不让配置问题阻断宿主启动。
            }
        }
        const settings = completeConfig(effective);
        const core = new EmotionService(settings);
        scoped.effect(() => scoped.provide(EMOTION_SERVICE, createApi(core)), 'ondra-emotion: 注册情绪服务');
        // 一行就绪日志：没有它，「插件没装」「装上了但 apply 没跑」「跑了但配置没读到」
        // 三种情况在日志里长得一模一样，而它们的修法完全不同。
        const identity = scoped.get('ondra-identity');
        const log = scoped.logger(identity ? identity.loggerName('emotion') : 'ondra.emotion');
        log.info('情绪插件就绪：总开关 %s，表达门槛 %s，呼吸 %s，离席判定 %s ms', settings.enable ? '开' : '关', settings.expressLevel, settings.breath ? '开' : '关', settings.awayAfterMs);
    };
    // 配置段要注册到 `ondra-config-schema`，而它的 apply 可能晚于本插件：
    // 当场取不到就挂一个服务到位的回调，而不是按默认值先把服务建起来。
    if (ctx.get('ondra-config-schema') !== undefined) {
        build(ctx);
    }
    else if (typeof ctx.inject === 'function') {
        ctx.inject(['ondra-config-schema'], (scoped) => build(scoped));
    }
    else {
        build(ctx);
    }
}
