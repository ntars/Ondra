# 本地模型运行时（`llama-server`）怎么来

第 17 章 P3 的本地分支（`@ondra/cordis-plugin-ondra-magpie-llamacpp`）需要一个
`llama-server` 可执行文件。它**不在仓库里、也不在安装包里**，理由与许可见
[`THIRD-PARTY.md`](../THIRD-PARTY.md) 的 2.1 节。

这份文档只回答一件事：**在具体某台机器上，怎么把运行时放到位并证明它是对的。**

---

## 1. 目录形状

```
runtime/<platform>-<arch>/
├── llama-server            ← 可执行文件（Windows 上是 llama-server.exe）
├── *.dylib / *.so / *.dll  ← 同一 release 里的动态库（有就一起放）
└── manifest.json           ← 清单：每个文件的 size + sha256 + mode
```

`plugin-profile` 的本地分支**只认清单**：

- 清单缺失 → `runtime-missing`；
- 清单里某个文件不在盘上 → `runtime-missing: <path>`；
- 文件在但 `size` 或 `sha256` 对不上 → 同样 `runtime-missing: <path>`，细节里写清
  是尺寸还是哈希不符（两条分支的文案必须不同，否则「被换过」和「被截断」看起来一样）；
- `files` 是空数组 → 单独报 `runtime-empty`，不与「清单不存在」混用。

校验通过后入口文件按名字找：优先 `llama-server` / `llama-server.exe`，
没有就取清单第一个文件并 warn。

## 2. 从上游 release 取

```bash
# 先看它会写什么，不下载、不落盘
node tool/fetch_runtime.mjs --platform macos --arch arm64 --dry-run

# 真取（--source 指向上游 release 的文件前缀，或本地已解压目录）
node tool/fetch_runtime.mjs \
  --platform macos --arch arm64 \
  --version b4567 \
  --source https://example.invalid/llama-b4567/
```

`--files` 默认按平台取 `llama-server`；动态库要一起列：
`--files llama-server,libllama.dylib,libggml.dylib`（缺库的症状是启动即退出，
`process-host` 会把它记成 `exited-1`）。

## 3. 自编译产物

自己编的没有上游清单，用 `--stamp` 反向生成：

```bash
node tool/fetch_runtime.mjs --platform macos --arch arm64 --stamp \
  --version local-$(date +%Y%m%d)
```

`--stamp` 不联网：只对目录里现有文件算 `sha256` 并写 `manifest.json`。
**换编译器或改编译参数后必须重跑**，否则清单描述的是旧二进制，第一次启动就会
被自己的校验拦下（这属于设计意图：宁可拦住，也不要用一个来历不明的运行时）。

## 4. 分支拿到运行时的顺序（实现约束）

`LlamaCppBranch.start()` 的固定顺序，不要调换：

1. **校验运行时**（先确认「这是个程序」，再讨论怎么跑）；
2. 读模型 GGUF header（拿上下文上限与有没有 chat template）；
3. 挑端口（`ondra-port-picker`，并在 `pick()` 之后再 `isFree()` 复检一次）；
4. 交给 `ondra-process-host` 起进程（**不自己 spawn**）；
5. 轮询 `/v1/models` 等就绪（503 = 还在加载，属正常）。

第 1 步失败时端口一个都不挑、进程一个都不起——「运行时不在」不该表现为
「端口被占了」。门禁 `tool/check_magpie_llamacpp.mjs` 的 §7 就是钉这件事。

## 5. 手工验证一条命令

```bash
node tool/check_magpie_llamacpp.mjs
```

它跑 101 项断言，覆盖 P3 的五条退出标准（端口被占自动换 / 503→503→200 就绪 /
崩一次重启 / 二次崩 `available=false` / 拆除时先停进程再释放端口）。
**全程不联网、不起真进程**：假 `process-host`、假 `port-picker`、假 `fetch`，
GGUF 用最小合法头现造。

真机演示（真的下载几十 GB 模型、真的看首字延迟）属于排除环节，不在这里验。
