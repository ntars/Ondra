# assets/fonts

这里放随仓库分发的官方原版 MiSans 可变字体 `MiSansVF.ttf`（未改一字节），
构建期由 `pubspec.yaml` 的 `fonts:` 段打进安装包，运行时不从网络加载。

- 为什么不许改：MiSans 许可第 2 条禁止改编 / 二次开发；子集化、转 woff2、
  改 name 表都算改编。要换版本就整份替换官方原版并更新 `FONT-SOURCE.txt`。
- 新增界面文案怎么办：无需动字体——官方全量约 2.9 万字，常用字都在；
  极生僻字（CJK 扩展 B 及以后）走 `ondraFontFallback` 回退链。
- 溯源与许可：见同目录 `FONT-SOURCE.txt` 与 `LICENSE-MiSans.txt`。

唯一真源：路径常量是 `lib/design/tokens.dart` 的 `ondraFontAsset`。
