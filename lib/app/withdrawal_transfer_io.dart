import 'dart:convert';
import 'dart:io';

import 'bundled_runtime.dart';

Future<int> transferWithdrawals(
  String oldUser, {
  String? incomingUser,
  ({String node, String script})? receiptTool,
}) async {
  if (![
    'ondra.db',
    'jsonl-store/memory_tombstone.jsonl',
    'transfer-withdrawals.json',
  ].any((key) => File('$oldUser/$key').existsSync())) {
    return 0;
  }
  final runtime = ondraBundledRuntime;
  final tool =
      receiptTool ??
      (runtime == null
          ? null
          : (
              node: runtime.nodePath,
              script:
                  '${runtime.profileDir}/node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/transfer-withdrawals.js',
            ));
  if (tool == null) throw StateError('无法启动随包内核核对撤回记录。');
  final result = await Process.run(
    tool.node,
    [
      tool.script,
      incomingUser == null ? 'inspect' : 'merge',
      oldUser,
      ?incomingUser,
    ],
    stdoutEncoding: utf8,
    stderrEncoding: utf8,
  );
  if (result.exitCode != 0) {
    throw StateError('无法核实旧资料的撤回记录，请保留两份资料。${result.stderr}');
  }
  return (jsonDecode(result.stdout as String) as Map)['count'] as int;
}
