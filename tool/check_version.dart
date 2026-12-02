// 版本一致性命令（手册 D-12 / 检查单「check_version.dart」）。
//
// pubspec 的 `version: X+Y` 与 lib/app/version.dart 的 `ondraVersion = 'X'`
// 必须同主版本；注释里引用的构建号也不能停留在旧值（曾经 +1 → +23 漏改）。
// 只读、不自动修正：版本号是需要人决定的东西。
//
// **必须用 `exit(1)` 而不是 `return 1`**：`main()` 的返回值在本项目的 Dart 版本下
// 不会成为进程退出码——2026-12-02 改版本到 1.0.0 时发现，脚本打印了
// `FAIL version.dart 注释里的版本串过期`，`$?` 却是 0。也就是说**这道门禁从建立起
// 就没有拦住过任何一次 CI**。CI 只看退出码，看不见 stderr 里的 FAIL。
import 'dart:io';

final _pubspecVersion = RegExp(r'^version:\s*(.+?)\s*$', multiLine: true);
final _constVersion = RegExp(r"const\s+String\s+ondraVersion\s*=\s*'([^']+)'");

int main() {
  final root = Directory.current.path;
  final pubspec = File('$root/pubspec.yaml');
  final source = File('$root/lib/app/version.dart');
  if (!pubspec.existsSync() || !source.existsSync()) {
    stderr.writeln('FAIL 缺少 pubspec.yaml 或 lib/app/version.dart');
    exit(1);
  }
  final pubMatch = _pubspecVersion.firstMatch(pubspec.readAsStringSync());
  final srcMatch = _constVersion.firstMatch(source.readAsStringSync());
  if (pubMatch == null || srcMatch == null) {
    stderr.writeln('FAIL 没找到版本声明（pubspec 或 ondraVersion）');
    exit(1);
  }
  final full = pubMatch.group(1)!;
  final base = full.split('+').first;
  final build = full.contains('+') ? full.split('+').last : '';
  final declared = srcMatch.group(1)!;
  if (base != declared) {
    stderr.writeln('FAIL 主版本不一致：pubspec=$base / ondraVersion=$declared');
    exit(1);
  }
  final text = source.readAsStringSync();
  final stale = RegExp(r'`version: ([^`]+)`').allMatches(text).map((m) => m.group(1)!).where((v) => v != full).toList();
  if (stale.isNotEmpty) {
    stderr.writeln('FAIL version.dart 注释里的版本串过期：$stale（应为 $full）');
    exit(1);
  }
  stdout.writeln('OK 版本一致：$full（构建号 $build，ondraVersion=$declared）');
  return 0;
}
