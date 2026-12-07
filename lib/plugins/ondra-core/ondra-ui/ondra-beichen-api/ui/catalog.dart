/// 合作 API 的预设目录。
///
/// **换合作方只改这一个文件**（或对应插件的配置）：地址、密钥变量名、模型目录
/// 都在这里。P1 起旧模型 UI 已拆除，这里保留自带的极简结构，让目录数据仍可读、
/// 可被配置工具消费，而不再借 `ondra-settings` 的模型类型（那些类型随 UI 一起删了）。
///
/// 地址刻意留空：合作方给的地址各不相同，写一个假的反而会让人以为能用。
/// 添加后会自动进编辑器，请先填地址。
enum BeichenProviderCategory { partner }

class BeichenModelPreset {
  const BeichenModelPreset(
    this.id, {
    required this.contextWindow,
    required this.maxTokens,
  });

  final String id;
  final String contextWindow;
  final String maxTokens;
}

class BeichenProviderPreset {
  const BeichenProviderPreset({
    required this.id,
    required this.name,
    required this.category,
    required this.baseUrl,
    required this.apiKeyEnv,
    required this.models,
    required this.note,
  });

  final String id;
  final String name;
  final BeichenProviderCategory category;
  final String baseUrl;
  final String apiKeyEnv;
  final List<BeichenModelPreset> models;
  final String note;
}

const List<BeichenProviderPreset> beichenPresets = [
  BeichenProviderPreset(
    id: 'partner',
    name: '合作 API',
    category: BeichenProviderCategory.partner,
    baseUrl: '',
    apiKeyEnv: 'PARTNER_API_KEY',
    models: [
      BeichenModelPreset('partner-chat', contextWindow: '128K', maxTokens: '8K'),
      BeichenModelPreset(
        'partner-reasoner',
        contextWindow: '128K',
        maxTokens: '32K',
      ),
    ],
    note: '地址与模型名按合作方给的目录填；换一家改这个文件即可',
  ),
];
