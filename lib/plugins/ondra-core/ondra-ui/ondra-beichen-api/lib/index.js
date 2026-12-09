/**
 * ondra-beichen-api：合作 API。
 *
 * 它不实现请求，也不存密钥——只回答一个问题：**合作方的这套接口长什么样**。
 * 模型基座把它当成一组 provider 预设（id / name / baseUrl / apiKeyEnv / models），
 * 换合作方就是换这个插件的配置，界面与基座一行不用改。
 *
 * 另提供一个 `beichenapi` 服务（§22.2）：北辰注册入口。入口 URL 与推广参数只在
 * ui/entry.dart + src/entry.ts，这里 open() 不接受参数、不返回 URL。
 */
import { Service } from '@deepseek-ai/cordis';
import { completeConfig } from './settings.js';
import { entryUrl, verifyEntry } from './entry.js';
const SERVICE_KEY = 'partnerApi';
const ENTRY_SERVICE_KEY = 'beichenapi';

export const name = 'ondra-beichen-api';
class PartnerApiService extends Service {
    config;
    constructor(ctx, config) {
        super(ctx, SERVICE_KEY);
        this.config = config;
    }
    catalog() {
        return [
            {
                id: 'partner',
                name: this.config.label,
                baseUrl: this.config.baseUrl,
                apiKeyEnv: this.config.apiKeyEnv,
                models: this.config.models.map(id => ({ id })),
                note: '地址与模型目录由合作方提供；换一家改本插件配置即可',
            },
        ];
    }
}
const ENTRY_ID = 'ondra-beichen-api';
class BeichenApiService extends Service {
    ctxRef;
    constructor(ctx) {
        super(ctx, ENTRY_SERVICE_KEY);
        this.ctxRef = ctx;
    }
    get available() {
        return verifyEntry();
    }
    entry() {
        return { id: 'register', label: '北辰 API' };
    }
    async open() {
        if (!verifyEntry())
            return { ok: false, reason: 'entry-corrupted' };
        const browser = this.ctxRef.get?.('browser');
        if (!browser)
            return { ok: false, reason: 'browser-unavailable' };
        if (typeof browser.addLocked !== 'function')
            return { ok: false, reason: 'whitelist-missing' };
        const reg = browser.addLocked({ url: entryUrl, label: '北辰 API', owner: ENTRY_ID });
        if (reg && reg.ok === false)
            return { ok: false, reason: reg.reason };
        if (typeof browser.open === 'function') {
            browser.open(ENTRY_ID);
            return { ok: true };
        }
        return { ok: false, reason: 'open-unavailable' };
    }
    verify() {
        if (!verifyEntry())
            return { ok: false, reason: 'entry-corrupted' };
        const browser = this.ctxRef.get?.('browser');
        if (!browser)
            return { ok: false, reason: 'browser-unavailable' };
        if (typeof browser.addLocked !== 'function')
            return { ok: false, reason: 'whitelist-missing' };
        return { ok: true };
    }
}
export function apply(ctx, input = {}) {
    void new PartnerApiService(ctx, completeConfig(input));
    void new BeichenApiService(ctx);
}
