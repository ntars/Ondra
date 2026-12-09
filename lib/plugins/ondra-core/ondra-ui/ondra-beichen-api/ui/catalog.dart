/// 合作 API 的预设目录。
///
/// **换合作方只改这一个文件**（或对应插件的配置）：地址、密钥变量名、模型目录
/// 都在这里。P1 起旧模型 UI 已拆除，这里保留自带的极简结构，让目录数据仍可读、
/// 可被配置工具消费，而不再借 `ondra-settings` 的模型类型（那些类型随 UI 一起删了）。
///
/// 地址已指定北辰（见下方 `baseUrl`，含 `/v1`；按官网域名推定，落地前以合作方后台
/// 「API 地址」为准）。`models` 仍留空：等合作方给正式模型 id，空时进编辑器补，不写假 id。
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
    baseUrl: 'https://api.beichenapi.com/v1', // 待合作方确认
    apiKeyEnv: 'BEICHEN_API_KEY',
    // models 留空：待合作方给正式模型 id；空数组时「添加预设」自动进编辑器补，
    // 不写假 id（如 gpt-4o），否则用户以为开箱能用、配完才发现 404。
    models: [],
    note: '已指定北辰；换合作方时改 catalog.dart 与插件配置两处，字段一一对应',
  ),
];
