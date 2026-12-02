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
export const ALIAS_TABLE: readonly AliasSpec[] = Object.freeze([
  Object.freeze({
    from: 'store',
    to: Object.freeze(['ondra-store-sqlite']),
    // 实测调用频次：select 32 / ensureTable 22 / count 21 / get 20 / upsert 18
    // / update 13 / delete 13 / insert 12 / exec 8 / transaction 6。
    requires: Object.freeze(['ensureTable', 'get', 'select', 'upsert', 'insert', 'update', 'delete', 'count', 'exec', 'transaction']),
  }),
  Object.freeze({
    from: 'emotion',
    to: Object.freeze(['ondra-emotion-core']),
    // 读者要的是六维/激素那一套（settle、setAxis、temperament、feel…），
    // 合并版只有 state/set/express/presence/breath/configure —— 两代实现，不是两种打包。
    requires: Object.freeze(['state', 'stats', 'setAxis', 'temperament', 'feel', 'save', 'load']),
  }),
  Object.freeze({
    from: 'modelBase',
    to: Object.freeze(['ondra-llm-gateway']),
    // `complete` 是核心：荒诞梦（surreal）与闸式都靠它发请求。合并版 model 只有
    // providers/resolve/timeout，缺 complete → 别名等于让做梦功能静默失效。
    requires: Object.freeze(['resolve', 'complete', 'probe', 'stats']),
  }),
]);

/** 插件名。 */
export const name = 'ondra-aliases';

/** 最小配置面：能关掉（排查「到底是谁提供了这个键」时第一件事就是关垫片）。 */
export interface AliasConfig {
  /** 是否启用垫片。 */
  enable?: boolean;
  /** 是否打印每次别名（默认只打印跳过与异常）。 */
  verbose?: boolean;
}

/** 日志面（与其它插件同一个形状，缺席时退回 console）。 */
interface Logger {
  info(template: string, ...values: unknown[]): void;
  warn(template: string, ...values: unknown[]): void;
}

/** 只用到 cordis 的三个面。 */
interface AliasContext {
  inject(deps: string[], callback: (ctx: AliasContext) => void): void;
  get(key: string): unknown;
  provide(key: string, value: unknown): void;
  effect(callback: () => void, label: string): void;
}

/**
 * 极简 `%s` 替换。
 *
 * 为什么不用 `console.warn(fmt, ...args)` 的格式化：多传一个前缀参数（`'[ondra-aliases]'`）
 * 之后，第一个参数才是格式串，于是 `%s` 原样打了出来——2026-12-02 演练时日志里
 * 真的是一行 `垫片：键 %s 的能力不够，拒绝别名 %s（缺 %s） …`，等于没有日志。
 */
function fmt(template: string, ...values: unknown[]): string {
  let index = 0;
  return template.replace(/%s/g, () => {
    const value = values[index];
    index += 1;
    return typeof value === 'string' ? value : String(value);
  });
}

/** 取成员；拿不到返回 undefined（不抛）。 */
function facetOf(service: unknown, facet: string | undefined): unknown {
  if (facet === undefined) return service;
  if (service === null || typeof service !== 'object') return undefined;
  return (service as Record<string, unknown>)[facet];
}

/**
 * 装一组别名。
 * @param ctx 上下文。
 * @param spec 对照关系。
 * @param log 日志。
 * @param verbose 是否逐条打印。
 */
function installOne(ctx: AliasContext, spec: AliasSpec, log: Logger, verbose: boolean): void {
  ctx.inject([spec.from], (inner) => {
    const service = inner.get(spec.from);
    if (service === undefined || service === null) {
      log.warn('垫片：键 %s 出现了但取不到值，跳过 %s', spec.from, spec.to.join(' / '));
      return;
    }
    const value = facetOf(service, spec.facet);
    if (value === undefined || value === null) {
      // facet 取不到不是错误：合并版可能只实现了域内一部分能力。
      log.warn('垫片：键 %s 上没有 %s，跳过 %s', spec.from, String(spec.facet), spec.to.join(' / '));
      return;
    }
    const missing = (spec.requires ?? []).filter((method) => {
      if (value === null || typeof value !== 'object') return true;
      return typeof (value as Record<string, unknown>)[method] !== 'function';
    });
    if (missing.length > 0) {
      // 拒绝别名，但**不抛**：旧读者自己会发现服务缺席并走降级路径（`available === false`）。
      // 这是本卡「断链只降级不崩」的机械保证。
      log.warn(
        '垫片：键 %s 的能力不够，拒绝别名 %s（缺 %s）—— 旧读者将走降级路径',
        spec.from,
        spec.to.join(' / '),
        missing.join(', '),
      );
      return;
    }
    for (const key of spec.to) {
      const existing = inner.get(key);
      if (existing !== undefined && existing !== null) {
        // 旧键已有主（细分包还在跑）：不抢，让「两个实现同时在」表现为一行 warn 而不是崩溃。
        log.warn('垫片：旧键 %s 已被占用，跳过（新键 %s 不覆盖它）', key, spec.from);
        continue;
      }
      inner.effect(() => inner.provide(key, value), `ondra-aliases: ${key} ← ${spec.from}`);
      if (verbose) log.info('垫片：%s ← %s', key, spec.from);
    }
  });
}

/**
 * 插件入口。
 * @param ctx 上下文。
 * @param config 配置。
 */
export function apply(ctx: AliasContext, config?: AliasConfig): void {
  if (config !== undefined && config.enable === false) return;
  const log: Logger = {
    info: (template: string, ...values: unknown[]) => {
      // eslint-disable-next-line no-console
      console.log(`[ondra-aliases] ${fmt(template, ...values)}`);
    },
    warn: (template: string, ...values: unknown[]) => {
      // eslint-disable-next-line no-console
      console.warn(`[ondra-aliases] ${fmt(template, ...values)}`);
    },
  };
  const verbose = config !== undefined && config.verbose === true;
  for (const spec of ALIAS_TABLE) installOne(ctx, spec, log, verbose);
}