# 变更记录

本文件只记**已发布**的变更；未完成项留在 `PROGRESS.md` / `TODO.md`，不在这里预写。

## 1.0.0（正式版）

- 首个正式发行版，对应 tag `v1.0.0`。
- 三端发布包收束到同一版本：macOS `.dmg` / `.zip`，Windows 安装包 / `.zip`，Android `.apk`。
- Windows 发布流程在 CI 内装配运行时，并产出 Inno Setup 安装包。
- 内核装配、记忆链路、插件体系与多端界面按《Ondra-引擎开发手册》当前口径收束。
- 回归：七道门禁 exit 0；`flutter test --reporter expanded` 814 通过 / 4 跳过。
