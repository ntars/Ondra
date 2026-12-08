import 'dart:convert' show utf8;
import 'dart:io';

import 'package:flutter/services.dart';

/// macOS uses the app's native panel channel. Windows uses WinForms.
class DesktopPicker {
  const DesktopPicker._();

  static const _panel = MethodChannel('ondra/file-picker');

  /// Linux 没有免依赖的统一方案，保持 false 并由调用点如实提示。
  static bool get supported => Platform.isMacOS || Platform.isWindows;

  /// 选一个文件。`prompt` 是面板顶部的说明文字。
  static Future<String?> pickFile({required String prompt}) async {
    if (Platform.isWindows) {
      final out = await _runWin([
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
        '\$d = New-Object System.Windows.Forms.OpenFileDialog;',
        '\$d.Title = ${_psLit(prompt)};',
        '\$d.Filter = "全部文件 (*.*)|*.*";',
        'if (\$d.ShowDialog() -eq "OK") { [Console]::Out.Write(\$d.FileName) }',
      ]);
      return out.isEmpty ? null : out.first;
    }
    final out = await _pickMac('file', prompt);
    return out.isEmpty ? null : out.first;
  }

  /// 选多个文件，最多 [limit] 个。
  static Future<List<String>> pickFiles({
    required String prompt,
    int limit = 3,
  }) async {
    if (Platform.isWindows) {
      final out = await _runWin([
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
        '\$d = New-Object System.Windows.Forms.OpenFileDialog;',
        '\$d.Title = ${_psLit(prompt)};',
        '\$d.Multiselect = \$true;',
        '\$d.Filter = "全部文件 (*.*)|*.*";',
        'if (\$d.ShowDialog() -eq "OK") {',
        '  [Console]::Out.Write((\$d.FileNames -join "`n"))',
        '}',
      ]);
      return out.take(limit).toList(growable: false);
    }
    final out = await _pickMac('files', prompt);
    return out.take(limit).toList(growable: false);
  }

  /// 选一个目录。
  static Future<String?> pickDirectory(String prompt) async {
    if (Platform.isWindows) {
      final out = await _runWin([
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
        '\$d = New-Object System.Windows.Forms.FolderBrowserDialog;',
        '\$d.Description = ${_psLit(prompt)};',
        'if (\$d.ShowDialog() -eq "OK") { [Console]::Out.Write(\$d.SelectedPath) }',
      ]);
      return out.isEmpty ? null : out.first;
    }
    final out = await _pickMac('directory', prompt);
    return out.isEmpty ? null : out.first;
  }

  /// 「另存为」：选位置并给一个默认文件名，返回完整目标路径。
  static Future<String?> saveFile({
    required String prompt,
    required String defaultName,
  }) async {
    if (Platform.isWindows) {
      final out = await _runWin([
        'Add-Type -AssemblyName System.Windows.Forms | Out-Null;',
        '\$d = New-Object System.Windows.Forms.SaveFileDialog;',
        '\$d.Title = ${_psLit(prompt)};',
        '\$d.FileName = ${_psLit(defaultName)};',
        '\$d.Filter = "全部文件 (*.*)|*.*";',
        'if (\$d.ShowDialog() -eq "OK") { [Console]::Out.Write(\$d.FileName) }',
      ]);
      return out.isEmpty ? null : out.first;
    }
    final out = await _pickMac('save', prompt, defaultName: defaultName);
    return out.isEmpty ? null : out.first;
  }

  /// PowerShell 命令行参数里不能直接放单引号字面量——外层用双引号包裹
  /// 由 cmd 层转义，这里统一走 -EncodedCommand 太绕；直接把内层引号
  /// 换成 PowerShell 的双引号转义形式。
  static String _psLit(String raw) {
    final escaped = raw.replaceAll('`', '``').replaceAll('"', '`"');
    return '"$escaped"';
  }

  static Future<List<String>> _pickMac(
    String mode,
    String prompt, {
    String? defaultName,
  }) async {
    if (!Platform.isMacOS) return const [];
    try {
      return await _panel.invokeListMethod<String>(mode, {
            'prompt': prompt,
            'defaultName': ?defaultName,
          }) ??
          const [];
    } on PlatformException {
      return const [];
    } on MissingPluginException {
      return const [];
    }
  }

  /// Windows：拼成一段 PowerShell 脚本执行。
  ///
  /// - `-STA`：WinForms 对话框要求单线程单元，缺了直接抛异常；
  /// - `-NoProfile -NonInteractive`：不吃用户配置、绝不挂住等待输入；
  /// - 输出强制 UTF-8（`chcp 65001` 管不到 .NET 的 Console 编码），
  ///   Dart 侧按 utf8 解——否则中文路径在代码页 936 的机器上是乱码。
  static Future<List<String>> _runWin(List<String> scriptLines) async {
    try {
      final script =
          '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; '
                  '${scriptLines.join(' ')}'
              .replaceAll('\n', ' ');
      final r = await Process.run(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-STA', '-Command', script],
        stdoutEncoding: utf8,
        stderrEncoding: utf8,
      );
      if (r.exitCode != 0) return const [];
      return (r.stdout as String)
          .split('\n')
          .map((s) => s.trim())
          .where((s) => s.isNotEmpty)
          .toList(growable: false);
    } catch (_) {
      return const [];
    }
  }
}
