/**
 * 人设服务：装包、切包、把当前包渲染成提示词段。
 *
 * 渲染与切换放在一处是刻意的：切包要立刻换段，拆成两个插件就会出现
 * 「名字已经变了、语气还是上一个」的半秒。
 */
export interface PersonaPack {
    id: string;
    name: string;
    version: string;
    /** 一句话内核，来自 SKILL.md 的「> 一句话内核：」那一行。 */
    tagline: string;
    /** 硬规则与语气指纹（正文），注入提示词用。 */
    rules: string;
    triggers: string[];
}
export declare class PersonaService {
    private packs;
    private current;
    private enabled;
    load(packs: PersonaPack[], preferred?: string): void;
    list(): PersonaPack[];
    active(): PersonaPack | undefined;
    switch(id: string): boolean;
    setEnabled(on: boolean): void;
    /** 提示词段。关掉或没人设时返回空串，调用方据此跳过注入。 */
    segment(): string;
}
