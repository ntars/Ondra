# F49 · 归档水位与保护锁状态机（§6.3.12）

日期：2026-12-02 · 台账 `F49`（手册 1796–1799）。

## A 判定

手册 §6.3.12 给四件事：水位三档（绿 <70 / 黄 70–80 只做准备不冻结 / 红 ≥80 强制归档 + 开新会话）、
保护锁状态机 `idle → archiving → verifying → locked → released → idle`（滞留 >3 分钟冻结、
>15 分钟回 idle 出紧急提案）、写失败 1s/2s/4s 退避（3 次升级为紧急冷备份 + 告警）、
归档提案未受理前不许开新活跃会话且多会话严格串行。
实测：`waterLevel` / `LOCK_TRANSITIONS` / `retryPlan` 在源码里 0 命中。
「保护锁」不是抽象的——它是库正在被重写时唯一挡住并发写的东西。

## B 动作

1. 新增 `memory-core/lib/archive-state.js`：`waterLevel`（黄档 `freeze:false`，注释写明理由）、
   `LOCK_TRANSITIONS`（白名单迁移）、`transition`（拒绝不改状态，含原因）、
   `checkHold`（3 分钟冻结 / 15 分钟升级）、`retryPlan`（1s/2s/4s，第 4 次转升级）、
   `canOpenSession`（提案未受理或已有活跃会话都拒）。
2. 注释里钉死水位来源：`usedRatio` 只能来自引擎返回的统计，引擎没给时显示「等待统计」，
   **不许拿行数/字节数推算**（§6.4.9）。
3. 运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-archive.mjs
WATER= 0.5→green 0.69→green 0.7→yellow 0.79→yellow 0.8→red(freeze) 0.95→red(freeze)
T_OK= {"ok":true,"state":"archiving","reason":null}
T_BAD= {"ok":false,"state":"idle","reason":"不允许 idle → locked（允许：archiving）"}
T_UNKNOWN= {"ok":false,"state":"zombie","reason":"未知状态「zombie」"}
CHAIN= idle→archiving ok, archiving→verifying ok, verifying→locked ok, locked→released ok, released→idle ok | final= idle
HOLD_NONE= {"state":"archiving","action":"none","reason":"滞留未超阈值"}
HOLD_4MIN= {"state":"timeout_hold","action":"freeze-session","reason":"滞留 4 分钟 > 3，冻结会话"}
HOLD_16MIN= {"state":"idle","action":"escalate","reason":"滞留 16 分钟 > 15，回 idle 并出紧急归档提案"}
HOLD_IDLE= {"state":"idle","action":"none","reason":"非归档中，不检查滞留"}
RETRY= 0→1000 1→2000 2→4000 3→ESCALATE
OPEN_NO= {"allowed":false,"reason":"归档提案未受理完成，不允许开新活跃会话"}
OPEN_BUSY= {"allowed":false,"reason":"已有活跃会话，多会话必须严格串行"}
OPEN_OK= {"allowed":true,"reason":"可以开"}
[exit=0]
```

## D 对账

- PASS：三档边界精确（0.7 进黄、0.8 进红），黄档 `freeze:false`。
- PASS：完整链路五步全通；非法迁移（`idle → locked`）与未知状态都拒绝且**不改状态**。
- PASS：滞留 4 分钟冻结、16 分钟升级、非归档态不误判。
- PASS：退避 1s/2s/4s，第 4 次转升级（不再重试）。
- PASS：开新会话两条拒绝理由都生效。
- 未做：**没有接线**。`waterLevel` 的输入（上下文用量）来自引擎统计，当前 UI 未显示水位、
  无手动压缩入口，`transition`/`checkHold` 没有调用方——归档流程本身（写归档包、校验、切换）
  不存在，本卡只是把状态机与判据做成可测的真值。
- 未做：`timeout_hold` 的定时器未接（需要宿主 tick），当前只能由外部轮询传入 `elapsedMs`。
- 未做：紧急冷备份的落地路径未实现（`retryPlan` 只返回 `escalate: true`）。
- 口径：手册没给容量上限，水位是**上下文窗口**的用量比例而非磁盘占用；
  仓内也没有 70%/80% 的其它解释，实现按上下文用量理解并写进注释。