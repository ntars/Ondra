/// 文件权限收紧：`644 → 600`。
///
/// ## 为什么这件事必须在写入侧做，而不是靠 umask
///
/// `mkdirSync({mode})` **只对新建目录生效**。已存在的目录不会被改，
/// 新建的文件则完全走 `umask`——默认 022 就是 `644`，同机其它用户可读。
///
/// 已经在 `~/.ondra/` 下实测到 13 个 `644` 文件：`models.json`（含 API key）、
/// `prefs.json`、`browser-sites.json`、以及 `logs/` 下五份日志。
/// 日志里是对话正文，`models.json` 里是密钥——这两类的可读范围不该跟 umask 走。
///
/// ## 为什么不用 `File.create(mode:)`
///
/// Dart 的 `File` 没有 `mode` 参数。POSIX 权限只能通过 `chmod` 设，
/// 所以这里走 `Process.runSync('chmod', ...)`。
///
/// ## 失败时怎么办
///
/// **不抛。** 权限收紧失败（Windows 无 `chmod`、只读卷、容器里没那个二进制）
/// 不该让一次正常的配置保存失败——那会把「安全性没做到」升级成「功能不可用」。
/// 但也不能静默：调用方拿 `bool` 决定要不要记日志。
///
/// Windows 上直接返回 `true`：NTFS 的 ACL 默认就是用户私有，
/// 没有 `644` 这个概念，这里的「失败」没有实际含义。
library;

import 'dart:io';

/// 把 [file] 的权限收紧到 `600`（仅属主可读写）。
///
/// 返回是否成功。文件不存在时返回 `false`——没有东西可收紧。
bool tightenFilePermissions(File file) {
  if (Platform.isWindows) return true;
  try {
    if (!file.existsSync()) return false;
    final result = Process.runSync('chmod', ['600', file.path]);
    return result.exitCode == 0;
  } on ProcessException {
    return false;
  } on FileSystemException {
    return false;
  }
}

/// 把 [dir] 的权限收紧到 `700`（仅属主可进入）。
bool tightenDirPermissions(Directory dir) {
  if (Platform.isWindows) return true;
  try {
    if (!dir.existsSync()) return false;
    final result = Process.runSync('chmod', ['700', dir.path]);
    return result.exitCode == 0;
  } on ProcessException {
    return false;
  } on FileSystemException {
    return false;
  }
}
