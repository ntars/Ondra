# 第三方组件与商标声明

空谷 Ondra — 桌面陪伴体
Copyright (c) 2024-2026 星玖工作室 Ntarstudio
<https://www.ntars.cn/>

本文件是本仓库的版权与第三方组件声明。它回答四个问题：本项目自身归谁、用了别人的什么、
再分发时必须保留什么、哪些东西本仓库明确没有用。修改或再分发前请先读本文件与仓库根
[`LICENSE`](./LICENSE)。

---

## 一、范围与商标

本仓库全部原创代码、插件、文档与构建脚本统一适用根 `LICENSE`（MIT），不按目录区分，
不存在第二套许可。第三方插件、二次开发、商业分发均无需开放自己的代码，**无传染性**。

| 范围 | 处置 |
|---|---|
| 品牌名称、Logo、界面设计 | 保留所有权利 |
| `assets/personas/` 人设文本 | 保留所有权利（创作内容） |
| `assets/fonts/` | 各自上游许可，见第四节 |
| `android/` `ios/` `macos/` `windows/` `linux/` `web/` `ohos/` | Flutter / OpenHarmony 生成脚手架，模板随各自 SDK，本项目改动随根 MIT |

MIT 只给代码权利，不给商标权。未经书面许可，不得以本项目名义发布衍生版本，
或以本项目名称暗示官方背书。

---

## 二、第三方运行时依赖

Flutter / Dart 生态依赖通过 `pub` 解析，落在系统缓存（`~/.pub-cache`），
工程内不保留依赖副本。

| 组件 | 版本 | 版权方 | 许可证 | 用途 |
|---|---|---|---|---|
| Flutter | SDK | Google LLC | BSD-3-Clause | 应用框架 |
| material_ui | ^1.11.0 | Flutter 团队 | BSD-3-Clause | Material 组件（3.50 起从 SDK 拆出） |
| flutter_svg | ^2.4.0 | Flutter 社区 | MIT | 品牌标记 SVG 渲染 |
| flutter_lints | ^6.0.0 | Flutter 团队 | BSD-3-Clause | 静态检查规则（开发期） |
| llama.cpp（`llama-server`，可选） | 用户自取 | ggml-org 及贡献者 | **MIT** | 本地模型分支的推理进程，见 2.1 |

以上均为宽松许可，与本项目的 MIT 兼容。
**没有任何 GPL / LGPL / AGPL / MPL 组件。**

### 2.1 本地模型运行时（`llama-server`）不随仓库、也不随安装包分发

第 17 章 P3 的本地模型分支需要一个 `llama-server` 可执行文件。本仓库**不含**它：

- 仓库内 `runtime/<platform>-<arch>/` 只有清单与说明，二进制被 `.gitignore` 排除；
- 安装包也不打包它（体积 30–60MB，且平台/加速器组合太多，打包等于替用户选错了指令集）；
- 用户可用 `node tool/fetch_runtime.mjs` 从上游 release 下载并校验 sha256，
  或用 `--stamp` 给自编译产物写清单。

上游许可是 MIT（完整文本随上游 release 的 `LICENSE` 分发）。分支的清单校验里
`sha256` 是必填项：**运行时不是「有文件就行」，是「文件就是清单里那一个」**。
未安装运行时只会让本地分支 `available=false`，聊天走免费/外部分支，不会崩。

---

## 三、随仓库内置的上游代码

