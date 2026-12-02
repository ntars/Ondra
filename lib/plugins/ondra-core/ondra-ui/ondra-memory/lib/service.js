import { completeConfig } from './settings.js';
export class MemoryStore {
    points = new Map();
    config;
    constructor(config = completeConfig()) {
        this.config = config;
    }
    configure(next) {
        this.config = next;
    }
    /** 写入一条。重复文本不新建，只累加引用——这就是「去重」。 */
    remember(text, kind = 'fact', now = Date.now()) {
        const trimmed = text.trim();
        if (!trimmed)
            throw new Error('记忆正文不能为空');
        for (const p of this.points.values()) {
            if (p.text === trimmed) {
                p.lastUsedAt = now;
                p.hits += 1;
                return p;
            }
        }
        const point = {
            id: `m_${now.toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
            text: trimmed,
            kind,
            createdAt: now,
            lastUsedAt: now,
            hits: 0,
            links: [],
        };
        this.points.set(point.id, point);
        this.evictIfNeeded();
        return point;
    }
    /** 两件事连起来。双向存，读时取并集，避免「A 认识 B、B 不认识 A」。 */
    link(a, b) {
        const pa = this.points.get(a);
        const pb = this.points.get(b);
        if (!pa || !pb || a === b)
            return false;
        if (!pa.links.includes(b))
            pa.links.push(b);
        if (!pb.links.includes(a))
            pb.links.push(a);
        return true;
    }
    /** 召回：关键词 + 最近被用到 + 一跳邻居，三者取大。 */
    recall(query, now = Date.now()) {
        if (!this.config.enable)
            return [];
        const q = query.trim().toLowerCase();
        const hits = [];
        for (const p of this.points.values()) {
            if (this.expired(p, now))
                continue;
            let score = 0;
            let reason = 'recent';
            if (q && p.text.toLowerCase().includes(q)) {
                score = 3;
                reason = 'keyword';
            }
            else if (p.links.some(id => this.points.get(id)?.text.toLowerCase().includes(q))) {
                score = 2;
                reason = 'linked';
            }
            else if (this.config.decay) {
                score = Math.max(0, 1 - (now - p.lastUsedAt) / (30 * 864e5));
            }
            if (score <= 0)
                continue;
            hits.push({ point: p, score: score + p.hits * 0.05, reason });
        }
        return hits
            .sort((x, y) => y.score - x.score)
            .slice(0, this.config.recallLimit);
    }
    /** 被召回就记一次引用：衰减看的是这个时间，不是写入时间。 */
    touch(ids, now = Date.now()) {
        for (const id of ids) {
            const p = this.points.get(id);
            if (!p)
                continue;
            p.lastUsedAt = now;
            p.hits += 1;
        }
    }
    snapshot() {
        return [...this.points.values()].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    }
    expired(p, now) {
        if (this.config.retainDays === 0)
            return false;
        return now - p.createdAt > this.config.retainDays * 864e5;
    }
    /** 超容量时按 lastUsedAt 淘汰——不是按写入时间，越常用越该留下。 */
    evictIfNeeded() {
        const overflow = this.points.size - this.config.capacity;
        if (overflow <= 0)
            return;
        const oldest = [...this.points.values()].sort((a, b) => a.lastUsedAt - b.lastUsedAt);
        for (const p of oldest.slice(0, overflow))
            this.points.delete(p.id);
    }
}
