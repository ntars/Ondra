/**
 * `ondra-relationship`：关系与主动（合并版）。
 *
 * 旧版把 first-meet / identity / worldbook / proactive-gate / proactive-quota /
 * rhythm 拆成多个包。新版一个：主动说话的额度取决于关系阶段，
 * 分开算就会「刚认识却天天找你」。
 *
 * ## 为什么是函数插件，不是 `class extends Service`
 *
 * 本仓 79 个在跑的插件全是 `export function apply(ctx, config)`。照官方 cordis
 * 包写 `class extends Service` 会 `import '@deepseek-ai/cordis'`，而 profile 里
 * 没有这个包（它是宿主内置的）——表现为 `ERR_MODULE_NOT_FOUND`，而装配层
 * 完全静默：patch 里有条目、`--dump-config` 里看得见、日志里一个字没有。
 *
 * ## 为什么要等 `ondra-store-sqlite`
 *
 * apply 顺序由 inject 拓扑决定，不由 YAML 行序决定。同步 `ctx.get()` 拿到
 * `undefined` 就直接退化成内存态，而那时日志只会写「只在内存里记」——
 * 看起来像「能跑」，其实每次重启关系归零。
 */
import { CONFIG_SECTION, CONFIG_SECTION_ID, completeConfig, isRecord, normalizeUserLayer, valuesToConfigShape, } from './settings.js';
import { RelationshipService } from './service.js';
import { RELATIONSHIP_SERVICE_KEY, STAGE_ZH } from './types.js';
export { RELATIONSHIP_SERVICE_KEY, CONFIG_SECTION_ID, STAGE_ZH } from './types.js';
export { CONFIG_SECTION, DEFAULT_CONFIG, FIELD_SPECS, completeConfig } from './settings.js';
export { RelationshipService } from './service.js';
/** Cordis 函数插件名。与 `package.json` 的 `name` 完全一致。 */
export const name = 'ondra-relationship';
/**
 * 注册配置段。失败返回 false，退回实例配置。
 *
 * 用 `console.warn` 而不是 `ctx.logger()`：装载早期 logger 的 exporter 还没挂，
 * `log.warn` 会被静默丢掉，于是一个「配置段没登记」的错误看起来像没事。
 */
function registerSection(ctx, schema) {
    try {
        ctx.effect(() => schema.register(CONFIG_SECTION), 'ondra-relationship: 注册配置段');
        return true;
    }
    catch (error) {
        console.warn('[ondra-relationship] 注册配置段失败，退回插件实例配置：' + String(error));
        return false;
    }
}
/** 插件入口。 */
export function apply(ctx, config = {}) {
    const raw = isRecord(config) ? config : {};
    let built = false;
    const build = (scoped) => {
        if (built)
            return;
        built = true;
        let effective = raw;
        const schema = scoped.get('ondra-config-schema');
        if (schema !== undefined && registerSection(scoped, schema)) {
            try {
                const resolved = schema.resolve(CONFIG_SECTION_ID, { user: normalizeUserLayer(raw) });
                effective = valuesToConfigShape(resolved.values);
            }
            catch (error) {
                console.warn('[ondra-relationship] 配置合并失败，退回实例配置：' + String(error));
            }
        }
        const settings = completeConfig(effective);
        const store = scoped.get('ondra-store-sqlite');
        const log = scoped.logger ? scoped.logger('ondra.relationship') : console;
        const service = new RelationshipService({
            // 存储缺席时给它一个空壳：服务照常注册（`available=false`），
            // 面板读到的是一条可信的初值，而不是「未定义」。
            store: store === undefined
                ? {
                    ensureTable: () => ({ issues: [] }),
                    select: () => [],
                    upsert: () => undefined,
                }
                : store,
            log,
            settings,
        });
        if (store === undefined) {
            log.warn('没有存储端口（ondra-store-sqlite）：关系只在内存里记，重启归零');
        }
        service.ensure();
        scoped.effect(() => scoped.provide(RELATIONSHIP_SERVICE_KEY, service), 'ondra-relationship: 注册关系服务');
        // 一轮有效对话 = 一条 assistant/message。用 `session/event` 而不是 `turn/end`：
        // 后者在过滤失败、超时、被中断时也会发，那几轮她其实没说出话。
        scoped.effect(() => {
            const bus = scoped;
            if (typeof bus.on !== 'function')
                return undefined;
            const off = bus.on('session/event', (_session, event) => {
                try {
                    if (event?.type !== 'assistant/message')
                        return;
                    const row = service.touch();
                    if (settings.enable !== true)
                        return;
                    // 只在跨阶的那一次留一行：每轮都打会把这个日志文件变成心跳。
                    if (row.stage !== undefined && row.updatedAt === event?.time) {
                        log.info('关系：阶段 %s（信任 %s）', STAGE_ZH[row.stage], row.trust.toFixed(2));
                    }
                }
                catch (error) {
                    log.warn('记关系失败（不影响对话）：%s', String(error));
                }
            });
            return typeof off === 'function' ? off : undefined;
        }, 'ondra-relationship: 订阅对话');
        const snap = service.snapshot();
        log.info('关系就绪：阶段 %s · 信任 %s · 认识 %s 天%s', snap.stageLabel, snap.trust.toFixed(2), String(snap.knownDays), service.availableNow ? '' : '（仅内存）');
    };
    if (ctx.get('ondra-config-schema') !== undefined) {
        if (ctx.get('ondra-store-sqlite') !== undefined)
            build(ctx);
        else if (typeof ctx.inject === 'function')
            ctx.inject(['ondra-store-sqlite'], build);
        else
            build(ctx);
        return;
    }
    if (typeof ctx.inject === 'function') {
        ctx.inject(['ondra-config-schema', 'ondra-store-sqlite'], build);
        return;
    }
    build(ctx);
}
