import 'package:flutter/widgets.dart';

import '../../../../../design/dialog.dart';
import 'backup_actions.dart';
import 'backup_model.dart';

Future<BackupOpResult> restoreSnapshotFromPage(
  BuildContext context,
  String id,
) async {
  final result = await backupRestore(id);
  if (!result.needsOwner || !context.mounted) return result;
  final same = await OndraDialog.show<bool>(
    context,
    OndraDialog(
      title: '这两份资料都是你的吗？',
      body: result.message,
      actions: const [
        OndraDialogButton(label: '其他人或不确定，取消', value: false),
        OndraDialogButton(label: '都是我的，保留撤回记录', value: true, filled: true),
      ],
    ),
  );
  if (same != true) return const BackupOpResult.failure('已取消，本机资料保持原样。');
  return restoreBackup(id, confirmedSameOwner: true);
}
