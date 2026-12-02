import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/history_import.dart';

/// 历史可导入：真实对话变成性格语料。
///
/// 这一层最容易犯的错是**吃错东西**：把「邀请他吃饭」当系统提示删掉、
/// 把 `[图片]` 占位洗掉、把没时间戳的条目编一个时间。
/// 所以测试的重点在「不吃、不删、不猜」。
void main() {
  const importer = HistoryImporter();

  group('格式识别（看内容不看扩展名）', () {
    test('Telegram JSON', () {
      const content = '{"messages":[{"from":"岚","date":"2026-12-01T10:00:00","text":"早"}]}';
      expect(HistoryFormatDetector.detect(content), HistoryFormat.telegramJson);
    });

    test('裸数组 JSON 也认', () {
      expect(HistoryFormatDetector.detect('[{"from":"a","text":"b"}]'),
          HistoryFormat.telegramJson);
    });

    test('微信两行一组', () {
      const content = '2026-12-01 12:00:00 岚\n早呀\n2026-12-01 12:01:00 他\n早';
      expect(HistoryFormatDetector.detect(content), HistoryFormat.weixinTxt);
    });

    test('QQ 带号码 → qqTxt', () {
      const content = '2026-12-01 12:00:00 岚(12345)\n早呀';
      expect(HistoryFormatDetector.detect(content), HistoryFormat.qqTxt);
    });

    test('CSV（首行是表头）', () {
      expect(HistoryFormatDetector.detect('time,speaker,text\n2026-12-01,岚,早'),
          HistoryFormat.genericCsv);
    });

    test('CSV（没有表头，但每行都是三列）', () {
      expect(HistoryFormatDetector.detect('2026-12-01,岚,早\n2026-12-02,他,嗯'),
          HistoryFormat.genericCsv);
    });

    test('认不出来就是 unknown，不硬猜', () {
      expect(HistoryFormatDetector.detect('随便一段话\n没有任何结构'), HistoryFormat.unknown);
      expect(HistoryFormatDetector.detect(''), HistoryFormat.unknown);
    });
  });

  group('Telegram 解析', () {
    const json = '''
{"messages":[
  {"type":"service","date":"2026-12-01","text":"群名已改"},
  {"from":"岚","date":"2026-12-01T10:00:00","text":"早"},
  {"from":"他","date":"2026-12-01T10:01:00","text":[{"type":"text","text":"刚起"},{"type":"text","text":"你呢"}]},
  {"from":"岚","date":"2026-12-01T10:02:00","text":""},
  {"from":"岚","text":"没有时间的那种"}
]}''';

    test('系统消息被跳过但记数', () {
      final result = importer.parse(json);
      expect(result.skipped.system, 1);
      expect(result.messages.any((m) => m.text == '群名已改'), isFalse);
    });

    test('text 是数组时拼接', () {
      final result = importer.parse(json);
      expect(result.messages.any((m) => m.text == '刚起你呢'), isTrue);
    });

    test('空文本记 empty 不进语料', () {
      final result = importer.parse(json);
      expect(result.skipped.empty, 1);
      expect(result.messages.any((m) => m.text.isEmpty), isFalse);
    });

    test('无时间戳保留 null 并给说明', () {
      final result = importer.parse(json);
      final noTime = result.messages.firstWhere((m) => m.text == '没有时间的那种');
      expect(noTime.time, isNull);
      expect(noTime.hasTime, isFalse);
      expect(result.notes.any((n) => n.contains('没有时间戳')), isTrue);
    });

    test('说话人计数与「谁说得最多」', () {
      final result = importer.parse(json);
      expect(result.speakerCounts['岚'], 2);
      expect(result.speakerCounts['他'], 1);
      expect(result.busiestSpeaker, '岚');
    });

    test('坏 JSON → 空结果 + 说明，不抛', () {
      final result = importer.parse('{不是json');
      expect(result.isEmpty, isTrue);
      expect(result.notes, isNotEmpty);
    });

    test('JSON 里没有 messages → 说明', () {
      final result = importer.parse('{"foo":1}', format: HistoryFormat.telegramJson);
      expect(result.isEmpty, isTrue);
      expect(result.notes.any((n) => n.contains('messages')), isTrue);
    });
  });

  group('微信/QQ 两行一组', () {
    const wechat = '''
2026-12-01 12:00:00 岚
早呀
2026-12-01 12:01:00 他
刚起
2026-12-01 12:02:00 岚
[图片]
2026-12-01 12:03:00 岚
哈哈[图片]笑死
2026-12-01 12:04:00 系统
岚邀请他加入了群聊
''';

    test('时间、说话人、正文都取到', () {
      final result = importer.parse(wechat);
      expect(result.format, HistoryFormat.weixinTxt);
      expect(result.messages.first.speaker, '岚');
      expect(result.messages.first.time, '2026-12-01 12:00:00');
      expect(result.messages.first.text, '早呀');
    });

    test('[图片] 占位保留，句中的也不洗掉', () {
      final result = importer.parse(wechat);
      expect(result.messages.any((m) => m.text == '[图片]'), isTrue);
      expect(result.messages.any((m) => m.text == '哈哈[图片]笑死'), isTrue,
          reason: '删掉占位会改变这句话的节奏');
    });

    test('「邀请…加入了群聊」算系统消息', () {
      final result = importer.parse(wechat);
      expect(result.skipped.system, 1);
    });

    test('「邀请他吃饭」不算系统消息（判定要窄）', () {
      const content = '2026-12-01 12:00:00 岚\n邀请他吃饭吧';
      final result = importer.parse(content);
      expect(result.messages.length, 1);
      expect(result.messages.first.text, '邀请他吃饭吧');
      expect(result.skipped.system, 0);
    });

    test('多行正文归到同一条', () {
      const content = '2026-12-01 12:00:00 岚\n第一行\n第二行\n2026-12-01 12:01:00 他\n嗯';
      final result = importer.parse(content);
      expect(result.messages.length, 2);
      expect(result.messages.first.text, '第一行\n第二行');
    });

    test('QQ 号码从说话人里去掉', () {
      const content = '2026-12-01 12:00:00 岚(12345)\n早';
      final result = importer.parse(content);
      expect(result.messages.first.speaker, '岚');
    });

    test('空正文记 empty', () {
      const content = '2026-12-01 12:00:00 岚\n2026-12-01 12:01:00 他\n嗯';
      final result = importer.parse(content);
      expect(result.skipped.empty, 1);
      expect(result.messages.length, 1);
    });
  });

  group('CSV', () {
    test('表头被跳过，正文里的逗号不被切断', () {
      const csv = 'time,speaker,text\n2026-12-01 12:00,岚,"早呀,今天很冷"\n2026-12-02,他,嗯';
      final result = importer.parse(csv);
      expect(result.messages.length, 2);
      expect(result.messages.first.text, '早呀,今天很冷');
      expect(result.messages.first.time, '2026-12-01 12:00');
    });

    test('没有表头也能读', () {
      const csv = '2026-12-01,岚,早\n2026-12-02,他,嗯';
      final result = importer.parse(csv);
      expect(result.messages.length, 2);
    });

    test('双引号转义', () {
      const csv = 't,s,x\n2026-12-01,岚,"他说""好""了"';
      final result = importer.parse(csv);
      expect(result.messages.first.text, '他说"好"了');
    });

    test('列数不足记 unparsable', () {
      const csv = 't,s,x\n2026-12-01,岚';
      final result = importer.parse(csv);
      expect(result.skipped.unparsable, 1);
      expect(result.messages, isEmpty);
    });
  });

  group('语料构造', () {
    List<ArchivedMessage> chat() => [
          const ArchivedMessage(speaker: '他', text: '今天升职了'),
          const ArchivedMessage(speaker: '岚', text: '嗯'),
          const ArchivedMessage(speaker: '他', text: '请我吃饭？'),
          const ArchivedMessage(speaker: '岚', text: '你请我'),
        ];

    test('只取目标说话人，前后带上下文', () {
      final turns = const CorpusBuilder().build(chat(), speaker: '岚', context: 1);
      expect(turns.length, 2);
      expect(turns.first.line, '嗯');
      expect(turns.first.before, ['今天升职了']);
      expect(turns.first.after, ['请我吃饭？']);
    });

    test('开头的句子没有 before，不报错', () {
      final messages = [const ArchivedMessage(speaker: '岚', text: '第一句')];
      final turns = const CorpusBuilder().build(messages, speaker: '岚');
      expect(turns.single.before, isEmpty);
      expect(turns.single.after, isEmpty);
    });

    test('maxTurns 截断', () {
      final many = List<ArchivedMessage>.generate(
        20,
        (i) => ArchivedMessage(speaker: '岚', text: '第$i句'),
      );
      final turns = const CorpusBuilder().build(many, speaker: '岚', maxTurns: 5);
      expect(turns.length, 5);
    });

    test('渲染带上下文标记（可直接进语料文件）', () {
      final turns = const CorpusBuilder().build(chat(), speaker: '岚', context: 1);
      final rendered = turns.first.render();
      expect(rendered.contains('> 今天升职了'), isTrue);
      expect(rendered.contains('**嗯**'), isTrue);
      expect(rendered.contains('> 请我吃饭？'), isTrue);
    });

    test('少于 50 段如实说样本太少', () {
      const builder = CorpusBuilder();
      final turns = builder.build(chat(), speaker: '岚');
      expect(builder.isEnough(turns), isFalse);
      expect(builder.describeEnough(turns).contains('样本太少'), isTrue);
    });

    test('够 50 段就说够用', () {
      const builder = CorpusBuilder();
      final many = List<ArchivedMessage>.generate(
        CorpusBuilder.minimumTurns,
        (i) => ArchivedMessage(speaker: '岚', text: '第$i句'),
      );
      final turns = builder.build(many, speaker: '岚');
      expect(builder.isEnough(turns), isTrue);
      expect(builder.describeEnough(turns).contains('够用'), isTrue);
    });
  });
}