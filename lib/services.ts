/**
 * §6.9.6 服务名总表 —— **唯一真源**。
 *
 * ## 为什么需要这张表
 *
 * 服务名此前散在 80 个插件的 `types.js` 里，每个插件自己写一份。
 * 后果不是"重复"这么轻——是**同一个键有两个定义点，改一处不会同步**。
 *
 * 已经发生的例子：`ondra-memory-intake` 在自己的 `types.js` 里重新定义了
 * `ondra-memory-extract` 与 `ondra-memory-dedupe` 两个键（它只是**消费**这两个服务）。
 * 那两处定义与 `ondra-memory-extract` / `ondra-memory-dedupe` 各自的正本各写一遍，
 * 谁改了正本，intake 那边不会知道，而它照样能编译、照样能启动——
 * 只是 `ctx.get()` 永远拿到 `undefined`，功能静默失效。
 *
 * ## 什么进这张表
 *
 * **只放跨插件共享的键**：被两个以上插件引用的、以及手册 §6.9.6 点名的。
 * 插件私有键（只有自己 provide、自己 get）留在各自的 `types.ts`——搬进来只是
 * 把 80 个常量堆在一个文件里，没有解决任何问题。
 *
 * 判据是可执行的：`tool/check_services.py` 会数引用数，跨插件共享却不在总表里的键
 * 会被报出来。
 *
 * ## 手册与代码的偏差（报告项，不改代码迎合手册）
 *
 * 手册的总表列了 10 个服务，其中 `runtime` / `model` / `voice` / `channel` / `chat`
 * 五类**对应插件根本不存在**（`ls @ondra` 只有 83 个，无这五个）。`model` 的注释说
 * 「合并版为 `modelBase`，需改」，`chat` 同样——那是合并版的旧名，本仓库没有这两个插件。
 *
 * 所以下面分两组：`SHARED` 是实际存在且跨插件共享的，`PENDING` 是手册点名但代码里
 * 还没有的。PENDING 留着不是死代码，是让门禁能报出「手册要求而实现缺失」——
 * 悄悄删掉就等于把这五个缺口从视野里抹掉。
 */

/** 跨插件共享的服务键。值是运行态真实服务键，**必须**与 owner 插件的 `types.ts` 一致。 */
export const SHARED = Object.freeze({
    /** 记忆内核。40 个插件引用——改名会让半个系统的 `ctx.get` 拿到 undefined。 */
    MEMORY: 'ondra-memory-core',
    /** 存储端口（sqlite 实现）。31 个引用。 */
    STORE: 'ondra-store-sqlite',
    /** 情绪内核。17 个引用。 */
    EMOTION: 'ondra-emotion-core',
    /** 模型总入口（Magpie）。14 个引用。 */
    MAGPIE: 'magpie',
    /** 人设内核。10 个引用。 */
    PERSONA: 'ondra-persona-core',
    /** 判重服务。10 个引用——`intake` 里那份重复定义就在这批里。 */
    DEDUPE: 'ondra-memory-dedupe',
    /** 记忆抽取。5 个引用——`intake` 里另一份重复定义。 */
    EXTRACT: 'ondra-memory-extract',
    /** 过滤链。5 个引用。 */
    FILTER_CHAIN: 'ondra-filter-chain',
    /** 世界书。5 个引用。 */
    WORLDBOOK: 'ondra-worldbook',
    /** 窗口守卫。4 个引用。 */
    WINDOW: 'ondra-window',
    /** 关系。3 个引用。 */
    RELATIONSHIP: 'ondra-relationship',
    /** 危机四级判定。`crisis` 帧的直接来源。 */
    CRISIS: 'ondra-crisis',
    /**
     * 本地模型分支（llama.cpp）。由 `magpie` 通过 `ctx.get()` 软取。
     *
     * 注意前缀**不统一**：`magpie-llamacpp` / `magpie-ofm` 是裸短名（与 `magpie` 同一族），
     * 而 `ondra-bot-core` / `ondra-computer-use` / `ondra-desktop-mcp` 带 `ondra-` 前缀。
     * 这里一律以**运行时真实注册值**为准：手册 §17.4 的键名表写的是短名，照抄会让
     * `ctx.get('bot-core')` 永远拿到 undefined，而且不报错。适配器侧同时接受两种写法
     * （只读查，不复制定义）。
     */
    MAGPIE_LLAMACPP: 'magpie-llamacpp',
    /** 免费模型分支（OpenRouter 风格的免费池）。同上，软取。 */
    MAGPIE_OFM: 'magpie-ofm',
    /** 机器人域共同底：五平台适配器的归一/幂等/限流/重连都在这。 */
    BOT_CORE: 'ondra-bot-core',
    /** 桌面操作域：截图 + 点击/键入/滚动，给模型当手。 */
    COMPUTER_USE: 'ondra-computer-use',
    /** 桌面控制的 MCP 服务端（stdio-only，不出 TCP）。 */
    DESKTOP_MCP: 'ondra-desktop-mcp',
});

