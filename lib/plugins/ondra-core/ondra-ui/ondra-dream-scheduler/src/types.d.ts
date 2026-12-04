/**
 * O-021 `ondra-dream-scheduler`：给「做梦」装唯一的定时器。
 *
 * ## 为什么需要它（不是重复造轮子）
 *
 * `ondra-memory-dream` 的注释里写死了一条边界：**不装定时器**，空闲多久由调用方给。
 * 那条边界的理由成立——自己检测空闲需要一个 tick 源，而「谁在什么时候 tick」是宿主的职责。
 * 问题是：宿主并不提供「已经空闲 2 分钟」这种事件，只有 `session/event` 的马蹄声。
 * 于是三张梦表在真机上是**恒为 0 行**：三支都实现好了，没人叫它们。
 *
 * 本插件就是那个调用方，并且只干这一件事：数空闲、到点叫醒、把「今天的原话」当素材递过去。
 * 分支怎么想、闸怎么过、卡片怎么挖，全部仍归 `ondra-memory-dream`。
 *
 * ## 三支为什么是三个实例
 *
 * `DreamRepository` 的分支在**构造时定死**（运行期不切，`run()` 见到 mode 不一致会返回
 * `mode-mismatch` 而不是偷偷按配置跑）。所以三支 = 三个实例 + 三个服务键：
 * `ondra-memory-dream`（闸式）、`-light`（轻量）、`-surreal`（荒诞）。
 * 服务键由各自的 `service-key` 配置决定。
 *
 * ## 两个刻意的决定
 *
 * 1. **本插件不判「值不值得做梦」。** 门槛（`shallowMs/deepMs`）在这里只用来决定
 *    「叫不叫」，`ondra-memory-dream` 内部还会拿 `sleep.idleMs` 再判一次；
 *    叫早了它回一句「不到浅睡门槛」就返回，代价为零。**判据的真源留在做梦那一侧。**
 * 2. **每段空闲只叫一次。** 用户回来（任何 `session/event`）就把闸全部重置。
 *    否则「一直开着窗口」会让同一段空闲每 30 秒做一场梦，把卡片表刷爆。
 */
export declare const SCHEDULER_SERVICE_KEY = "ondra-dream-scheduler";
export declare const CONFIG_SECTION_ID = "dream-scheduler";
/** 三支对应的服务键。默认值与 `ondra-memory-dream` 的 `service-key` 约定一致。 */
export declare const DREAM_KEYS: Readonly<{
    gate: "ondra-memory-dream";
    light: "ondra-memory-dream-light";
    surreal: "ondra-memory-dream-surreal";
}>;
/** 一段空闲里最多叫几次（防止某个分支一直失败还被反复重试）。 */
export declare const MAX_CALLS_PER_IDLE = 4;
/** 素材单条上限：做梦的引文要能在素材里逐字找到，太长会把提示词撑爆。 */
export declare const MATERIAL_SLICE = 200;
/** 服务键合法性：与配置段的字段键同一套规则。 */
export declare const KEY_PATTERN: RegExp;
