/// 可翻译的 `Text`：**唯一**的界面文字出口。
///
/// ## 为什么要包一层
///
/// 界面里近千条文案是直接写在中文字面量里的（`Text('状态面板')`）。要让
/// 英文版真的显示英文，有两条路：给每一处都改写成 `tr('状态面板')`，或者
/// 让**所有**文字都经过同一个出口——这个文件就是后者。
///
/// 页面文件只需要把 `package:material_ui/material_ui.dart` 的导入改成
/// 带上 `hide Text`，再导入本文件，`Text('…')` 一个字都不用动：
/// `const` 依然成立（本类的构造是 `const`），构建时再查语言包。
///
/// ## 查不到译文就显示原文
///
/// [OndraI18n.tr] 的语义：没有词条返回原文。这里不额外处理——缺译文时
/// 看到中文，是「这句还没翻译」，而不是一片空白。
///
/// ## 为什么订阅语言变化
///
/// `Text` 遍布全树，语言一换要整片更新。逐个页面传 `context` 太脆
/// （`const` 会截断重建，见 `app/i18n.dart` 的长注释），所以这里直接监听
/// 单例：换语言时每个 `Text` 各自重建一次，与页面结构无关。
library;

import 'package:flutter/painting.dart' as fp;
import 'package:material_ui/material_ui.dart' as ui;
import 'package:material_ui/material_ui.dart'
    show BuildContext, InlineSpan, TextAlign, TextDirection, TextHeightBehavior,
        TextOverflow, TextScaler, TextWidthBasis, TextStyle, StrutStyle,
        AnimatedBuilder, Widget;

import '../app/i18n.dart';

/// 与 `material_ui` 的 `Text` 同签名的包装：构建时才查语言包。
class Text extends ui.StatelessWidget {
  /// 一段纯文本。
  const Text(
    this.data, {
    super.key,
    this.style,
    this.strutStyle,
    this.textAlign,
    this.textDirection,
    this.locale,
    this.softWrap,
    this.overflow,
    this.textScaler,
    this.maxLines,
    this.semanticsLabel,
    this.textWidthBasis,
    this.textHeightBehavior,
    this.selectionColor,
  }) : inlineSpan = null;

  /// 富文本：内容已经是一棵树，逐段翻译反而会把样式与译文拆散，
  /// 原样透传（调用方自己决定要不要翻）。
  const Text.rich(
    InlineSpan this.inlineSpan, {
    super.key,
    this.style,
    this.strutStyle,
    this.textAlign,
    this.textDirection,
    this.locale,
    this.softWrap,
    this.overflow,
    this.textScaler,
    this.maxLines,
    this.semanticsLabel,
    this.textWidthBasis,
    this.textHeightBehavior,
    this.selectionColor,
  }) : data = null;

  final String? data;
  final InlineSpan? inlineSpan;
  final TextStyle? style;
  final StrutStyle? strutStyle;
  final TextAlign? textAlign;
  final TextDirection? textDirection;
  final ui.Locale? locale;
  final bool? softWrap;
  final TextOverflow? overflow;
  final TextScaler? textScaler;
  final int? maxLines;
  final String? semanticsLabel;
  final TextWidthBasis? textWidthBasis;
  final TextHeightBehavior? textHeightBehavior;
  final ui.Color? selectionColor;

  @override
  Widget build(BuildContext context) {
    final span = inlineSpan;
    if (span != null) {
      return ui.Text.rich(
        _translated(span),
        style: style,
        strutStyle: strutStyle,
        textAlign: textAlign,
        textDirection: textDirection,
        locale: locale,
        softWrap: softWrap,
        overflow: overflow,
        textScaler: textScaler,
        maxLines: maxLines,
        semanticsLabel: semanticsLabel,
        textWidthBasis: textWidthBasis,
        textHeightBehavior: textHeightBehavior,
        selectionColor: selectionColor,
      );
    }
    final raw = data ?? '';
    if (OndraI18n.instance.isSource) {
      return ui.Text(
        raw,
        style: style,
        strutStyle: strutStyle,
        textAlign: textAlign,
        textDirection: textDirection,
        locale: locale,
        softWrap: softWrap,
        overflow: overflow,
        textScaler: textScaler,
        maxLines: maxLines,
        semanticsLabel: semanticsLabel,
        textWidthBasis: textWidthBasis,
        textHeightBehavior: textHeightBehavior,
        selectionColor: selectionColor,
      );
    }
    return AnimatedBuilder(
      animation: OndraI18n.instance,
      builder: (_, _) => ui.Text(
        OndraI18n.instance.tr(raw),
        style: style,
        strutStyle: strutStyle,
        textAlign: textAlign,
        textDirection: textDirection,
        locale: locale,
        softWrap: softWrap,
        overflow: overflow,
        textScaler: textScaler,
        maxLines: maxLines,
        semanticsLabel: semanticsLabel,
        textWidthBasis: textWidthBasis,
        textHeightBehavior: textHeightBehavior,
        selectionColor: selectionColor,
      ),
    );
  }

  /// 富文本逐段查表：一段里常常是「数字 + 量词」按样式拆开的几段，
  /// 整段透传会让英文版里剩下半句中文。
  InlineSpan _translated(InlineSpan span) {
    if (OndraI18n.instance.isSource) return span;
    if (span is! fp.TextSpan) return span;
    final kids = span.children;
    return fp.TextSpan(
      text: span.text == null ? null : OndraI18n.instance.tr(span.text!),
      style: span.style,
      recognizer: span.recognizer,
      mouseCursor: span.mouseCursor,
      semanticsLabel: span.semanticsLabel,
      children: kids == null ? null : [for (final c in kids) _translated(c)],
    );
  }
}
