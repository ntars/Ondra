/**
 * 模型基座服务：与 DSH 的 provider / model 字段同形。
 *
 * 校验只在这里做一次：界面上填错时立刻报，内核侧拿到的一定是合法的。
 */
export interface ProviderModel {
    id: string;
    name?: string;
    contextWindow?: string;
    maxTokens?: string;
    input?: string[];
    reasoningEfforts?: {
        label: string;
        apiValue: string;
    }[];
}
export interface Provider {
    id: string;
    name: string;
    baseURL: string;
    apiKeyEnv?: string;
    models: ProviderModel[];
}
export declare class ModelService {
    private providers;
    setProviders(list: Provider[]): void;
    providers_(): Provider[];
    /** 添加提供商：地址必填、id 唯一且合法、至少一个模型。 */
    add(p: Provider): string | null;
    /** 模型校验：非空、不重复、容量写法合法。 */
    checkModel(p: Provider, m: ProviderModel): string | null;
    remove(id: string): boolean;
    /** 解析出真正要用的模型与它所属的提供商。 */
    resolve(defaultModel?: string): {
        provider: Provider;
        model: ProviderModel;
    } | undefined;
}
