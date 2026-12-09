# 随仓 dsh 内核源码（§16.12 W28–W30）

手册 §16.12 的 W28–W30 卡在 dsh 内核的命令工具实现里：Windows 沙箱可写工作区的
`grantWrite`（W28）、Bash 的查找与试启动（W29）、PowerShell 终端就绪握手（W30）。
此前这些被归为「上游代码，改本项目无效」——现在上游源码直接进仓，成为本仓可改、
可测、可审计的一部分。

## 来源与版本

- 从 npm registry 拉取 `@deepseek-ai/dsh@0.2.2-rc.1` 的官方发布 tarball；
  版本与 `.github/workflows/release.yml` 的 `DSH_VERSION` 一致。
- 9 个 MIT 包，`LICENSE` 随包；逐文件 sha256 见 `PROVENANCE.json`。
- 本仓改动只有 `PATCHES.json` 列出的文件，其余逐字节等于上游。

## 本地修复（§16.12）

| 项 | 改动 | 位置 |
|---|---|---|
| W29 | `resolveBashPath()`：先查默认路径与 `PATH`，找不到抛 `BASH_NOT_FOUND`「未安装 Bash」 | `dsh-terminal-bash/lib/index.js` |
| W30 | 启动超时错误带五阶段轨迹 `spawn -> ready -> write -> output -> exit` 与耗时 | `dsh-terminal-bash/lib/index.js` |
| W28 | 上游 `dsh-sandbox-windows-acl` 自带 `grantWrite` + `diagnose-windows-sandbox-acl.ps1`，原样引入 | `dsh-sandbox-windows-acl/` |

W28 的「拒绝访问」最终判定在 Windows 沙箱层；这里把授权实现与诊断脚本纳入仓库，
使源码侧可审可验，正式包复测仍需 Windows 宿主。W29/W30 的行为也要在 Windows
正式包上按 §16.12.6 验收。

## 装配

`tool/assemble_runtime.mjs` 在依赖闭包去重建完后，把这些包从 `vendor/dsh` 覆盖进
`runtime/<platform>/dsh/node_modules/@deepseek-ai/`。覆盖前会比对版本：
`PROVENANCE.json` 的 `upstream_version` 必须与本机装配内核 `package.json` 一致，
不一致直接停，避免跨 rc 版本混搭。

## 更新方式

1. 同步改 `release.yml` 的 `DSH_VERSION` 与 `PROVENANCE.json` 的 `upstream_version`；
2. 重新从 npm 拉包、重算 `PROVENANCE.json`；
3. 重放 `PATCHES.json` 里的改动，重算其 sha256；
4. 跑 `python3 tool/check_dsh_vendored_kernel.py` 与 `node tool/check_runtime_boot.mjs`。

## 校验

```bash
python3 tool/check_dsh_vendored_kernel.py
node --check vendor/dsh/node_modules/@deepseek-ai/dsh-terminal-bash/lib/index.js
```
