import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-beichen-api/ui/catalog.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-settings/ui/settings_spec.dart';

/// 设置键的回归测试。
///
/// 起因很具体：一次批量编辑把 `settings_spec.dart` 从中间那一行截到了
/// 列表结尾，memory / voice / privacy / channels / about 的键全被删掉，
/// 打开页面直接红屏（`未声明的设置项`）。这类错误编译期发现不了，
/// 只能靠一条「界面用到的键必须都有声明」的断言守住。
void main() {
  test('设置键唯一，且界面用到的键都有声明', () {
    final keys = ondraSettingSpecs.map((s) => s.key).toList();
    expect(keys.toSet().length, keys.length, reason: '有重复的键');

    // 与各页实际调用的 _specRow 一一对应。改页面时这里要跟着改——
    // 但正是这条对应关系能在键被误删时立刻炸。
    const used = [
      // 通用设置
      // permissions/focusMute 已移除（见 settings_spec 注释）。
      'general.language', 'general.fontFamily', 'general.fontSize',
      'general.launchAtLogin', 'general.preventSleep',
      'general.notify', 'general.notifySound',
      // 人设设定（对话 / 记忆 / 数据 / 语音）
      'dialog.busySend', 'dialog.enterSend', 'dialog.replyLength',
      'dialog.remember', 'dialog.citeMemory', 'dialog.inferPreference',
      'memory.retention', 'memory.autoSummarize',
      'voice.tts', 'voice.timbre', 'voice.rate', 'voice.asrLanguage',
      // 通道接口
      // channels.* 已随 QQ 适配器计划推迟移除（见 settings_spec 注释）。
      // 关于空谷（隐私已并入）
      'privacy.voiceCloud', 'privacy.imageCloud',
      'privacy.screenRead', 'privacy.redactLogs',
      'about.channel',
      // 日志页底部
      'logs.usageDetail',
    ];
    for (final key in used) {
      expect(() => ondraSettingSpec(key), returnsNormally, reason: '$key 没有声明');
    }

    // 反向：声明里不该留下已经没有界面的孤儿项。
    // 「容量上限」与「允许联网」被删掉，正是因为它们没法如实落地
    // （内核不淘汰记忆；没有全局网络总闸）。留着它们没人渲染，
    // 但会让 `_pushAll` 往 `settings.json` 写一个用户看不见的值。
    final declared = keys.toSet();
    for (final gone in [
      'memory.capacity',
      'privacy.online',
      'data.location',
      'privacy.keychain',
    ]) {
      expect(declared.contains(gone), isFalse, reason: '$gone 已删除，不该再声明');
    }
  });

  test('合作 API 预设仍是自带的最小目录结构，不依赖已删除的模型 UI', () {
    expect(beichenPresets, hasLength(1));
    final preset = beichenPresets.single;
    expect(preset.id, 'partner');
    expect(preset.category, BeichenProviderCategory.partner);
    expect(preset.baseUrl, isEmpty, reason: '地址由合作方给，不能写假地址');
    expect(preset.apiKeyEnv, 'PARTNER_API_KEY');
    expect(preset.models.map((m) => m.id), contains('partner-chat'));
    expect(preset.models.first.contextWindow, '128K');
  });
}
