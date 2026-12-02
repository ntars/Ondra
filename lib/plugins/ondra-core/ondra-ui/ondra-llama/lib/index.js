/**
 * ondra-llama：本地部署。
 *
 * 只做三件事：**模型文件在哪、服务有没有在跑、怎么停**。
 * 下载与进程拉起由 Dart 侧的平台层执行（`ui/llama_client.dart`），
 * 这里保留同一套状态与约束，供运行时接通后接管。
 */
import { Service } from '@deepseek-ai/cordis';
import { completeConfig } from './settings.js';
/**
 * 服务键（手册判据 14）：**单点定义在这里**，`super()` 只引用常量。
 *
 * 之前是直接在构造里写字面量服务键——同一个键散落在
 * 插件声明、`inject` 列表、下游 `get()` 三处，改一次要改三处，漏一处就是静默降级。
 */
const SERVICE_KEY = 'llama';

export const name = 'ondra-llama';
class LlamaService extends Service {
    config;
    state;
    constructor(ctx, config) {
        super(ctx, SERVICE_KEY);
        this.config = config;
        this.state = { running: false, port: config.port };
    }
    /** llama-server 的启动参数。集中在这里，避免界面自己拼命令行。 */
    args(model) {
        return [
            '-m', model.path,
            '--host', '127.0.0.1',
            '--port', String(this.config.port),
            '-c', String(this.config.contextSize),
            '-ngl', String(this.config.gpuLayers),
        ];
    }
    /** OpenAI 兼容地址：交给模型基座的「本地部署」预设。 */
    endpoint() {
        return `http://127.0.0.1:${this.config.port}/v1`;
    }
    status(code, elapsedMs) {
        if (elapsedMs > 3000)
            return { running: false, detail: '超时' };
        if (code >= 200 && code < 300)
            return { running: true, detail: 'ok' };
        return { running: false, detail: `HTTP ${code}` };
    }
    snapshot() {
        return { ...this.state };
    }
}
export function apply(ctx, input = {}) {
    void new LlamaService(ctx, completeConfig(input));
}
