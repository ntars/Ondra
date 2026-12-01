// TEMP-DEMO：README 截图专用的演示数据开关。
//
// 只在 `?demo=1` 时打开，默认关闭；关掉时行为与原来完全一致。
// 用途：Web 构建读不到 `~/.ondra`，为了让每张界面图都有内容可讲，
// 截图时临时注入一份演示数据。截完即撤（见 docs/ 里的说明）。
//
// `?lang=en` 让演示数据本身也出英文，配合英文 README 的截图。

import 'package:flutter/foundation.dart' show kIsWeb;

/// 是否处于演示数据模式：`?demo=1`。
bool get demoMode => kIsWeb && Uri.base.queryParameters['demo'] == '1';

/// 演示数据用哪种语言：`?lang=en` 出英文，其余出中文。
bool get demoEnglish => Uri.base.queryParameters['lang'] == 'en';

/// 按语言挑一句演示文案。
String demoText(String zh, String en) => demoEnglish ? en : zh;

/// 固定的「现在」，让每张图里的相对时间都稳定。
DateTime get demoNow => DateTime(2026, 12, 1, 20, 40);