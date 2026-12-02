/**
 * ondra-store：存储插件（合并版）。
 *
 * 旧版 store-json / store-sqlite / snapshot / data-migrate / path-layout 五个包。
 * 新版一个：**一份状态只能有一个写入者**，否则断电之后没人说得清哪份是真的。
 */
import { Service } from '@deepseek-ai/cordis';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { completeConfig } from './settings.js';
import { StoreService } from './service.js';
/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'store';

export const name = 'ondra-store';
class StorePluginService extends Service {
    core;
    constructor(ctx, config) {
        super(ctx, SERVICE_KEY);
        const dir = config.dir || join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'ondra');
        this.core = new StoreService(dir, config.enable, { keepSnapshots: config.keepSnapshots, compactEvery: config.compactEvery });
    }
    write(key, value) { return this.core.write(key, value); }
    read(key, fallback) { return this.core.read(key, fallback); }
    snapshot(key, keep) { return this.core.snapshot(key, keep); }
    remove(key) { return this.core.remove(key); }
    keys() { return this.core.keys(); }
    today() { return this.core.today(); }
    writes() { return this.core.writeCount; }
}
export function apply(ctx, input = {}) {
    new StorePluginService(ctx, completeConfig(input));
}