| 目录 | 上游 | 版本 | 许可证 | 处理方式 |
|---|---|---|---|---|
| `lib/plugins/cordis/` | [cordiverse/cordis](https://github.com/cordiverse/cordis) | 4.1.0 | **MIT** | 原样引入发行包，不改写；`LICENSE` 随目录保留 |

`cordis` 是插件体系的宿主框架，不是本项目自有代码。本项目对它的使用方式是
「原样引入 + 版本对齐」，便于与上游一比一同步。修改上游代码前须先向上游提 PR，
不要在本仓库内打补丁——否则下次同步会冲突。

---

## 四、字体

界面字体为 **MiSans**，官方原版可变字体 `assets/fonts/MiSansVF.ttf` **随仓库分发**（未改一字节），构建期经 `pubspec.yaml` 的 `fonts:` 段打进安装包。

- 版权方：小米科技有限责任公司（Xiaomi Inc.）
- 许可：《MiSans 字体知识产权许可协议》，全文见 `assets/fonts/LICENSE-MiSans.txt`
- 官方下载：<https://hyperos.mi.com/font/zh/download/>
- 溯源：`assets/fonts/FONT-SOURCE.txt`（版本、字节数、sha256、字形数、改动声明）
- 版本：Version 4.009，20,093,424 字节，29,773 字形，wght 轴 150–700（含 330/380）

### 4.1 为什么随仓库分发、且不子集

早期做法是「本机生成子集、字体不入库」，它带来三个问题：子集取决于脚本何时跑、缺字体时静默降级无人察觉、非整数字重档只在装了字体的机器上存在。现在改为**官方原版随仓库分发**：

- 许可第 2 条第 2 款禁止「改编或二次开发」——官方全量原版**未改一字节**：不裁剪字符集、不转 woff2、不改 name 表；
- 许可第 3 款禁止「单独再分发」——字体是应用的内置资源，随应用整体分发，不单独提供下载、不单独售卖、不再许可他人，属第 3 条禁止的「单独分发」之外。

三条行为对照：

| 行为 | 是否触碰协议 |
|---|---|
| 裁剪字符集 / 转格式 / 改 name 表 | 触碰第 2 款「改编」——禁止 |
| 官方原版随应用整体打包分发 | 不触碰——属正常「使用」+ 应用内置资源 |
| 单独把 ttf 拿去下载 / 售卖 / 再许可 | 触碰第 3 款「单独分发」——禁止 |

代价写在明面上：仓库与每个安装包各多约 20 MB。换来的是「谁 clone、在哪台机器构建，看到的字都一样」。

### 4.2 署名（协议第 2 条第 1 款要求的「特别注明」）

软件内两处：

- 关于页的「开源许可」段列出 MiSans 与版权方（`console_sheet.dart`，「字体 · MiSans」一行）；
- 本 THIRD-PARTY.md 的第三方组件表。

再分发**编译产物**（安装包、网页构建结果）时，产物内含字体，属协议允许的「使用 MiSans 字体创作的作品」，可自由分发；但需一并保留本节与版权声明。

### 4.3 生僻字回退（覆盖问题，非加载问题）

随包 MiSans 覆盖常用字（约 2.9 万字），但 CJK 扩展 B 及以后的生僻字不在其中，会落到 `tokens.dart` 的 `ondraFontFallback`（苹方 → 冬青黑 → 微软雅黑 → 思源黑）。同一段可能混排两种字形，属字符覆盖问题，`fonts:` 段解决不了。设置里 `sans/serif/kai` 三档本就显式点名系统字体，不在此约束内。

验收见 `test/font_fallback_test.dart`（字体资产在包内且 >15 MB / 家族名对得上 / 回退链可用）。

---

## 五、图标

`assets/icons/` 下为 36 个 SVG 图标。**已全部核查，来源清晰**。

### 5.1 Lucide（30 个，ISC 许可）

以下图标经逐字节路径比对，与 [Lucide](https://lucide.dev/)（0.577 版几何，
24 画布、2px 描边、圆角端点）完全一致：

`arrow_up` `check` `chevron_down` `chevron_left` `chevron_right` `close`
`download` `expand` `external` `info` `more` `refresh` `search` `send`
`sparkles` `trash`（16 个通用小图标）

`nav_browser` `nav_history` `nav_knowledge` `nav_memory` `nav_newchat`
`nav_plugin` `nav_status` `nav_transfer` `nav_backup` `nav_log_system`
`nav_log_dialog` `nav_log_plugin`（12 个侧栏图标，对应 Lucide 的
globe / history / folder-open / brain / message-square-plus / puzzle /
activity / arrow-left-right / archive-arrow-up / terminal /
message-square / plug）

- 版权方：Lucide Contributors
- 许可证：**ISC**（宽松，与本项目的 MIT 兼容）
- 处理方式：仅把 `currentColor` 改为 `#000000`，运行时靠主题上色；几何未改动
- 项目地址：<https://github.com/lucide-icons/lucide>

### 5.2 本项目自绘（6 个）

| 图标 | 说明 |
|---|---|
| `nav_guide` | 打开的书本，自绘 |
| `edit` | 32 画布实心编辑图标，自绘 |
| `rail_collapse` `rail_toggle` | 19 画布侧栏折叠/展开，自绘（同一几何，互为镜像） |
| `plugin` `dsh.png` | 品牌标记：白底圆角 + 空谷标记 / dsh 内核官方图标 |

品牌标记与自绘图标归星玖工作室所有，随代码许可一并授权。

### 5.3 已移除的历史资源

侧栏早期使用的 22×22 实心图标取自「小米互联服务」的渲染层。这些图形已在
信息架构重构时**全部删除**（见 `lib/design/glyph.dart` 注释），现仓库内
不含任何取自该应用的图形资源。

### 5.4 为什么不用 Morphicons

[Morphicons](https://github.com/guillermolg00/morphicons)（MIT）是**形状变形引擎**，
不是图标库：它只消费 Lucide / Tabler / Heroicons / Iconoir 等图标库的数据，
本身不提供任何图标。本项目只需静态图标，不需要图标之间的形变动画，
因此直接使用 Lucide 的静态 SVG，不引入该引擎及其运行时依赖。

---

## 六、许可证兼容性

本项目采用 **MIT**（宽松许可）。

| 许可证 | 与本项目的兼容性 |
|---|---|
| MIT / BSD / Apache-2.0 / ISC | **兼容**，可直接引入 |
| 专有 / 无许可证 / 自定义限制条款 | **不兼容**，不得引入 |
| GPL-2.0 / GPL-3.0 / LGPL / AGPL / MPL | **不兼容**，不得引入 |

---

## 七、明确没有使用的内容

| 对象 | 权利方 | 说明 |
|---|---|---|
| DeepSeek dsh 内核 | DeepSeek | 以独立命令行进程调用（`npm i -g @deepseek-ai/dsh`），不内嵌、不改写、不随本项目分发 |
| macOS / Windows 系统 UI 资源 | Apple / Microsoft | 仅作设计参照，未使用任何代码、素材、字体或图标 |

---

## 八、再分发要求

使用或再分发本项目时，请一并保留：

1. 本 THIRD-PARTY.md 文件；
2. 根目录的 `LICENSE`（MIT 全文）——本仓库没有 `LICENSES/` 目录；
3. `lib/plugins/cordis/LICENSE`（上游 MIT 声明）；
4. 源文件中已有的版权与许可声明。

---

Ntarstudio（星玖工作室）· <https://www.ntars.cn/>
