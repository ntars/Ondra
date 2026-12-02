/**
 * `ondra-aliases`：**键名对齐垫片**。
 *
 * ## 为什么要有它
 *
 * 这套内核同时存在两套键名（手册 §2.1.1）：
 *
 * - **合并版**给的是粗键：`store` / `emotion` / `modelBase` / `voice` / `relationship`
 *   —— 一个域一个包，域内的东西都在同一个服务对象上。
 * - **运行态**给的是细键：`ondra-store-sqlite` / `ondra-emotion-core` / `ondra-llm-gateway` …
 *   —— 一个实现一个包，域被拆成很多个服务。
 *
 * 26 个包在 `ctx.get('ondra-store-sqlite')`（实测数，手册写 23）、7 个在
 * `ctx.get('ondra-emotion-core')`、5 个在 `ctx.get('ondra-llm-gateway')`。
 * 装合并版时这些键会集体消失，**而这些读者一行都不用改**——只要有人把新键摆成旧键的样子。
 * 这个插件就是那个人。
 *
 * ## 三条实现纪律
 *
 * 1. **懒绑定，不在构造时取值。** `ctx.get()` 在插件加载的瞬间多半拿不到东西
 *    （T-P2-02 的荒诞梦就这么「永远没有模型网关」过）。所以用 `ctx.inject([新键], cb)`：
 *    等新键真的出现再 provide 旧键。
 * 2. **不抢已存在的键。** 细分包还在跑的时候旧键已经有主，此时 `provide` 会撞车。
 *    旧键已有值就跳过并留一行 warn —— 垫片是过渡件，不该把「两个实现同时在」变成崩溃。
 * 3. **缺新键就什么都不做。** 垫片没有新键可别名时静默退出，旧读者自己走它的降级路径
 *    （`available === false`），这比抛错好：装错顺序不该让整个内核起不来。
 *
 * ## 用法
 *
 * 合并版试点时把它排在**所有合并版插件之后、任何旧读者之前**（P3-03 的顺序）。
 * 它不改任何插件代码，也不碰配置：只做 `ctx.provide(旧键, 新键的值)`。
 */
/** 一个别名：新键 → 旧键列表，以及从新服务上取哪一面。 */
export interface AliasSpec {
    /** 合并版提供的键。 */
    readonly from: string;
    /** 运行态读者要的键。 */
    readonly to: readonly string[];
    /** 取新服务的哪个成员当旧键的值；缺省 = 新服务本身。 */
    readonly facet?: string;
    /**
     * **能力闸门**：旧读者真正会调的方法名。新服务少一个就不许别名。
     *
     * 这一条是 2026-12-02 试点时加的，因为它真的会出事：合并版 `store` 的 API 是
     * `write/read/snapshot/writes/path`（文件式 KV），而 25 个读者要的是
     * `ensureTable/select/upsert/...`（SQL 端口）。**直接别名不报错，直到读者调 `ensureTable`
     * 才 TypeError** —— 那时内核已经在跑，错误出现在某个插件的业务路径里，最难查。
     * 宁可当场拒绝：读者拿不到服务会走它自己的 `available === false` 降级，
     * 而不会拿到一个「长得像服务、其实什么都没有」的对象。
     */
    readonly requires?: readonly string[];
}
/**
 * 对照表。**顺序即优先级**：同一批里先到的先提供。
 *
 * 只列实测存在读者的键。手册 §2.1.1 还写了 `voice`（`asr`/`tts`/`tts-gate`/`oral`）
 * 与 `relationship`（`first-meet`/`proactive-*`/`rhythm`），但运行态里这些键名
 * **一个都不存在**（是设计稿里的名字，`grep` 全空），所以它们留空表位、不凭空造键：
 * 造一个没人读的键只会让「垫片装好了」变成一句自我安慰。
 */
export declare const ALIAS_TABLE: readonly AliasSpec[];
/** 插件名。 */
export declare const name = "ondra-aliases";
/** 最小配置面：能关掉（排查「到底是谁提供了这个键」时第一件事就是关垫片）。 */
export interface AliasConfig {
    /** 是否启用垫片。 */
    enable?: boolean;
    /** 是否打印每次别名（默认只打印跳过与异常）。 */
    verbose?: boolean;
}
/** 只用到 cordis 的三个面。 */
interface AliasContext {
    inject(deps: string[], callback: (ctx: AliasContext) => void): void;
    get(key: string): unknown;
    provide(key: string, value: unknown): void;
    effect(callback: () => void, label: string): void;
}
/**
 * 插件入口。
 * @param ctx 上下文。
 * @param config 配置。
 */
export declare function apply(ctx: AliasContext, config?: AliasConfig): void;
export {};
