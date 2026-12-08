import '../../../../../app/full_export.dart';
import '../../../../../app/demo_flag.dart';
import 'transfer_model.dart';

/// 浏览器预览里的引擎：不碰文件系统，也不碰数据库。
///
/// 这一页在浏览器里**整个功能都不成立**（没有选目录面板、没有本机记忆库），
/// 所以每个动作都如实说「这里做不到」，而不是假装成功——点完导出却什么都没写，
/// 比直接说不支持更糟。
class TransferEngine {
  const TransferEngine({
    String? home,
    DateTime Function()? now,
    bool Function()? dataIsOffline,
    ({String node,String script})? receiptTool,
  });

  Future<RestoreState?> startupRestore() async => null;
  String? get restartMessage => null;
  Future<void> personaConfirmed() async {}
  Future<RestoreState> inspectPending() async => const RestoreState('');
  bool get restorePending => false;
  Future<T> withProfileWriteAccess<T>(Future<T> Function() action) => action();
  void closeProfile() {}
  Future<TransferResult> chooseEdition(String id, RestoreEdition side,{bool? sameOwner}) async =>
      const TransferResult.fail('请在桌面版还原。');
  Future<TransferResult> coordinatedImport(String path,
      Future<TransferResult> Function(Future<TransferResult> Function()) pause) => importPath(path);

  String get home => '';
  String get dataRoot => '';
  String get dbPath => '';

  Future<TransferSnapshot> load() async {
    // TEMP-DEMO：`?demo=1` 时给一份演示读数，只为截图。
    if (demoMode) {
      return TransferSnapshot(
        facts: 12,
        raws: 386,
        links: 18,
        sessions: 5,
        personaPacks: 2,
        archivedFacts: 41,
        dbBytes: 1482752,
        logBytes: 962560,
        snapshotCount: 4,
        snapshotBytes: 5243904,
        lastFactAt: demoNow.subtract(const Duration(minutes: 6)),
      );
    }
    return TransferSnapshot.empty;
  }

  Future<TransferResult> exportMemory(
    String dir,
    TransferFormat format,
  ) async => const TransferResult.fail('浏览器预览不能写本机文件，请在桌面版导出。');

  Future<List<ShareableMemory>> shareableMemories() async => const [];
  Future<TransferResult> exportSharedMemory(
    String dir, TransferFormat format, List<ShareableMemory> selected,
  ) async => const TransferResult.fail('请在桌面版分享记忆。');
  Future<TransferResult> exportPersonalMove(String dir) async =>
      const TransferResult.fail('请在桌面版导出换机资料。');

  Future<TransferResult> exportBundle(String dir) async =>
      const TransferResult.fail('浏览器预览不能写本机文件，请在桌面版导出。');

  Future<TransferResult> exportArchive(String dir) async =>
      const TransferResult.fail('浏览器预览不能写本机文件，请在桌面版导出。');

  Future<TransferResult> importPath(String path) async =>
      const TransferResult.fail('浏览器预览读不到本机文件，请在桌面版导入。');

  Future<String?> pickDirectory(String prompt) async => null;

  Future<String?> pickFile(String prompt, List<String> extensions) async =>
      null;

  Future<TransferResult> reveal(String path) async =>
      const TransferResult.fail('浏览器预览里没有访达。');
}

const TransferEngine transferEngine = TransferEngine();
