/**
 * 存储服务：JSON 落盘，写临时文件再改名（原子写）。
 *
 * 直接覆盖原文件的风险不是「写失败」，而是**写了一半断电**：文件还在，
 * 内容却是半截 JSON，读的时候才发现最后一次对话没了。
 *
 * §6.1.5 的四条硬约束都守在这里（不放在插件层）：
 * ① 数据目录必须绝对路径；② 目录 0700、文件 0600；
 * ③ 坏 JSON 与超 8MB 的文件改名隔离 + warn，不许静默回落；
 * ④ 快照按时间戳裁剪到 keepSnapshots 份。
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
        if (typeof dir !== 'string' || dir.trim() === '')
            throw new Error('数据目录不能为空（§6.1.5：非空必须以 / 或盘符开头）');
        // POSIX 的 / 与 Windows 的 C:\ 都算；相对路径会让「当前工作目录一换，
        // 她的记忆就跟着搬家」，所以这里直接抛，不静默补前缀。
        if (!isAbsolute(dir) && !/^[A-Za-z]:[\\/]/.test(dir))
            throw new Error(`数据目录必须是绝对路径：${dir}`);
        this.dir = dir;
        this.enabled = enabled;
        this.keepSnapshots = Math.min(30, Math.max(1, Math.trunc(options.keepSnapshots ?? 7)));
        this.compactEvery = Math.min(1000, Math.max(0, Math.trunc(options.compactEvery ?? 0)));
        this.log = options.log ?? { warn() {} };
    }
    path(key) {
        if (!/^[a-z0-9][a-z0-9._-]*$/i.test(key))
            throw new Error(`非法键名：${key}`);
        return join(this.dir, `${key}.json`);
    }
    async ensureDir() {
        // mkdir 的 mode 只对新建目录生效；旧目录已经是 0755 时显式收紧一次。
        await mkdir(this.dir, { recursive: true, mode: DIR_MODE });
        await chmod(this.dir, DIR_MODE);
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
    /** 坏文件改名隔离，永不覆盖原件——原件是取证材料。 */
    async quarantine(key, reason) {
        const target = this.path(key);
        try {
            const escaped = `${this.dir}/${key}.corrupt-${Date.now()}-${reason}.json`;
            await rename(target, escaped);
            this.log.warn('存储文件已隔离（%s）：%s → 读回落默认值', reason, escaped);
        }
        catch (error) {
            this.log.warn('存储文件隔离失败（%s）：%s', reason, error?.message ?? String(error));
        }
    }
    async read(key, fallback) {
        if (!this.enabled)
            throw new Error('存储已关闭');
        const target = this.path(key);
        try {
            const info = await stat(target);
            if (info.size > MAX_JSON_BYTES) {
                await this.quarantine(key, 'oversize');
                return fallback;
            }
            const raw = await readFile(target, 'utf8');
            return JSON.parse(raw);
        }
        catch (error) {
            if (error?.code === 'ENOENT')
                return fallback;
            if (error instanceof SyntaxError) {
                await this.quarantine(key, 'bad-json');
                return fallback;
            }
            await this.quarantine(key, 'io-error');
            return fallback;
        }
    }
    /** 快照：把当前内容复制成带时间戳的文件，保留最近 N 份。 */
    async snapshot(key, keep = this.keepSnapshots) {
        const value = await this.read(key, null);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const name = `${key}.${stamp}`;
        await this.write(name, value);
        // 裁剪：只认 `key.<时间戳>.json`，不碰用户手写的 `key.json`。
        const prefix = `${key}.`;
        const names = (await readdir(this.dir)).filter(n => n.startsWith(prefix) && n.endsWith('.json')).sort().reverse();
        const limit = Math.min(30, Math.max(1, Math.trunc(keep)));
        for (const old of names.slice(limit))
            await unlink(join(this.dir, old)).catch(() => {});
        return name;
    }
    /** §6.1.5 的 remove/keys：ENOENT 是正常结果，不抛。 */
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
        catch (error) {
            if (error?.code === 'ENOENT')
                return [];
            return [];
        }
    }
    /** 本地时区的今天（toISOString 给的是 UTC，跨时区会差一天）。 */
    today(at = new Date()) {
        const d = at instanceof Date ? at : new Date(at);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    }
    get writeCount() { return this.writes; }
}
