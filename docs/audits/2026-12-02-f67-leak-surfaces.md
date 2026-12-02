# F67 · §6.7.3 十二泄漏面现状盘点 + `meta.chatId` 静默降级修复

日期：2026-12-02 · 台账 `F67`（手册 2637–2665）。

## A 判定

手册 §6.7.3 列十二个泄漏面，判定标准是「**它会不会把别的窗口的内容送进当前窗口**；绕不绕过投影，
看它有没有走 `recall()`」。逐条查载体函数在本仓的存在性：

```
$ for n in profileOf groupBackdrop recentEvents memory-diet topicScore memory_detail \
           contextFor aliasesFor asMemory recallBlock memoryScore; do ... done
contextFor / aliasesFor / asMemory / recallBlock / memoryScore / groupBackdrop / searchCore / scanIndex
          → 0 命中
profileOf → 8 处，但全是同名异物：
  emotion-express.profileOf(at)      情绪档案快照
  memory-graph.profileOf(relation,c) 边权重档位
  proactive-quota.profileOf(v,fb)    配置解析
```

结论：C1/C2/C4/C5/C8/C9/C10/C11 的载体函数在重写版里**全部不存在**（不是修好了，是那套代码没了）。
所以不能拿「函数不存在 = 泄漏面已消除」结案——按判定标准查**数据层**是否仍会把别的窗口内容送进来。

查下来发现一处真的：`derivedScope()` 只认顶层 `chatId`，调用方写 `meta.chatId`（很常见的写法）
会被**静默忽略**并落成 `private`。群记忆一旦标成 `private`，就会进私聊注入面——这正是 C4/C6 的成因，
只是路径从「groupBackdrop 灌原文」换成了「scope 标错」。

## B 动作

`derivedScope()` 增加 `meta.chatId` 回退：

```js
const raw = typeof item?.chatId === 'string' ? item.chatId
          : typeof item?.meta?.chatId === 'string' ? item.meta.chatId : '';
```

顶层优先（不改变既有调用方行为），`meta.chatId` 兜底。运行态包同步。

## C 证据

```
# 修复前（meta.chatId）
W1 scope= "private"
W2 scope= "private"
G  scope= "private"          ← 群记忆被标成 private
RECALL_VISIBLE= {"w1":true,"w2":true,"g":true}   ← 群记忆进了私聊注入面

# 修复后（同样传 meta.chatId）
$ ./runtime/macos-arm64/node /tmp/t-scope2.mjs
W1 scope= "private"
W2 scope= "private"
G  scope= "group"
LISTED_IDS= ["m-4cc5810903eb","m-163ab5fe82c0"]
RECALL_VISIBLE= {"w1":true,"w2":true,"g":false}
[exit=0]
```

`g:false` 证明群记忆已被注入面排除（`loadCorpus` 传 `scopes:['private','owner','public']`）。

另：顶层 `chatId` 路径修复前后行为一致（`G scope= "group"`），未回归。

## D 对账

- PASS：`meta.chatId` 现能派生正确 scope；群记忆不再进私聊注入面。
- PASS：顶层 `chatId` 行为不变（既有调用方零影响）。
- PASS：`check_leak_surfaces.py` 扫 713 文件 exit 0。
- 已消除（载体不存在，非修复）：C1 人物小档案、C2 最近做的事、C4 群原始对话回灌、C5 记忆减肥块、
  C8 `memory_recall` 工具、C9 `memory_detail`、C10 行为口、C11 称呼表。
  这八条在重写版里连入口都没有；**不能据此声称「已验证不泄漏」**，只能说「该实现已不存在」。
- 存在但按设计（不判泄漏）：C3（`recall` 有门）、C6（episodic 只传 sender）、
  C7（`soul.md` 人设无他人私事）、C12（快照是账单不是泄漏，≈1000 token/轮）。
- 未做：**同 scope 内不区分窗口**。`private:111` 与 `private:222` 的记忆互相可见
  （`W1`/`W2` 都为 `true`）。按 `derivedScope` 的语义 `private:<qq>` 是同一个人的会话，
  跨会话可见属设计；但若将来一个 QQ 下有多个语义独立的私聊域，这里需要加窗口维度。
- 未做：C3「`about` 硬加分 0.8」的双重身份问题——`recall` 侧未见 `aboutHit` 逻辑，
  但注入排序是否已按 `inject_score` 重写未验证（`injectScore` 本体已建，调用方未接）。
- 未做：四条回归测试（工作侧写入不进角色注入 / 「看不到我在改什么代码」/ `memory_brief` 越界 /
  账号下线不换号）未落成自动化用例——它们属于 §6.7.2 的验收项，本轮只做 §6.7.3 盘点。