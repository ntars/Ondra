enum PluginValueKind {
  toggle,
  integer,
  choice,
  text,
  time,
  url,
  file,
  directory,
  worldbook,
  secret,
}

class PluginField {
  const PluginField(
    this.key,
    this.label,
    this.initial, {
    this.kind = PluginValueKind.text,
    this.min = 0,
    this.max = 100,
    this.options = const {},
    this.extension,
    this.maxLength = 400,
  });

  const PluginField.flag(String key, String label, bool initial)
    : this(key, label, initial, kind: PluginValueKind.toggle);

  const PluginField.number(
    String key,
    String label,
    int initial,
    int min,
    int max,
  ) : this(
        key,
        label,
        initial,
        kind: PluginValueKind.integer,
        min: min,
        max: max,
      );

  const PluginField.time(String key, String label, String initial)
    : this(key, label, initial, kind: PluginValueKind.time);

  const PluginField.choice(
    String key,
    String label,
    String initial,
    Map<String, String> options,
  ) : this(key, label, initial, kind: PluginValueKind.choice, options: options);

  const PluginField.url(String key, String label, [String initial = ''])
    : this(key, label, initial, kind: PluginValueKind.url);

  const PluginField.secret(String key, String label)
    : this(key, label, '', kind: PluginValueKind.secret);

  final String key;
  final String label;
  final Object initial;
  final PluginValueKind kind;
  final int min;
  final int max;
  final Map<String, String> options;
  final String? extension;
  final int maxLength;

  Object parse(String raw) {
    final value = raw.trim();
    switch (kind) {
      case PluginValueKind.toggle:
        return value == 'true';
      case PluginValueKind.integer:
        final number = int.tryParse(value);
        if (number == null || number < min || number > max) {
          throw FormatException('请填写 $min–$max 之间的整数');
        }
        return number;
      case PluginValueKind.time:
        if (!RegExp(r'^(?:[01]\d|2[0-3]):[0-5]\d$').hasMatch(value)) {
          throw const FormatException('请填写 24 小时制时间，如 23:30');
        }
      case PluginValueKind.url:
        if (value.isEmpty) return value;
        final uri = Uri.tryParse(value);
        if (uri == null ||
            !['http', 'https'].contains(uri.scheme) ||
            uri.host.isEmpty ||
            uri.userInfo.isNotEmpty ||
            uri.hasFragment ||
            uri.hasQuery) {
          throw const FormatException('请填写 HTTP 或 HTTPS 服务地址');
        }
      case PluginValueKind.choice:
        if (!options.containsKey(value)) {
          throw const FormatException('请选择一个可用选项');
        }
      default:
        break;
    }
    if (value.contains(RegExp(r'[\r\n]')) || value.runes.length > maxLength) {
      throw FormatException('请填写不超过 $maxLength 字的单行内容');
    }
    return value;
  }
}

class PluginConfigSpec {
  const PluginConfigSpec(
    this.title,
    this.fields, {
    this.help,
    this.endpointKey,
  });
  final String title;
  final List<PluginField> fields;
  final String? help;
  final String? endpointKey;
}

