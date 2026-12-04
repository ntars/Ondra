/**
 * 存储服务：JSON 落盘，写临时文件再改名（原子写）。
 *
 * §6.1.5：绝对路径 / 0700+0600 / 坏 JSON 改名隔离 / 快照裁剪 / remove+keys / 本地时区 today。
 */
import { chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
export class StoreService {
    dir;
    enabled;
    writes = 0;
    keepSnapshots;
    compactEvery;
    log;
    constructor(dir, enabled, options = {}) {
        this.dir = dir;
        this.enabled = enabled;
        if (typeof dir !== 'string' || dir.trim() === '')
            throw new Error('数据目录不能为空（§6.1.5）');
        if (!isAbsolute(dir) && !/^[A-Za-z]:[\\/]/.test(dir))
            throw new Error(`数据目录必须是绝对路径：${dir}`);
        this.keepSnapshots = Math.min(30, Math.max(1, Math.trunc(options.keepSnapshots ?? 7)));
        this.compactEvery = Math.min(1000, Math.max(0, Math.trunc(options.compactEvery ?? 0)));
        this.log = options.log ?? { warn: () => { } };
    }
    path(key) {
        if (!/^[a-z0-9][a-z0-9._-]*$/i.test(key))
            throw new Error(`非法键名：${key}`);
        return join(this.dir, `${key}.json`);
    }
    async ensureDir() {
        await mkdir(this.dir, { recursive: true, mode: DIR_MODE });
        await chmod(this.dir, DIR_MODE);
    }
    /** 坏文件改名隔离，永不覆盖原件——原件是取证材料。 */
    async quarantine(key, reason) {
        try {
            const escaped = `${this.dir}/${key}.corrupt-${Date.now()}-${reason}.json`;
            await rename(this.path(key), escaped);
            this.log.warn('存储文件已隔离（%s）：%s → 读回落默认值', reason, escaped);
        }
        catch (error) {
            this.log.warn('存储文件隔离失败（%s）：%s', reason, error?.message ?? String(error));
        }
    }
    /** 原子写：先写 .tmp，再改名；同目录改名是原子操作。 */
    async write(key, value) {
        if (!this.enabled)
            throw new Error('存储已关闭');
        await this.ensureDir();
        const target = this.path(key);
        const tmp = `${target}.tmp`;
        await writeFile(tmp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: FILE_MODE });
        await rename(tmp, target);
        this.writes += 1;
    }
    async read(key, fallback) {
        if (!this.enabled)
            throw new Error('存储已关闭');
        try {
            const info = await stat(this.path(key));
            if (info.size > MAX_JSON_BYTES) {
                await this.quarantine(key, 'oversize');
                return fallback;
            }
            return JSON.parse(await readFile(this.path(key), 'utf8'));
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return fallback;
            if (error instanceof SyntaxError)
                await this.quarantine(key, 'bad-json');
            else
                await this.quarantine(key, 'io-error');
            return fallback;
        }
    }
    /** 快照：带时间戳，保留最近 N 份。 */
    async snapshot(key, keep = this.keepSnapshots) {
        const value = await this.read(key, null);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const name = `${key}.${stamp}`;
        await this.write(name, value);
        const prefix = `${key}.`;
        const names = (await readdir(this.dir)).filter(n => n.startsWith(prefix) && n.endsWith('.json')).sort().reverse();
        const limit = Math.min(30, Math.max(1, Math.trunc(keep)));
        for (const old of names.slice(limit))
            await unlink(join(this.dir, old)).catch(() => { });
        return name;
    }
    async remove(key) {
        try {
            await unlink(this.path(key));
            return { ok: true };
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return { ok: true, absent: true };
            return { ok: false, error: error?.message ?? String(error) };
        }
    }
    async keys() {
        try {
            return (await readdir(this.dir)).filter(n => n.endsWith('.json') && !n.includes('.corrupt-'));
        }
        catch {
            return [];
        }
    }
    /** 本地时区的今天；toISOString() 是 UTC，跨时区会差一天。 */
    today(at = new Date()) {
        const d = at instanceof Date ? at : new Date(at);
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
    get writeCount() { return this.writes; }
}
