import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'model_warmup_controller.dart';

/// 预热用的默认模型名。
///
/// 与 `plugin-profile/cordis.patch.yml` 里 `llm-magpie.providers.magpie.models[0].id`
/// 一致。但**不依赖它正确**：真实跑之前先问 `/v1/models`，拿不到才退回这个名字
/// （见 [warmUpMagpie]）。
const String magpieDefaultModel = 'group/ntars';

/// 对 Magpie 端点做一次「让模型先加载」的最小请求。
///
/// ## 为什么预热要打 `/v1/models` 再打一次补全
///
/// 本地分支（llama.cpp）的模型是在**第一次推理**时加载进显存的，`/v1/models`
/// 只证明 HTTP 服务活着。所以真正的预热必须有一次 `chat/completions`。
/// 但直接发补全要先知道模型名，而模型名由用户导入的 GGUF 决定——先问一次
/// `/v1/models` 拿真实 id，比在 Dart 侧硬编码一个名字可靠。
///
/// 请求失败交给预热状态机显示，用户仍可在聊天中重试。
Future<ModelWarmupResult> warmUpMagpie(
  ModelWarmupRequest request, {
  Duration timeout = const Duration(seconds: 45),
}) async {
  final started = DateTime.now();
  final client = HttpClient()
    ..connectionTimeout = const Duration(seconds: 5)
    ..idleTimeout = const Duration(seconds: 5);
  try {
    final model = await _probeModel(client, request, timeout) ?? request.model;
    final uri = Uri.parse('${_trimSlash(request.baseUrl)}/chat/completions');
    final httpRequest = await client.postUrl(uri).timeout(timeout);
    httpRequest.headers.contentType = ContentType.json;
    if (request.apiKey != null && request.apiKey!.isNotEmpty) {
      httpRequest.headers.set('Authorization', 'Bearer ${request.apiKey}');
    }
    httpRequest.write(jsonEncode({
      'model': model,
      'messages': [
        {'role': 'user', 'content': '.'},
      ],
      'max_tokens': 1,
      'stream': false,
    }));
    final response = await httpRequest.close().timeout(timeout);
    final body = await response.transform(utf8.decoder).join().timeout(timeout);
    if (response.statusCode == 401 || response.statusCode == 403) {
      throw StateError('模型服务拒绝凭据，请在设置的模型连接中检查密钥。');
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw StateError('模型服务暂不可用（HTTP ${response.statusCode}）。');
    }
    final decoded = jsonDecode(body);
    if (decoded is! Map || decoded['choices'] is! List || (decoded['choices'] as List).isEmpty) {
      throw const FormatException('模型服务没有返回有效的回答。');
    }
    return ModelWarmupResult(DateTime.now().difference(started));
  } finally {
    client.close(force: true);
  }
}

/// 问 `/v1/models` 拿第一个模型 id；拿不到就返回 null（调用方用默认名）。
Future<String?> _probeModel(
  HttpClient client,
  ModelWarmupRequest request,
  Duration timeout,
) async {
  try {
    final uri = Uri.parse('${_trimSlash(request.baseUrl)}/models');
    final httpRequest = await client.getUrl(uri).timeout(timeout);
    if (request.apiKey != null && request.apiKey!.isNotEmpty) {
      httpRequest.headers.set('Authorization', 'Bearer ${request.apiKey}');
    }
    final response = await httpRequest.close().timeout(timeout);
    final body = await response.transform(utf8.decoder).join().timeout(timeout);
    if (response.statusCode < 200 || response.statusCode >= 300) return null;
    final decoded = jsonDecode(body);
    if (decoded is! Map) return null;
    final data = decoded['data'];
    if (data is! List) return null;
    for (final item in data) {
      if (item is Map && item['id'] is String && (item['id'] as String).trim().isNotEmpty) {
        return (item['id'] as String).trim();
      }
    }
    return null;
  } on Object {
    return null;
  }
}

String _trimSlash(String url) => url.endsWith('/') ? url.substring(0, url.length - 1) : url;
