/**
 * ondra-browser：内嵌浏览器与白名单（编译产物；源在 src/index.ts）。
 */
import { Service } from '@deepseek-ai/cordis';
const SERVICE_KEY = 'browser';

export const name = 'ondra-browser';
class BrowserService extends Service {
    sites = [];
    constructor(ctx) {
        super(ctx, SERVICE_KEY);
    }
    /** 用户可见白名单：锁定项（如注册入口）不展示。 */
    list() {
        return this.sites.filter(s => !s.locked).map(s => ({ ...s }));
    }
    add(url) {
        const host = normalize(url);
        if (!host)
            return '地址不合法';
        if (this.sites.some(s => s.host === host))
            return '已在白名单里';
        this.sites.push({ host, origin: 'user' });
        return null;
    }
    remove(host) {
        // 锁定项移除不动（§22.5：配置改不了）。
        this.sites = this.sites.filter(s => !(s.host === host && !s.locked));
    }
    /** 只有白名单里的 host 才允许加载；普通项子域按后缀匹配，锁定项精确匹配。 */
    allows(url) {
        const host = normalize(url);
        if (!host)
            return false;
        return this.sites.some(s => s.locked && s.exactHost
            ? host === s.host
            : (host === s.host || host.endsWith(`.${s.host}`)));
    }
    addLocked(input) {
        if (!input || typeof input.owner !== 'string' || input.owner === '')
            return { ok: false, reason: 'owner-required' };
        const host = normalize(input.url);
        if (!host)
            return { ok: false, reason: '地址不合法' };
        const id = input.owner;
        const rec = { id, host, url: input.url, locked: true, exactHost: true, label: input.label, origin: 'system' };
        const existing = this.sites.find(s => s.id === id);
        if (existing)
            Object.assign(existing, rec);
        else
            this.sites.push(rec);
        return { ok: true };
    }
    open(id) {
        const s = this.sites.find(x => x.id === id);
        return s ? (s.url ?? `https://${s.host}`) : null;
    }
}
function normalize(url) {
    try {
        const u = new URL(url.includes('://') ? url : `https://${url}`);
        return u.host;
    }
    catch {
        return null;
    }
}
export function apply(ctx) {
    void new BrowserService(ctx);
}
