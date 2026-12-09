# 变更记录

本文件只记**已发布**的变更；未完成项留在 `PROGRESS.md` / `TODO.md`，不在这里预写。

每个版本的小节会被 `tool/release_notes.mjs` 抽出来，**原文**作为 GitHub Release 的正文（不再用 `--generate-notes` 的提交对比链接）。所以这里写的就是用户会读到的那段话。

## 1.0.3（2026-12-09）

- 界面字体：MiSans 官方原版可变字体随仓库分发，不再运行时加载、不再本地子集化；
  `pubspec.yaml` 的 `fonts:` 直接打进各端构建，`LICENSE` 与来源字节数/sha256 一并入库，
  生僻字回退到系统中文字体，界面显示不受影响。
- §18 全端共性问题四个服务插件落地：`ondra-ledger` 两阶段主动账本（只读端口隔离）、
  `ondra-impulse` 主动开口机会编排（镜像投影）、`ondra-folio` 人设包按需读取、
  `ondra-settings-catalog` 设置目录与搜索；并配三问题联动验收门禁。
- §21：新增内置 GitHub 加速 `ondra-gh-accel`，三档后端 × 两种接管，只服务 GitHub 根域；
  默认关闭，端点未实装时全档 fail-closed、能力置灰，GPL 组件与主仓许可隔离。
- §22：北辰 API 注册入口源码落地，入口 URL 双源一致 + FNV 指纹门禁；
  browser 服务加锁定白名单（Dart 界面层同步过滤、锁定项不可删），打开链路不可被普通设置改写。
- 随包运行时：修正 dsh 0.2.2-rc.5 下 `filter-chain` 被静默禁用的问题，并按跨版本覆盖豁免规则
  让真实 mount 不再出现「与 dsh 不兼容」告警；P8 ① 有 agent-only 真装配门禁可复跑。
- §16.12 W28–W30：上游 dsh 命令工具 MIT 源码直接进仓（`vendor/dsh/`，版本钉住发布工作流），
  W29 找不到 Bash 时明确报「未安装 Bash」，W30 启动超时带五阶段耗时轨迹；
  装配时按版本比对覆盖同名包，来源哈希与本地补丁都有门禁核验。
- 记忆工具：新增 `read_history` 模型侧入口；自定义模型 API 可在桌面设置配置；
  人设附件按 v4 消息内容块回传。Windows CI 的环境依赖与写盘时序问题已修，三端测试可复跑。
- 回归：`flutter test` 874 通过 / 5 跳过；全量门禁 115 项、0 失败；
  `gates.yml` 与 `windows-test.yml` 在该提交上均成功。真机演示与 Windows 正式包复测仍按交接项处理。

## 1.0.2（2026-12-08）

- 记忆与承诺链路按手册实测表逐项收口，每项都配了门禁与反证：
  - 冲突判定先于相似合并（极性 / 数字闸前移），不再把「不再去北门」并进「要去北门」。
  - 回忆索引按内容指纹判新鲜度；已撤回原话不再参与署名统计。
  - 同事务回执按存储端口能力分流：不支持事务的后端走补偿写入，并如实报 `compensated-write` / `partial-write`。
  - 同一句承诺重放返回已有那条并标 `duplicated`，不再出现「统计 2 条、清单 1 条」。
  - 作者归属新增 `by_source`（`declared` / `defaulted`），「未知作者数为零」不再被当作归属证明。
- 版本锚定：新增 `factAt(id, at)` 与 `readingReceiptOf(turnId)`，公告正文订正后，
  昨天的阅读回执仍是当时交付的那一版；定稿采用按稿件 id + 正文版本，对调备选顺序不改结果。
- 排练与试演：排练里明确说「这件事是真的」按真请求处理；试演动作进进程内试演稿，
  不写待办与承诺，「采用这句」只复制文字，真提醒需再显式登记。
- 危机响应先给出本地关怀文本，再标记危机并结束本轮。
- 主动性与信任：长期变化（联系频率 / 关系阶段 / 长期性格）需排除礼貌、情境、角色诱导的依据，
  缺依据只保留当次感受与反思。
- 备份恢复：切换前核对跨文件引用，标题与续稿指向不同版本时直接停住，不再生成从未存在过的状态。
- 装配预检：未安装官方 dsh 包时用仓库骨架跑静态预检，如实列出缺失的上游依赖，不落盘、不补装。
- 回归：`flutter test` 869 通过 / 5 跳过；`flutter analyze` 0 error / 0 warning；
  86 个 JS 门禁与 17 个 Python 门禁全部 exit 0。

## 1.0.1（2026-12-05）

- 打包链路修复：种子 profile 的「受管模型段」原先插在第二个 insert 列表中间，
  列 0 的 flow 条目让 YAML 在 227:5 处报 bad indentation，windows / macos 的
  「装配随包运行时」自检直接失败、1.0.1 打不出包；现移回文件末尾的顶层补丁位。
- 同一个 profile 文件里 `ondra-store-memory` 只剩注释掉的 name 行，
  插件页 `readProfilePlugins` 抛「缺少包名」；改成散文注释。
- 版本号跟上：`lib/app/version.dart` 的 `ondraVersion` / `ondraBuild` → 1.0.1 / 25。
- 发布 job：逐个资产上传 + 三次重试 + 远端资产数与本地文件数比对
  （一次 `gh release upload ./*` 曾静默只传上去 3 个、exit 0，而 CI 是绿的）；
  「已存在但是草稿」的发行版转正 —— v1.0.0 就是这么在 Releases 页上消失的。
- 插件核心：新增 memory-core / emotion-core / persona 模块，
  以及 `ondra-data-migrate`、`ondra-snapshot` 插件与 20 余个
  `check_*.py` / `check_*.mjs` 检查工具，配 gates 工作流。
- `tool/check_scope_isolation.mjs`：CI 上没有用户真库时退化为空库 + `ensure()` 建表，
  不再直接判失败（本地绿、CI 长期红的直接成因）。

## 1.0.0（正式版）

- 首个正式发行版，对应 tag `v1.0.0`。
- 三端发布包收束到同一版本：macOS `.dmg` / `.zip`，Windows 安装包 / `.zip`，Android `.apk`。
- Windows 发布流程在 CI 内装配运行时，并产出 Inno Setup 安装包。
- 内核装配、记忆链路、插件体系与多端界面按《Ondra-引擎开发手册》当前口径收束。
- 回归：七道门禁 exit 0；`flutter test --reporter expanded` 814 通过 / 4 跳过。
