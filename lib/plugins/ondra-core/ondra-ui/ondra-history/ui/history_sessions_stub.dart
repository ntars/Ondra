import '../../../../../app/demo_flag.dart';
import 'history_sessions.dart';

/// Web / 测试环境没有 `dart:io`，读不到本机会话库。
///
/// 返回空列表而不是示例数据：历史对话只有一份真货，在磁盘上。
Future<List<SessionSummary>> readSessions({String? dshHome}) async {
  if (!demoMode) return const [];
  // TEMP-DEMO：`?demo=1` 时给一份演示会话表，只为截图。
  return [
    _session('s-01', '帮我看看记忆链路为什么只存了助手那一行', 14, 2),
    _session('s-02', '把状态面板的空态文案改得更准确一点', 9, 26),
    _session('s-03', '团子今天又把杯子推下去了', 22, 51),
    _session('s-04', '备份的保留份数按 12 还是 24 合适', 7, 74),
    _session('s-05', '空谷的介绍文案，再克制一点', 11, 98),
  ];
}

SessionSummary _session(String id, String title, int messages, int hoursAgo) {
  final english = switch (id) {
    's-01' => 'Why does the memory pipeline only keep the assistant line',
    's-02' => 'Make the status page empty-state copy more accurate',
    's-03' => 'Tangzi knocked the cup off the desk again',
    's-04' => 'Should backup retention be 12 or 24',
    _ => 'The Ondra intro copy, a little more restrained',
  };
  return SessionSummary(
    id: id,
    title: demoText(title, english),
    messages: messages,
    updatedAt: demoNow.subtract(Duration(hours: hoursAgo)),
    cwd: '/Users/yg/Documents/Github/Ondra',
    sourcePath: '/Users/yg/.ondra/dsh/sessions/$id/session.v4.jsonl',
  );
}

String sessionsHome({String? dshHome}) => dshHome ?? '.ondra/dsh';

Future<List<HistoryEntry>> readSessionMessages(
  String sessionId, {
  String? dshHome,
  String? sourcePath,
}) async => const [];