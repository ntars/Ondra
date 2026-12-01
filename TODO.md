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