/**
 * 手册 §6.9.6 点名、但代码里还没有实现的服务。
 *
 * 保留这些名字的作用是**让缺口可见**：门禁会逐条报「手册要求 `X`，但没有任何插件
 * provide 它」。删掉它们，这五个缺口就从视野里消失了。
 */
export const PENDING = Object.freeze({
    RUNTIME: 'ondra-runtime',
    MODEL: 'ondra-model',
    VOICE: 'ondra-voice',
    CHANNEL: 'ondra-channel',
    CHAT: 'ondra-chat',
});

/** 全部共享键的联合类型，供消费方 `ctx.get` 时做类型收窄。 */
export type SharedServiceKey = (typeof SHARED)[keyof typeof SHARED];

/**
 * 键 → owner 插件目录名。用于门禁核对「这个键是不是由它该在的地方提供的」。
 *
 * 服务键里去掉前缀就是目录名，唯一例外是 `store`：目录有
 * `ondra-store-json` / `ondra-store-memory` / `ondra-store-sqlite` 三个实现，
 * 键指向 sqlite 那个（默认实现）。
 */
export const SERVICE_OWNER: Readonly<Record<SharedServiceKey, string>> = Object.freeze({
    [SHARED.MEMORY]: 'cordis-plugin-ondra-memory-core',
    [SHARED.STORE]: 'cordis-plugin-ondra-store-sqlite',
    [SHARED.EMOTION]: 'cordis-plugin-ondra-emotion-core',
    [SHARED.MAGPIE]: 'cordis-plugin-ondra-magpie',
    [SHARED.PERSONA]: 'cordis-plugin-ondra-persona-core',
    [SHARED.DEDUPE]: 'cordis-plugin-ondra-memory-dedupe',
    [SHARED.EXTRACT]: 'cordis-plugin-ondra-memory-extract',
    [SHARED.FILTER_CHAIN]: 'cordis-plugin-ondra-filter-chain',
    [SHARED.WORLDBOOK]: 'cordis-plugin-ondra-worldbook',
    [SHARED.WINDOW]: 'cordis-plugin-ondra-window',
    [SHARED.RELATIONSHIP]: 'cordis-plugin-ondra-relationship',
    [SHARED.CRISIS]: 'cordis-plugin-ondra-crisis',
    [SHARED.MAGPIE_LLAMACPP]: 'cordis-plugin-ondra-magpie-llamacpp',
    [SHARED.MAGPIE_OFM]: 'cordis-plugin-ondra-magpie-ofm',
    [SHARED.BOT_CORE]: 'cordis-plugin-ondra-bot-core',
    [SHARED.COMPUTER_USE]: 'cordis-plugin-ondra-computer-use',
    [SHARED.DESKTOP_MCP]: 'cordis-plugin-ondra-desktop-mcp',
});