/// Desktop-facing controls. Engine internals and maintenance knobs stay in the profile.
const pluginConfigCatalog = <String, PluginConfigSpec>{
  'ondra-life-rhythm': PluginConfigSpec('生活作息', [
    PluginField.time('rest-start', '休息开始', '23:30'),
    PluginField.time('rest-end', '休息结束', '07:00'),
    PluginField.number('activity-every-minutes', '活动间隔（分钟）', 45, 10, 180),
  ]),
  'ondra-rhythm': PluginConfigSpec('聊天节奏', [
    PluginField.flag('enable', '分条回复', true),
    PluginField.number('max-messages', '最多分几条', 4, 1, 4),
    PluginField.number('max-chars-per-message', '每条目标字数', 40, 10, 120),
    PluginField.number('chars-per-second', '显示速度', 6, 2, 20),
    PluginField.flag('night-enabled', '深夜放慢气泡显示', true),
    PluginField.time('night-start', '深夜开始', '23:00'),
    PluginField.time('night-end', '深夜结束', '06:00'),
  ], help: '到达条数上限后，剩余文字会并入最后一条。'),
  'ondra-persona-vars': PluginConfigSpec('人格变量', [
    PluginField.number('tone-level', '人格浓度', 50, 0, 100),
    PluginField('user-address', '空谷在对话中怎么称呼你', '', maxLength: 12),
  ]),
  'ondra-worldbook': PluginConfigSpec('世界书', [
    PluginField.flag('enable', '启用世界书', true),
    PluginField(
      'worldbook-file',
      '世界书 JSON',
      'worldbook.json',
      kind: PluginValueKind.worldbook,
    ),
  ], help: '选择 JSON 文件后会复制到空谷的用户目录。'),
  'magpie-llamacpp': PluginConfigSpec('本地模型', [
    PluginField(
      'modelPath',
      'GGUF 模型文件',
      '',
      kind: PluginValueKind.file,
      extension: '.gguf',
    ),
    PluginField('modelDir', '模型目录', '', kind: PluginValueKind.directory),
  ], help: '指定文件后，插件启动时会尝试加载它。需要已安装且通过校验的 llama-server。'),
  'ondra-emotion': PluginConfigSpec('情绪表达', [
    PluginField.flag('enable', '启用情绪表达', true),
    PluginField.choice('express-level', '表达强度', 'subtle', {
      'subtle': '含蓄',
      'open': '外显',
    }),
    PluginField.flag('breath', '允许呼吸感动作', true),
  ], help: '这些选项由情绪插件读取。'),
  'ondra-oral': PluginConfigSpec('口语塑形', [
    PluginField.flag('desktop-enabled', '在对话中使用口语润饰', false),
    PluginField.flag('habit-enabled', '使用口癖', true),
    PluginField.flag('particles-enabled', '使用语气词', true),
    PluginField.flag('incomplete-enabled', '允许未完句', true),
  ], help: '口癖取自当前人设已有的口头禅池。'),
  'ondra-memory-prospective': PluginConfigSpec('承诺与待办', [
    PluginField.number('remind-ahead-hours', '提前提醒（小时）', 24, 0, 240),
    PluginField.number('expire-grace-days', '宽限结束后保留（天）', 3, 0, 90),
  ], help: '这两项决定什么时候进入提醒和过期状态。'),
  'ondra-memory-recall': PluginConfigSpec('记忆召回', [
    PluginField.flag('include-archived', '允许引用已归档记忆', false),
  ]),
  'ondra-tts': PluginConfigSpec('语音合成', [
    PluginField.choice('provider', '语音服务', 'auto', {
      'auto': '自动',
      'gpt-sovits': 'GPT-SoVITS',
      'macos-say': 'macOS 系统语音',
      'windows-sapi': 'Windows 系统语音',
      'edge-tts': 'Edge TTS',
    }),
    PluginField('voice', '发音人 ID', ''),
    PluginField.choice('volume', '音量', 'normal', {'normal': '正常', 'low': '较低'}),
    PluginField.url('gsv-endpoint', 'GPT-SoVITS 地址', 'http://127.0.0.1:9880'),
    PluginField('gsv-ref-audio', 'GPT-SoVITS 参考音频路径', ''),
    PluginField('gsv-prompt-text', '参考音频原文', ''),
  ], help: '应用于语音合成插件。聊天区的系统朗读使用自己的语音通道。'),
  'ondra-asr': PluginConfigSpec(
    '语音识别',
    [
      PluginField.choice('provider', '识别服务', 'local', {
        'local': '本地 Whisper',
        'cloud': '云端',
      }),
      PluginField('model-path', '本地模型文件', '', kind: PluginValueKind.file),
      PluginField.url(
        'cloud-base-url',
        '云端 API 地址',
        'https://api.openai.com/v1',
      ),
      PluginField('cloud-model', '云端模型 ID', 'whisper-1', maxLength: 120),
      PluginField.secret('credential-ref', '云端 API Key'),
    ],
    endpointKey: 'cloud-base-url',
    help: '云端使用仍受空谷的隐私授权控制。',
  ),
  'ondra-vision': PluginConfigSpec(
    '视觉服务',
    [
      PluginField.flag('enable', '启用视觉服务插件', false),
      PluginField.choice('provider', '视觉服务来源', 'ollama', {
        'ollama': '本地 Ollama',
        'openai': 'OpenAI 兼容',
        'qwen': '通义千问',
      }),
      PluginField.url('base-url', '视觉 API 地址'),
      PluginField('model', '视觉模型 ID', '', maxLength: 120),
      PluginField.secret('credential-ref', '视觉 API Key'),
    ],
    endpointKey: 'base-url',
    help: '应用于视觉服务插件。发给聊天模型的图片仍由当前聊天模型理解。',
  ),
  'bot-qq': PluginConfigSpec(
    'QQ 连接',
    [
      PluginField.url('httpBase', 'OneBot HTTP 地址', 'http://127.0.0.1:5700'),
      PluginField('selfId', '机器人 QQ 号', ''),
      PluginField.secret('accessTokenRef', '访问令牌'),
      PluginField.secret('secretRef', '回调签名密钥'),
    ],
    endpointKey: 'httpBase',
    help: '保存后在该插件行启用，并在 OneBot 配置上报。',
  ),
  'bot-wecom': PluginConfigSpec('企业微信连接', [
    PluginField('corpId', '企业 ID', ''),
    PluginField.number('agentId', '应用 ID', 0, 0, 2147483647),
    PluginField.secret('corpSecretRef', '应用 Secret'),
    PluginField.secret('tokenRef', '回调校验 Token'),
  ], help: '保存后在该插件行启用，并完成企业微信回调配置。'),
  'bot-feishu': PluginConfigSpec('飞书连接', [
    PluginField('appId', 'App ID', ''),
    PluginField.secret('appSecretRef', 'App Secret'),
    PluginField.secret('verificationTokenRef', '事件校验 Token'),
    PluginField.secret('encryptKeyRef', '事件加密密钥'),
    PluginField('webhookPath', '事件回调路径', '/feishu/event'),
  ], help: '保存后在该插件行启用，并完成飞书事件订阅。'),
  'bot-dingtalk': PluginConfigSpec('钉钉连接', [
    PluginField('appKey', 'App Key', ''),
    PluginField.secret('appSecretRef', 'App Secret'),
    PluginField('robotCode', '机器人编码', ''),
    PluginField.secret('aesKeyRef', '回调加密密钥'),
    PluginField('webhookPath', '回调路径', '/dingtalk/event'),
  ], help: '保存后在该插件行启用，并完成钉钉回调配置。'),
  'bot-wechat-claw': PluginConfigSpec(
    '微信桥连接',
    [
      PluginField.url('bridgeBase', '本机桥接地址', 'http://127.0.0.1:8848'),
      PluginField.secret('tokenRef', '桥接令牌'),
    ],
    endpointKey: 'bridgeBase',
    help: '保存后在该插件行启用。微信桥接服务须在本机运行。',
  ),
};
