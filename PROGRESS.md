# Ondra 内核开发手册 - 第9轮进度报告

## 当前状态：全部通过（2026-12-01 复验）

- **验证命令**：`flutter test --no-pub` 589 passed / 4 skipped / 0 failed（exit 0）
- **定向套件**：rpc_frames + chat_client + stdio_transport → 70 passed（exit 0）
- **Node 套件**：plugin_boot 4 / workspace_sandbox 3 / plugin_profile_integration 14 /
  sync_plugin_profile 1 / assemble_runtime_security 3 / zip_windows_release 1 /
  persona_text_tool 2 —— 全部 pass 0 fail
- **门禁**：`flutter analyze --no-pub` No issues found!（3.6s）
- **P0**：`node tool/probe.mjs` → `{"serverInfo":{"name":"deepseek-harness-sdk-runtime","version":"0.0.1"}}`
- **P5**：`provider=local-qwen model=qwen3.6-35b-a3b` 真跑一轮 → `ASSISTANT: 收到`、
  `USAGE {"inputTokens":5959,"outputTokens":141,"totalTokens":6100}`、`TURN_END {"kind":"completed"}`（exit 0）
- **P6**：外部快照干跑 → 闭包包数 189、dsh 45.4MB、profile 4.4MB、安全审计通过（exit 0）

### 本轮改动（4 文件，配置/默认值对齐 + 夹具同步，无逻辑改动）

| 文件 | 改动 | 依据 |
|---|---|---|
| `plugin-profile/cordis.patch.yml` | `local-qwen` 模型 id `qwen3-coder-next` → `qwen3.6-35b-a3b` | 手册 §8.0/§8.2；实测 `/v1/models` 只有 `qwen3.6-35b-a3b` |
| `tool/warmup.mjs` | 默认 `KONGGU_LLM_MODEL` → `qwen3.6-35b-a3b` | 手册 §8.7 |
| `README.md` | §15.5 对等表本地模型一行同步 | 同上 |
| `test/plugin_boot_integration_test.mjs` | initialize 夹具模型名同步（`:97`） | 内核按 pi-ai 路由校验模型名，旧夹具会让 initialize 报 `-32603` |

证据与逐条输出：`docs/kernel-replication-evidence.md`「第 9 轮」；决策：`docs/decisions/D-011.md`。

## F01-F19 文件清单状态

| 编号 | 手册路径 | 实际路径 | 状态 |
|------|----------|----------|------|
| F01 | profiles/konggu/cordis.yml | plugin-profile/cordis.yml | ✓ |
| F02 | profiles/konggu/package.json | plugin-profile/package.json | ✓ |
| F03 | profiles/konggu/cordis.patch.yml | plugin-profile/cordis.patch.yml | ✓ |
| F04 | tool/probe.mjs | tool/probe.mjs | ✓ |
| F05 | lib/chat/transport/rpc_frames.dart | lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/rpc_frames.dart | ✓ |
| F06 | lib/chat/transport/stdio_transport_io.dart | lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_io.dart | ✓ |
| F07 | lib/chat/transport/stdio_transport.dart | lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport.dart | ✓ |
| F08 | lib/chat/transport/stdio_transport_stub.dart | lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/transport/stdio_transport_stub.dart | ✓ |
| F09 | lib/chat/chat_client.dart | lib/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart | ✓ |
| F10 | lib/app/bundled_runtime.dart | lib/app/bundled_runtime.dart | ✓ |
| F11 | lib/app/runtime_seed.dart | lib/app/runtime_seed.dart | ✓ |
| F12 | lib/app/dsh_settings.dart | lib/app/dsh_settings.dart | ✓ |
| F13 | lib/app/data_root_io.dart | lib/app/data_root_io.dart | ✓ |
| F14 | lib/app/crash_log_io.dart | lib/app/crash_log_io.dart | ✓ |
| F15 | lib/plugins/ondra-settings/model_client.dart | lib/plugins/ondra-core/ondra-ui/ondra-settings/ondra-models/ui/model_client.dart | ✓ |
| F16 | lib/plugins/ondra-settings/model_types.dart | lib/plugins/ondra-core/ondra-ui/ondra-settings/ondra-models/ui/model_types.dart | ✓ |
| F17 | lib/plugins/ondra-settings/console_sheet.dart | lib/plugins/ondra-core/ondra-ui/ondra-settings/ui/console_sheet.dart | ✓ |
| F18 | lib/app/model_warmup.dart | lib/app/model_warmup.dart | ✓ |
| F19 | test/settings_models_ui_test.dart | test/settings_models_ui_test.dart | ✓ |

