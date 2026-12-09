/**
 * ondra-browser：内嵌浏览器与白名单。
 *
 * 只做两件事：**谁能打开、打开什么**。真正的渲染在平台层（WKWebView），
 * 白名单判定放在这里，后续「读网页」的工具也要走同一个判定。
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
        this.sites.push({ host });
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
        const host = normalize(input.host);
        if (!host)
            return { error: '地址不合法' };
        const existing = this.sites.find(s => s.id === input.id);
        if (existing) {
            existing.host = host;
            existing.locked = true;
            existing.exactHost = true;
            existing.label = input.label;
            existing.origin = input.origin;
            return {};
        }
        this.sites.push({ id: input.id, host, locked: true, exactHost: true, label: input.label, origin: input.origin });
        return {};
    }
    open(id) {
        const s = this.sites.find(x => x.id === id);
        return s ? (s.origin ?? `https://${s.host}`) : null;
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
