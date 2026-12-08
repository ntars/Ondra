import '../../../../../app/demo_flag.dart';
import 'backup_model.dart';

/// 浏览器预览里的引擎：不碰文件系统，一律如实说「读不到」。
///
/// 不用假数据把界面撑起来——空态里写着「浏览器预览读不到本机文件」，
/// 用户就知道这不是「没有备份」，而是「这个环境看不到」。两者的区别
/// 决定了他是该去建一份备份，还是该打开桌面版。
class BackupEngine {
  const BackupEngine();

  String get home => '';
  String get root => '';

  Future<BackupOverview> load() async {
    // TEMP-DEMO：`?demo=1` 时给四份演示快照，只为截图。
    if (demoMode) return _demoOverview();
    return BackupOverview.empty.copyWithNote('浏览器预览读不到本机文件系统；桌面版会显示真实快照。');
  }

  Future<BackupSettings> readSettings() async {
    if (demoMode) {
      return BackupSettings(lastAt: demoNow.subtract(const Duration(minutes: 41)));
    }
    return const BackupSettings();
  }

  Future<void> writeSettings(BackupSettings settings) async {}

  Future<BackupOpResult> create({
    BackupTrigger trigger = BackupTrigger.manual,
  }) async =>
      const BackupOpResult(ok: false, message: '浏览器预览不能读写本机备份目录，请在桌面版里备份。');

  Future<BackupOpResult> restore(String id, {bool confirmedSameOwner = false}) async =>
      const BackupOpResult(ok: false, message: '浏览器预览不能还原到本机。');

  Future<BackupOpResult> delete(String id) async =>
      const BackupOpResult(ok: false, message: '浏览器预览不能删除本机快照。');

  Future<BackupOpResult> exportTo(String id, String targetDir) async =>
      const BackupOpResult(ok: false, message: '浏览器预览不能导出到本机。');

  Future<BackupOpResult> importFrom(String sourceDir) async =>
      const BackupOpResult(ok: false, message: '浏览器预览不能从本机导入。');

  Future<BackupOpResult> reveal() async =>
      const BackupOpResult(ok: false, message: '浏览器预览里没有访达。');

  Future<String?> pickDirectory(String prompt) async => null;
}

// ── TEMP-DEMO 开始：演示快照 ────────────────────────────────────────────
const List<List<int>> _snapshotSeeds = [
  // [距今分钟, 触发, 文件数, 原始字节, 新增字节, 新增文件]
  [41, 1, 128, 5242880, 131072, 9],
  [3901, 0, 126, 4980736, 262144, 14],
  [7741, 1, 121, 4702208, 196608, 6],
  [11471, 0, 118, 4456448, 524288, 27],
];

const List<String> _backupFiles = [
  'user/ondra.db', 'user/persona.json', 'user/settings.json',
  'dsh/profiles/ondra/cordis.patch.yml', 'dsh/sessions/s-01/session.v4.jsonl',
  'dsh/sessions/s-03/session.v4.jsonl', 'logs/ondra-code.log', 'avatar.png',
];

BackupOverview _demoOverview() {
  final snapshots = <BackupSnapshot>[];
  for (var i = 0; i < _snapshotSeeds.length; i++) {
    final seed = _snapshotSeeds[i];
    final at = demoNow.subtract(Duration(minutes: seed[0]));
    final files = <BackupFileEntry>[
      for (var f = 0; f < _backupFiles.length; f++)
        BackupFileEntry(
          path: _backupFiles[f],
          size: 40960 + f * 8192,
          hash: (0x9e3779b9 * (f + 1) + i).toRadixString(16).padLeft(16, '0'),
          modified: at.millisecondsSinceEpoch - f * 60000,
        ),
    ];
    snapshots.add(
      BackupSnapshot(
        id: 'demo-${(i + 1).toString().padLeft(2, '0')}',
        createdAt: at,
        trigger: seed[1] == 1
            ? BackupTrigger.auto
            : (i == 0 ? BackupTrigger.manual : BackupTrigger.auto),
        files: files,
        sourceBytes: seed[3],
        newBytes: seed[4],
        newFiles: seed[5],
      ),
    );
  }
  return BackupOverview(
    snapshots: snapshots,
    storedBytes: 5243904,
    sourceBytes: 19380224,
    liveFiles: 128,
    liveBytes: 5242880,
    rootPath: '/Users/yg/.ondra/backups',
    settings: BackupSettings(lastAt: demoNow.subtract(const Duration(minutes: 41))),
  );
}
// ── TEMP-DEMO 结束 ─────────────────────────────────────────────────────

/// Web 上不排班：没有进程常驻，也没有可写的目录。
class BackupScheduler {
  const BackupScheduler(this.engine);

  final BackupEngine engine;

  bool get running => false;

  void start() {}

  void stop() {}

  Future<void> tick() async {}
}

const BackupEngine backupEngine = BackupEngine();
const BackupScheduler backupScheduler = BackupScheduler(backupEngine);