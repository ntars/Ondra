import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/full_export.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-transfer/ui/full_restore_io.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-transfer/ui/transfer_engine_io.dart';

void main() {
  test('两个窗口先保留聊天。中断后的两个完整版本可选，换掉外置资料盘时保持暂停', () async {
    final temp = await Directory.systemTemp.createTemp('ondra-full-restore-');
    addTearDown(() => temp.delete(recursive: true));
    final home = '${temp.path}/local';
    final kernel = '${temp.path}/external';
    final source = '${temp.path}/source';
    Future<void> put(String name, String data) async {
      final file = File(name);
      await file.parent.create(recursive: true);
      await file.writeAsString(data, flush: true);
    }

    await put('$home/user/旧.pdf', 'before');
    await put('$home/storages/旧批注', '仅限本机');
    await put('$kernel/sessions/对话', 'oldchat');
    await put('$source/user/新.pdf', 'incoming');
    await put('$source/dsh/sessions/对话', 'newchat');
    await put('$source/ondra-export.json', '{"version":1}');
    final first = FullRestore(home, kernel);
    final second = FullRestore(home, kernel);
    addTearDown(first.close);
    addTearDown(second.close);
    expect(await first.startup(), isNull);
    expect(await second.startup(), isNull);
    var entered = false;
    await expectLater(
      first.exclusive(() async {
        entered = true;
      }),
      throwsFormatException,
    );
    expect(entered, isFalse);
    second.close();
    final id = await first.exclusive(() => first.prepare(source));
    first.close(); // The first process exited after staging and before completing a swap.
    await put('$home/user/旧.pdf', 'partially changed');
    final resumed = FullRestore(home, kernel);
    addTearDown(resumed.close);
    final pending = await resumed.startup();
    expect(pending!.choices, containsAll(RestoreEdition.values));
    await Directory(kernel).rename('$kernel-detached');
    await Directory(kernel).create();
    expect((await resumed.inspect()).choices, isEmpty);
    for (final item in pending.locations) {
      expect(await Directory(item).exists(), isTrue);
    }
    await Directory(kernel).delete();
    await Directory('$kernel-detached').rename(kernel);
    final oldPath = await resumed.exclusive(
      () => resumed.apply(id, RestoreEdition.incoming),
    );
    expect(await File('$home/user/新.pdf').readAsString(), 'incoming');
    expect(await File('$kernel/sessions/对话').readAsString(), 'newchat');
    expect(File('$home/storages/旧批注').existsSync(), isFalse);
    expect(await File('$oldPath/user/旧.pdf').readAsString(), 'before');
    expect(await File('$oldPath/storages/旧批注').readAsString(), '仅限本机');
    expect(await File('$oldPath/dsh/sessions/对话').readAsString(), 'oldchat');
    expect(await resumed.startup(), isNull);
  });

  test('旧编号不决定资料的归属，同一人可带走撤回凭据，另一人的资料保持独立', () async {
    final temp = await Directory.systemTemp.createTemp(
      'ondra-withdrawal-restore-',
    );
    addTearDown(() => temp.delete(recursive: true));
    final source = '${temp.path}/source';
    await Directory('$source/user').create(recursive: true);
    await File('$source/user/新资料.txt').writeAsString('new');
    await File('$source/ondra-export.json').writeAsString('{"version":1}');
    for (final same in [true, false]) {
      final home = '${temp.path}/$same';
      final previous = File('$home/.ondra/user/transfer-withdrawals.json');
      await previous.parent.create(recursive: true);
      final entry = [1, 97, 'a' * 64];
      await previous.writeAsString(
        jsonEncode({
          'version': 1,
          'receipts': [
            [entry],
          ],
        }),
      );
      final engine = TransferEngine(
        home: home,
        receiptTool: (
          node: Platform.environment['ONDRA_TEST_NODE'] ?? 'node',
          script: File(
            'plugin-profile/node_modules/@ondra/cordis-plugin-ondra-memory-core/lib/transfer-withdrawals.js',
          ).absolute.path,
        ),
      );
      final pending = await engine.importPath(source);
      expect(pending.ok, isFalse);
      final state = await engine.inspectPending();
      expect(state.needsOwner, isTrue);
      expect(state.choices, contains(RestoreEdition.old));
      final selected = await engine.chooseEdition(
        state.id!,
        RestoreEdition.incoming,
        sameOwner: same,
      );
      expect(selected.ok, isTrue, reason: selected.message);
      expect(previous.existsSync(), same);
      if (same)
        expect(jsonDecode(await previous.readAsString())['receipts'], [
          [entry],
        ]);
      expect(
        await File('${selected.path}/user/transfer-withdrawals.json').exists(),
        isTrue,
      );
    }
  });
}
