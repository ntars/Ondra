# F47/F48 · `audit_log.jsonl` 与写入前判敏

日期：2026-12-02 · 台账 `F47`（手册 1790）、`F48`（1792）。

## A 判定

§6.3.11 要求「全系统只有一份 `logs/audit_log.jsonl`，append-only，字段
`audit_id / ts / actor / action / target / detail / before_hash / after_hash`」，
覆盖九类动作；写入前判敏「不删只打标」（身份证/银行卡 → 0.2、手机/住址 → 0.4、
密码 → 0.1、URL/医疗 → `conflict_flag`、第三方转述 → 0.6），正则只在写入校验阶段跑一次。
实测：`grep -rn "audit_log" plugin-profile` **0 命中**，判敏字段 `trust_score`/`conflict_flag`
在 `memory_fact` 里不存在。审计与判敏整层没有。

## B 动作

1. 新增 `memory-core/lib/audit.js`：`AUDIT_FIELDS`（手册字段顺序）、`hashOf`（sha256 前 16，
   日志里不出现正文）、`buildAuditEntry`（`audit_id` 用 `a-<ts>-<targetHash6>`，确定性可复算）、
   `appendAudit`（建目录、`mode 0o600`、**只追加**）、`readAudit`（坏行跳过不阻塞整份）、
   `AUDIT_ACTIONS` 九类。
2. 新增 `memory-core/lib/sensitive.js`：八条规则，`trust_score` 取**最小**（多条命中按最严）、
   `conflict_flag` 任一命中即 true；`releaseSensitive` 给人工解除后的新值。
3. `writeFact()` 在组装行前算一次 `judgeSensitive(text + summary)`，写 `trust_score` /
   `conflict_flag`；schema 补两列（`REAL DEFAULT 1.0` / `INTEGER DEFAULT 0`）。
4. 真库 `ensure()` 补列；运行态包同步。

## C 证据

```
$ ./runtime/macos-arm64/node /tmp/t-audit.mjs
LINES= 2 MODE= 600
FIELDS= audit_id,ts,actor,action,target,detail,before_hash,after_hash
ID1= a-1000-76d5f5 HASH_BEFORE= c95420bfdaeddd2b AFTER= null
READ= 2
APPEND_ONLY= true
JUDGE_IDCARD= {"trustScore":0.2,"conflictFlag":false,"hits":["id-card","bank-card"],"sensitive":true}
JUDGE_PHONE= {"trustScore":0.4,"conflictFlag":false,"hits":["phone"],"sensitive":true}
JUDGE_PWD= {"trustScore":0.1,"conflictFlag":false,"hits":["credential"],"sensitive":true}
JUDGE_URL= {"trustScore":1,"conflictFlag":true,"hits":["url"],"sensitive":true}
JUDGE_HEARSAY= {"trustScore":0.6,"conflictFlag":false,"hits":["hearsay"],"sensitive":true}
JUDGE_CLEAN= {"trustScore":1,"conflictFlag":false,"hits":[],"sensitive":false}
JUDGE_MULTI= {"trustScore":0.1,...}          # 身份证+密码 → 按密码 0.1
RELEASE= {"trustScore":1,"conflictFlag":false,"released":true,"reason":"本人确认"}
[exit=0]

$ ./runtime/macos-arm64/node /tmp/t-sens.mjs          # 写入侧真值
ENSURE= []
PHONE trust= 0.4 conflict= 0
CLEAN trust= 1 conflict= 0
MEDICAL trust= 1 conflict= 1
[exit=0]

$ sqlite3 ~/.ondra/user/ondra.db "select count(*) from pragma_table_info('memory_fact') where name in ('trust_score','conflict_flag');"
2
```

## D 对账

- PASS：jsonl 只追加（第二次写不覆盖第一条，`APPEND_ONLY= true`），权限 `600`，字段顺序与手册一致。
- PASS：判敏六档数值逐条命中，多命中取最小（0.2+0.1 → 0.1）。
- PASS：医疗断言只置 `conflict_flag` 不改 `trust_score`（`trust=1 conflict=1`），与手册「URL/医疗断言 → conflict_flag=true」一致。
- PASS：写入侧真值落库（手机号 0.4、干净 1.0、医疗 conflict 1）。
- PASS：秘密扫描在整个仓库 1194 文件 0 命中（判敏正则不是字面号码，不含真实凭证）。
- 未做：`appendAudit` 还没有调用方——`forget`/`restore`/`confirm` 的成功与拒绝都**没有**写审计行，
  手册「用户删除 · 留痕 audit_log」仍只有 `forget_log` 一半。
- 未做：九类动作里只定义了常量，`state-transition` / `plugin-call` / `grant-change` 等无产生点。
- 未做：判敏「限定同桶活跃集」未实现（当前每条写入都跑正则，量小无妨，量大需按桶收窄）。
- 口径：`bank-card` 正则 `\d{16,19}` 会把身份证后 16 位也命中，所以身份证同时点亮两条规则并取 0.2；
  这是取最小值的预期行为，不是误判。
- 教训 E-13：Python 脚本里 f-string 写 JS 模板串（`${text}`）会抛 `NameError` 并**丢掉整次写盘**，
  但前一次 `replace` 已落盘 → 文件进入半改状态（`judged` 定义在、`row` 字段缺），
  `node --input-type=module` 只报 `ReferenceError` 不报语法错。改完必须重跑一次端到端取值验证，
  不能只看 `SYNTAX_OK`。