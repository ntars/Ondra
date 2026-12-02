/** 配置真源：合作方的地址、密钥变量名与展示名。 */
export interface ConfigShape {
    readonly label: string;
    readonly baseUrl: string;
    readonly apiKeyEnv: string;
    readonly models: string[];
}
export declare const FIELD_SPECS: readonly [{
    readonly key: "label";
    readonly note: "界面上显示的名字，例如合作方品牌名。";
}, {
    readonly key: "baseUrl";
    readonly note: "合作方给的兼容 OpenAI 协议的地址（含 /v1）。";
}, {
    readonly key: "apiKeyEnv";
    readonly note: "密钥回退用的环境变量名；密钥本体存钥匙串。";
}, {
    readonly key: "models";
    readonly note: "模型 id 列表，由合作方提供。";
}];
export declare const DEFAULT_CONFIG: ConfigShape;
export declare function completeConfig(input?: Partial<ConfigShape>): ConfigShape;
