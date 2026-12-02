import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-channel/ui/channel_routing.dart';

/// 外部通道：官方优先的选择 + CQ 码转义。
///
/// 两件事都必须测死：
/// 1. **同平台有官方通道时，绝不选第三方桥**——这不是偏好，是「封谁的号」的问题；
/// 2. **CQ 码四个转义字符**——转错就把消息切坏，而错法很隐蔽（`&amp;#91;` 这种双重转义）。
void main() {
  group('官方优先', () {
    test('有官方也有桥 → 选官方，不标记兜底', () {
      final router = ChannelRouter(const [
        ChannelAdapterInfo(id: 'onebot', platform: ChannelPlatform.qq, official: false, priority: -100),
        ChannelAdapterInfo(id: 'qq-official', platform: ChannelPlatform.qq, official: true, priority: 10),
      ]);
      final choice = router.choose(ChannelPlatform.qq);
      expect(choice.adapter!.id, 'qq-official');
      expect(choice.usedFallback, isFalse,
          reason: '第三方桥 priority 更小也不能抢——官方性是硬条件');
    });

    test('只有桥 → 选桥，并标记兜底（UI 要提示）', () {
      final router = ChannelRouter(const [
        ChannelAdapterInfo(id: 'onebot', platform: ChannelPlatform.qq, official: false),
      ]);
      final choice = router.choose(ChannelPlatform.qq);
      expect(choice.adapter!.id, 'onebot');
      expect(choice.usedFallback, isTrue);
    });

    test('两个官方 → 按 priority，不按注册顺序', () {
      final router = ChannelRouter(const [
        ChannelAdapterInfo(id: 'zzz-late', platform: ChannelPlatform.feishu, official: true, priority: 20),
        ChannelAdapterInfo(id: 'aaa-first', platform: ChannelPlatform.feishu, official: true, priority: 5),
      ]);
      expect(router.choose(ChannelPlatform.feishu).adapter!.id, 'aaa-first');
    });

    test('同 priority → 按 id 字典序（只为确定性）', () {
      final a = ChannelRouter(const [
        ChannelAdapterInfo(id: 'b-adapter', platform: ChannelPlatform.mail, official: true),
        ChannelAdapterInfo(id: 'a-adapter', platform: ChannelPlatform.mail, official: true),
      ]);
      final b = ChannelRouter(const [
        ChannelAdapterInfo(id: 'a-adapter', platform: ChannelPlatform.mail, official: true),
        ChannelAdapterInfo(id: 'b-adapter', platform: ChannelPlatform.mail, official: true),
      ]);
      expect(a.choose(ChannelPlatform.mail).adapter!.id,
          b.choose(ChannelPlatform.mail).adapter!.id,
          reason: '注册顺序变了，选择结果不该变');
    });

    test('没有适配器 → none，不是抛异常', () {
      final router = ChannelRouter();
      final choice = router.choose(ChannelPlatform.qq);
      expect(choice.hasAdapter, isFalse);
      expect(choice.usedFallback, isFalse);
    });

    test('平台之间互不干扰', () {
      final router = ChannelRouter(const [
        ChannelAdapterInfo(id: 'mail-smtp', platform: ChannelPlatform.mail, official: true),
      ]);
      expect(router.choose(ChannelPlatform.mail).adapter!.id, 'mail-smtp');
      expect(router.choose(ChannelPlatform.qq).hasAdapter, isFalse);
    });

    test('chooseAll 覆盖每个平台', () {
      final router = ChannelRouter(const [
        ChannelAdapterInfo(id: 'onebot', platform: ChannelPlatform.qq, official: false),
      ]);
      final all = router.chooseAll();
      expect(all.length, ChannelPlatform.values.length);
      expect(all[ChannelPlatform.qq]!.usedFallback, isTrue);
      expect(all[ChannelPlatform.feishu]!.hasAdapter, isFalse);
    });
  });

  group('CQ 码转义', () {
    test('参数值四个字符都转', () {
      expect(CQCode.escapeParam('a&b'), 'a&amp;b');
      expect(CQCode.escapeParam('a[b'), 'a&#91;b');
      expect(CQCode.escapeParam('a]b'), 'a&#93;b');
      expect(CQCode.escapeParam('a,b'), 'a&#44;b');
    });

    test('文本段只转三个（逗号在文本里是普通字符）', () {
      expect(CQCode.escapeText('a,b'), 'a,b');
      expect(CQCode.escapeText('a&b[c]'), 'a&amp;b&#91;c&#93;');
    });

    test('& 必须最先替换，否则双重转义', () {
      final once = CQCode.escapeParam('a[b');
      expect(once, 'a&#91;b');
      expect(once.contains('&amp;'), isFalse, reason: '替换出的 & 不能被再转义一次');
    });

    test('反转义顺序：先实体后 &amp;', () {
      expect(CQCode.unescape('a&#44;b'), 'a,b');
      expect(CQCode.unescape('a&amp;#44;b'), 'a&#44;b',
          reason: '原文里就是字面量 &#44;，不该被还原成逗号');
    });

    test('往返一致（含四个特殊字符）', () {
      const raw = 'a&b[c]d,e';
      expect(CQCode.unescape(CQCode.escapeParam(raw)), raw);
      expect(CQCode.unescape(CQCode.escapeText(raw)), raw);
    });
  });

  group('CQ 码解析', () {
    test('纯文本', () {
      final segs = CQCode.parse('你好');
      expect(segs.length, 1);
      expect((segs.single as OneBotText).text, '你好');
    });

    test('at 段 + 文本', () {
      final segs = CQCode.parse('[CQ:at,qq=123] 你好');
      expect(segs.length, 2);
      final at = segs.first as OneBotStructured;
      expect(at.type, 'at');
      expect(at.params['qq'], '123');
      expect((segs.last as OneBotText).text, ' 你好');
    });

    test('多参数段保持顺序', () {
      final segs = CQCode.parse('[CQ:image,file=a.jpg,subType=1,url=https://x/y]');
      final img = segs.single as OneBotStructured;
      expect(img.params.keys.toList(), ['file', 'subType', 'url']);
    });

    test('普通方括号不是 CQ 码（[笑] 不该被吃）', () {
      final segs = CQCode.parse('[笑] 真的好笑');
      expect(segs.length, 1);
      expect((segs.single as OneBotText).text, '[笑] 真的好笑');
    });

    test('未知段类型保留，不丢内容', () {
      final segs = CQCode.parse('[CQ:newthing,a=1]');
      final seg = segs.single as OneBotStructured;
      expect(seg.type, 'newthing');
      expect(seg.params['a'], '1');
    });

    test('语法错误整段当文本（可诊断，不静默吞掉）', () {
      final segs = CQCode.parse('[CQ:]');
      expect(segs.single, isA<OneBotText>());
      expect((segs.single as OneBotText).text, '[CQ:]');
    });

    test('缺等号判为语法错误', () {
      final segs = CQCode.parse('[CQ:at,qq]');
      expect((segs.single as OneBotText).text, '[CQ:at,qq]');
    });

    test('没有闭合的 [ 当文本，不猜', () {
      final segs = CQCode.parse('[CQ:at,qq=1');
      expect((segs.single as OneBotText).text, '[CQ:at,qq=1');
    });

    test('解析后再编码回到等价形态', () {
      const original = '[CQ:at,qq=123] 你好';
      final segs = CQCode.parse(original);
      expect(segs.map((s) => s.encode()).join(), original);
    });

    test('转义过的文本段往返一致', () {
      const original = 'a&b&#91;c&#93;';
      final segs = CQCode.parse(original);
      final text = (segs.single as OneBotText).text;
      expect(text, 'a&b[c]', reason: '入站要还原成人能读的文本');
      // 再编码回去时 & 与 [ ] 都会被转义，形态与原文等价
      expect(CQCode.parse(text).single.encode(), CQCode.escapeText(text));
    });

    test('参数值里的逗号不被切分', () {
      final segs = CQCode.parse('[CQ:image,file=a&#44;b.jpg]');
      final img = segs.single as OneBotStructured;
      expect(img.params['file'], 'a,b.jpg');
    });

    test('空串 → 空列表', () {
      expect(CQCode.parse(''), isEmpty);
    });
  });
}