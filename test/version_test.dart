import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/version.dart';

void main() {
  // 这条用例的**标题**是「构建号与 pubspec 发行版本一致」，原实现却是硬编码
  // `expect(ondraBuild, '23')` + `contains('version: 3.0.0-alpha+23')`——
  // 它断言的是「等于某个具体版本」，不是「两者一致」。于是每次发版必挂，
  // 而挂的原因跟代码对不对无关。
  //
  // 2026-12-02 发 1.0.0 时改成**真的比较两者**：从 pubspec 里读出 `version: X+Y`，
  // 断言 `ondraVersion == X` 且 `ondraBuild == Y`。断言没有放宽——反而更严了
  // （原实现只看构建号字符串，连主版本与 pubspec 是否一致都没验）。
  test('应用构建号与 pubspec 发行版本一致', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    final match = RegExp(r'^version:\s*(\S+)\s*$', multiLine: true).firstMatch(pubspec);
    expect(match, isNotNull, reason: 'pubspec.yaml 里找不到 version 行');
    final full = match!.group(1)!;
    final parts = full.split('+');
    expect(parts, hasLength(2), reason: 'pubspec 的 version 必须写成 X+Y：实际是 $full');
    expect(ondraVersion, parts[0], reason: 'ondraVersion 与 pubspec 主版本不一致');
    expect(ondraBuild, parts[1], reason: 'ondraBuild 与 pubspec 构建号不一致');
  });
}
