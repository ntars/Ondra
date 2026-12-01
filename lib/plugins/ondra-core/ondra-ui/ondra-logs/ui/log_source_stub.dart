import '../../../../../app/demo_flag.dart';
import 'log_types.dart';

/// 浏览器里没有文件系统，读不到 `~/.ondra/logs`。
///
/// 返回空表即可：日志页的空态本来就写着「没有匹配的日志」，
/// 在预览环境里看到空列表是正确结果，不是故障。
Future<List<LogEntry>> loadLogEntries(
  LogKind kind, {
  int maxLines = 200,
}) async {
  // TEMP-DEMO：`?demo=1` 时给一份演示日志，只为截图。
  if (demoMode) return _demoEntries(kind);
  return const [];
}

// ── TEMP-DEMO 开始：演示日志 ────────────────────────────────────────────
List<LogEntry> _demoEntries(LogKind kind) {
  final zh = !demoEnglish;
  switch (kind) {
    case LogKind.dialog:
      return [
        LogEntry(
          time: '20:39:12',
          title: zh ? '收到一轮：2 行' : 'Turn received: 2 lines',
          detail: zh ? '会话 s-01 · 采集窗口 300 条' : 'Session s-01 · window 300 entries',
        ),
        LogEntry(
          time: '20:39:14',
          title: zh ? '提炼返回：ok=true written=3 路径=propose+settle' : 'Extraction: ok=true written=3 path=propose+settle',
          level: LogLevel.info,
          tag: zh ? '思考' : 'thinking',
        ),
        LogEntry(
          time: '20:39:14',
          title: zh ? '沉成事实：余哥喜欢克制、留白多的设计。' : 'Settled fact: YG prefers restrained design with whitespace.',
          tag: zh ? '工具' : 'tool',
        ),
        LogEntry(
          time: '20:39:15',
          title: zh ? '上下文装配：5 段，1860 tokens，预算 18%' : 'Context assembled: 5 parts, 1860 tokens, 18% budget',
        ),
        LogEntry(
          time: '20:39:31',
          title: zh ? '首块到达 1.2s，块间隔 96ms' : 'First chunk 1.2s, chunk gap 96ms',
        ),
        LogEntry(
          time: '20:40:02',
          title: zh ? '回复完成：312 字，命中缓存 42%' : 'Reply done: 312 chars, cache hit 42%',
          tag: zh ? '回复' : 'reply',
        ),
        LogEntry(
          time: '20:40:03',
          title: zh ? '情绪落定：平静（愉悦 0.42 / 唤醒 0.35）' : 'Emotion settled: calm (valence 0.42 / arousal 0.35)',
        ),
      ];
    case LogKind.plugin:
      return [
        LogEntry(
          time: '20:39:10',
          title: zh ? 'memory-intake.ingest → ok（2 行）' : 'memory-intake.ingest → ok (2 lines)',
          level: LogLevel.info,
          tag: 'memory-intake',
        ),
        LogEntry(
          time: '20:39:13',
          title: zh ? 'llm-gateway.chat → 200，1860 tokens' : 'llm-gateway.chat → 200, 1860 tokens',
          tag: 'llm-gateway',
        ),
        LogEntry(
          time: '20:39:14',
          title: zh ? 'memory-extract.propose → 3 条候选' : 'memory-extract.propose → 3 candidates',
          tag: 'memory-extract',
        ),
        LogEntry(
          time: '20:39:20',
          title: zh ? 'proactive-quota.check → 今日 4/12 次' : 'proactive-quota.check → 4/12 today',
          tag: 'proactive-quota',
        ),
        LogEntry(
          time: '20:39:44',
          title: zh ? 'store-sqlite.write → 12ms（wal）' : 'store-sqlite.write → 12ms (wal)',
          tag: 'store-sqlite',
        ),
        LogEntry(
          time: '20:40:01',
          title: zh ? 'tts.speak → 跳过：本轮字数 312 > 上限 120' : 'tts.speak → skipped: 312 chars > limit 120',
          level: LogLevel.warn,
          tag: 'tts',
        ),
        LogEntry(
          time: '20:40:05',
          title: zh ? 'backup.schedule → 下一次 21:20' : 'backup.schedule → next at 21:20',
          tag: 'backup',
        ),
      ];
    case LogKind.system:
      return [
        LogEntry(
          time: '20:35:02',
          title: zh ? '内核启动：profile ondra，18 个插件就绪' : 'Kernel boot: profile ondra, 18 plugins ready',
        ),
        LogEntry(
          time: '20:35:03',
          title: zh ? '内存库打开：journal=wal，FTS5 可用' : 'Store opened: journal=wal, FTS5 available',
        ),
        LogEntry(
          time: '20:35:04',
          title: zh ? '模型网关就绪：来源 1 条（ondra-ui-current 可用）' : 'Model gateway ready: 1 source (ondra-ui-current available)',
        ),
        LogEntry(
          time: '20:35:06',
          title: zh ? '启动自检通过：没有降级项' : 'Boot self-check passed: nothing degraded',
        ),
        LogEntry(
          time: '20:38:51',
          title: zh ? '窗口尺寸恢复：1440×900 @2x' : 'Window geometry restored: 1440×900 @2x',
        ),
        LogEntry(
          time: '20:40:01',
          title: zh ? 'TTS 通道跳过一轮：文本超长' : 'TTS skipped one turn: text too long',
          level: LogLevel.warn,
        ),
        LogEntry(
          time: '20:40:05',
          title: zh ? '自动备份排队：21:20 触发' : 'Auto backup queued: fires at 21:20',
        ),
      ];
  }
}
// ── TEMP-DEMO 结束 ─────────────────────────────────────────────────────