## 第14章真机验收要求

- **Android**：jniLibs/arm64-v8a/ 11 个 .so + assets/ondra-dsh.zip 已存在
- **iOS**：默认 R3（远程内核），本地内核实验分支，不进承诺矩阵
- **OHOS**：待生成（Flutter 端口不可用）
- **Web**：flutter build web --release ✓

## 待处理事项

1. Android 真机握手（无设备/模拟器连接）
2. iOS 完整 Xcode 缺失（仅 CommandLineTools）
3. OHOS 端口生成
4. 手册 §3.1/§6.7 记的官方内核路径 `Contents/Resources/app/dsh/...` 在本机
   desktop 0.2.2-rc.5 已不存在（内核进 `app.asar`）；probe 实际走随包
   `runtime/macos-arm64/dsh`。手册该路径待按版本更新（不改代码）。
5. `tool/assemble_runtime.mjs --dry-run` 需要仓库外内核源：干净机器先
   `npm i -g @deepseek-ai/dsh` 或设 `ONDRA_DSH_PKG`。本轮以
   `cp -R runtime/closure/dsh /tmp/ondra-dsh-src` 作外部快照取证。
6. `runtime/macos-arm64` 实测 162 MB，手册 §9.6 目标 140–155 MB（上限 170 MB）。
   按附录 E 第 3 条不再删包，仅登记偏差。
7. `test/plugin_boot_integration_test.mjs:97` 夹具已同步为 `qwen3.6-35b-a3b`；
   该用例值依赖种子里的模型名（内核按 pi-ai 路由校验模型），换 1234 端口的模型时两处要一起改。

## 决策记录索引

- docs/decisions/D-001 至 D-010（覆盖附录 F 所有问题）

## 证据文档索引

- docs/kernel-replication-evidence.md（含 P5 预热实测、P6 runtime 大小、门禁结果）
- docs/features.md（§15.6 第5步，9类功能登记）
- docs/platforms.md（多端发布状态）

---
*生成时间：2026-11-28T20:50:00+08:00*

---

## 发布记录：v3.0.0-alpha.23（2026-11-29）

- 版本升级：`pubspec.yaml` `3.0.0-alpha+23`；`lib/app/version.dart` `ondraBuild = '23'`；
  `README.md` / `README_EN.md` 版本行、徽章、下载表同步；两份 README 各补一节更新日志。
- 构建：`git tag -a v3.0.0-alpha.23` → 推送 tag → `.github/workflows/release.yml` 三端 job 全绿
  （android / macos / windows 各 `success`，release job 15s）。
- 发行版资产（`gh release view v3.0.0-alpha.23` 实测）：
  `android-arm64.apk` 67,641,262 B · `android-universal.apk` 85,169,520 B ·
  `macos-arm64.dmg` 136,484,419 B · `macos-arm64.zip` 81,888,865 B ·
  `windows-x64.zip` 152,383,444 B · `SHA256SUMS.txt`。
- 缺陷与修复：首轮 `SHA256SUMS.txt` 只有 3 行——APK 资产名带中文前缀「空谷 」，
  `sha256sum Ondra-*` 匹配不到。已按下载后的真实字节重算并 `--clobber` 上传 5 行完整清单；
  根因同步修进 workflow（APK 去前缀 + `sha256sum -- *` 全量、排除自身）。
  修复后重跑校验：`shasum -a 256 -c SHA256SUMS.txt` 两条 APK 均 OK。
