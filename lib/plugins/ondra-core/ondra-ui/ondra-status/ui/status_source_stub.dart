import '../../../../../app/demo_flag.dart';
import 'status_types.dart';

/// 浏览器预览里的读数：一律返回空。
///
/// 「浏览器里看不到本机文件」是**环境事实**，不是「空谷现在很空」。
/// 两者的区别决定用户是去聊两句，还是去打开桌面版，所以这句必须说出来。
Future<StatusSnapshot> loadStatus({
  DateTime Function()? now,
  String? home,
}) async {
  // TEMP-DEMO：`?demo=1` 时填一份演示读数，只为截图。
  if (demoMode) return _demoStatus();
  return const StatusSnapshot(
    facts: 0,
    raws: 0,
    links: 0,
    archived: 0,
    rawsLastDay: 0,
    sessions: 0,
    plugins: 0,
    dbBytes: 0,
    backupCount: 0,
    backupBytes: 0,
    sources: [
      StatusSource(label: '对话流', detail: '你说过的话与她的回答', count: 0),
      StatusSource(label: '插件事件', detail: '插件调用与返回', count: 0),
      StatusSource(label: '系统事件', detail: '宿主与运行状态', count: 0),
    ],
    metrics: [],
    note: '浏览器预览读不到本机数据库与日志；桌面版会显示真实读数。',
  );
}

// ── TEMP-DEMO 开始：演示读数 ────────────────────────────────────────────
StatusSnapshot _demoStatus() => StatusSnapshot(
  facts: 12,
  raws: 386,
  links: 18,
  archived: 41,
  rawsLastDay: 24,
  sessions: 5,
  plugins: 18,
  dbBytes: 1482752,
  backupCount: 4,
  backupBytes: 5243904,
  sources: [
    StatusSource(
      label: demoText('对话流', 'Conversation'),
      detail: demoText('你说过的话与她的回答', 'What you said, and what she answered'),
      count: 386,
      lastAt: demoNow.subtract(const Duration(minutes: 6)),
      online: true,
    ),
    StatusSource(
      label: demoText('插件事件', 'Plugin events'),
      detail: demoText('插件调用与返回', 'Plugin calls and returns'),
      count: 1240,
      lastAt: demoNow.subtract(const Duration(minutes: 2)),
      online: true,
    ),
    StatusSource(
      label: demoText('系统事件', 'System events'),
      detail: demoText('宿主与运行状态', 'Host and runtime state'),
      count: 318,
      lastAt: demoNow.subtract(const Duration(minutes: 1)),
      online: true,
    ),
  ],
  metrics: [
    MetricReading(
      label: demoText('记忆沉淀', 'Memory settled'),
      hint: demoText('386 条原文里沉成 12 条事实', '12 facts settled out of 386 raw lines'),
      value: '3%',
      ratio: 0.03,
    ),
    MetricReading(
      label: demoText('情绪强度', 'Emotion intensity'),
      hint: demoText('平静，偏暖', 'Calm, slightly warm'),
      value: '0.35',
      ratio: 0.35,
    ),
    MetricReading(
      label: demoText('上下文预算', 'Context budget'),
      hint: demoText('这一轮装进 18%，还剩 82%', 'This turn used 18%, 82% left'),
      value: '18%',
      ratio: 0.18,
    ),
    MetricReading(
      label: demoText('备份新鲜度', 'Backup freshness'),
      hint: demoText('最近一份在 41 分钟前', 'Newest one 41 minutes ago'),
      value: '41 分钟',
      ratio: 0.34,
    ),
  ],
  emotion: EmotionReading(
    label: demoText('平静', 'calm'),
    pleasure: 0.58,
    arousal: 0.35,
    dominance: 0.52,
    mood: 0.54,
    energy: 61,
    tension: 0.12,
    at: demoNow.subtract(const Duration(minutes: 6)),
  ),
  kernelOnline: true,
  kernelDetail: demoText('内核在位，模型 group/ntars', 'Kernel ready, model group/ntars'),
  bootIssues: const [],
  bootWarnings: 0,
  bootErrors: 0,
);
// ── TEMP-DEMO 结束 ─────────────────────────────────────────────────────