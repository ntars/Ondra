# 待决事项（只写未决，不写已完成）

1. 真机项：Android 握手（需设备/模拟器）、iOS 完整 Xcode（仅 CommandLineTools）、OHOS 端口生成。
2. 手册 §3.1/§6.7 的官方内核路径 `Contents/Resources/app/dsh/node_modules/@deepseek-ai/dsh`
   在本机 desktop 0.2.2-rc.5 已不存在（内核打进 `app.asar`）。需按版本更新手册该路径；
   代码侧不改（`tool/probe.mjs` 走随包 `runtime/macos-arm64/dsh`，符合设计）。
3. `tool/assemble_runtime.mjs --dry-run` 依赖仓库外内核源：干净机器要
   `npm i -g @deepseek-ai/dsh` 或设 `ONDRA_DSH_PKG`。是否给脚本加「从 app.asar 抽取」的回退，待定。
4. `runtime/macos-arm64` 实测 162 MB，手册 §9.6 目标 140–155 MB（上限 170 MB）。
   按附录 E 第 3 条不再删包；是否重跑装配以把 `runtime/closure` 的 45.4MB 形态作为正式产物，待定。
5. live profile `~/.ondra/dsh/profiles/ondra` 不含 `local-qwen`（用户从 UI 移除过）。
   是否给「恢复种子默认提供商」入口，待定。

---

## 待决（2026-12-02 补充，按手册 §0.4 判据缺口）

| 事项 | 阻塞原因 | 谁来决 |
|---|---|---|
| `memory_revision` / `memory_clue` / `memory_progress` / `memory_fts` 四表建不建 | 手册 §0.4 判据 3 要求，§4.3 P2 卡表没有对应卡；已按 §4.4 建 `T-P2-06` 自行推进，若 schema 形状需先定稿请裁决 | 人（schema 定稿） |
| `memory_fact.status` 列与 `archived` 并存期如何处置 | 判据 5 要求 `status` 为唯一真源；迁移期需决定是「加列回填」还是「删 archived」——删列不可逆 | 人 |
| 判据 13「十二个泄漏面」的 C1/C4/C5/C11 四个出口 | 手册 §6.7.3 要求「每个要么有门、要么书面接受」。**「书面接受」这一半必须由人签**，我不能代签 | 人 |
| 正例/反例数量进台账（防删反例） | `gate-ledger.tsv` 目前只记 test 总数 827，**不区分正例/反例**。手册 §0A.6 未要求区分，你上一轮要求区分；是否需要拆双计数 | 人 |
| 真机项（Android 握手 / iOS 完整 Xcode / OHOS 端口） | 无设备与完整工具链 | 人（设备） |
