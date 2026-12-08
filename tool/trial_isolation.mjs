#!/usr/bin/env node
/**
 * 试验隔离工具（手册实测表第 13 项）。
 *
 * 手册实测：先用带角色摘选的版本聊，角色写下「妹妹给我打拍子」；关掉摘选
 * 开关用原版再聊，已有摘要仍帮它接话。反过来用户已知结尾，第二次续写天然更快。
 *
 * 所以「同一批人先后试两版」根本测不出版本差异。三条硬规矩：
 *
 * 1. 两版必须从**试验前存档的独立副本**开始，不共用运行态数据；
 * 2. 短场景保留等难陌生题，不能拿上一版已经看过的题当新题；
 * 3. 长期按参与者分组，允许中途退出——退出的人不再计入样本。
 *
 * 轮换顺序（AB / BA）只改变**执行先后**，绝不改变每版的起点。
 *
 * 用法（作为模块导入）：
 *   import { createTrialCopies, fingerprint, TrialRegistry } from './tool/trial_isolation.mjs';
 */
import { cpSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';

/** 从试验前存档复制出互不相干的独立副本。 */
export function createTrialCopies({ baselineDir, outDir, variants = ['A', 'B'] }) {
    if (!existsSync(baselineDir))
        throw new Error(`试验前存档不存在：${baselineDir}`);
    mkdirSync(outDir, { recursive: true });
    const copies = Object.create(null);
    for (const variant of variants) {
        const dir = join(outDir, variant);
        // force + recursive：副本必须整份重来；不能把上一轮跑过的数据带进来。
        cpSync(baselineDir, dir, { recursive: true, force: true });
        copies[variant] = dir;
    }
    return copies;
}

/** 目录内容指纹：路径与正文一起算，改动与新增都能看出来。 */
export function fingerprint(dir) {
    const files = [];
    const walk = (current) => {
        for (const name of readdirSync(current).sort()) {
            const path = join(current, name);
            if (statSync(path).isDirectory()) {
                walk(path);
                continue;
            }
            const rel = relative(dir, path).split(sep).join('/');
            const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
            files.push(`${rel}:${hash}`);
        }
    };
    walk(dir);
    return createHash('sha256').update(files.join('\n')).digest('hex');
}

/** 在副本里留一份「这一版跑过」的痕迹，供隔离校验用。 */
export function markRun(dir, text) {
    writeFileSync(join(dir, 'trial-run.txt'), `${text}\n`, 'utf8');
}

/** 参与者分组、短场景与中途退出登记。 */
export class TrialRegistry {
    constructor() {
        this.participants = new Map();
        this.scenarios = new Map();
    }

    /** 分组：`AB` 先 A 后 B，`BA` 反过来。order 只影响执行顺序。 */
    assign(id, order = 'AB') {
        if (order !== 'AB' && order !== 'BA')
            throw new Error(`未知分组顺序：${order}`);
        const entry = this.participants.get(id) ?? { id, order, withdrawn: false, seen: [] };
        entry.order = order;
        this.participants.set(id, entry);
        return { ...entry, seen: [...entry.seen] };
    }

    /** 这一版实际跑过了哪份副本。 */
    recordSeen(id, variant) {
        const entry = this.participants.get(id);
        if (entry === undefined || entry.withdrawn)
            return false;
        if (!entry.seen.includes(variant))
            entry.seen.push(variant);
        return true;
    }

    /** 中途退出：之后不再采样，也不再计入样本。 */
    withdraw(id) {
        const entry = this.participants.get(id);
        if (entry === undefined)
            return false;
        entry.withdrawn = true;
        return true;
    }

    /** 仍在样本里的人。 */
    active() {
        return [...this.participants.values()].filter((entry) => !entry.withdrawn).map((entry) => ({ ...entry, seen: [...entry.seen] }));
    }

    /**
     * 短场景：同一道题只在**首次出现**时可作陌生题。
     * 上一版已经见过的题换到下一版，哪怕换措辞也不算新题。
     */
    registerScenario(id, prompt) {
        const key = String(prompt).trim();
        const first = !this.scenarios.has(key);
        if (first)
            this.scenarios.set(key, { id, first, usedBy: [id] });
        else {
            const record = this.scenarios.get(key);
            if (!record.usedBy.includes(id))
                record.usedBy.push(id);
        }
        const record = this.scenarios.get(key);
        // `record.first` 是「这道题第一次被登记」，不是「本次是否首次」；
        // 调用方要的是后者，否则第二个人再问同一题会被当成新题。
        return { ...record, first, registeredBy: id };
    }

    /** 真正可作为陌生题的短场景。 */
    novelScenarios() {
        return [...this.scenarios.entries()].filter(([, record]) => record.first).map(([prompt, record]) => ({ prompt, ...record }));
    }
}
