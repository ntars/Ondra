/** 配置真源：五个字段。 */
export interface ConfigShape {
    readonly binary: string;
    readonly modelsDir: string;
    readonly port: number;
    readonly contextSize: number;
    readonly gpuLayers: number;
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "binary";
    readonly note: "llama-server 可执行文件；空表示按 PATH 与常见目录查找。";
}, {
    readonly key: "modelsDir";
    readonly note: "GGUF 存放目录，默认 ~/.ondra/models。";
}, {
    readonly key: "port";
    readonly note: "llama-server 监听端口，默认 8080（与本地部署预设一致）。";
}, {
    readonly key: "contextSize";
    readonly note: "上下文长度，-c 参数；太大吃内存，默认 8192。";
}, {
    readonly key: "gpuLayers";
    readonly note: "卸载到 GPU 的层数；0 表示纯 CPU，999 表示尽量全放。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
