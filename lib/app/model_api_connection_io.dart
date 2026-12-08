import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';

import 'home_dir.dart';
import 'keychain.dart';

/// A DSH launch patch. Only the credential reference is stored alongside the URL.
class ModelApiConnection {
  const ModelApiConnection._(this.baseUrl, this.modelId);

  static const provider = 'magpie-user-api';
  final String baseUrl;
  final String modelId;

  factory ModelApiConnection(String address, String model) {
    final uri = Uri.tryParse(address.trim());
    if (uri == null ||
        !{'http', 'https'}.contains(uri.scheme) ||
        uri.host.isEmpty ||
        uri.userInfo.isNotEmpty ||
        uri.hasQuery ||
        uri.hasFragment) {
      throw const FormatException('请填写完整的 HTTP 或 HTTPS API 基础地址。');
    }
    if (model.trim().isEmpty) throw const FormatException('请填写服务商提供的模型 ID。');
    return ModelApiConnection._(
      uri.toString().replaceFirst(RegExp(r'/+$'), ''),
      model.trim(),
    );
  }

  String get credentialRef =>
      'ONDRA_MODEL_API_${sha256.convert(utf8.encode(baseUrl)).toString().toUpperCase()}';

  static File patchFile([String? dshHome]) {
    final root =
        dshHome ??
        Platform.environment['ONDRA_DSH_HOME'] ??
        '$ondraUserHome/.ondra/dsh';
    return File('$root/magpie-user-api.patch.yml');
  }

  static ModelApiConnection? load([String? dshHome]) {
    final file = patchFile(dshHome);
    if (!file.existsSync()) return null;
    final entry = (jsonDecode(file.readAsStringSync()) as List).first;
    final route = entry['config']['providers'][provider];
    return ModelApiConnection(
      route['baseURL'] as String,
      route['models'][0]['id'] as String,
    );
  }

  Future<void> save(String key, {String? dshHome}) async {
    final previousKey = await Keychain.read(credentialRef);
    final token = key.trim();
    if (token.contains(RegExp(r'[\r\n]'))) {
      throw const FormatException('API Key 应为单行。');
    }
    if (token.isEmpty && (previousKey == null || previousKey.isEmpty)) {
      throw const FormatException('请填写这个 API 地址对应的 API Key。');
    }
    final file = patchFile(dshHome);
    file.parent.createSync(recursive: true);
    final stage = file.parent.createTempSync('.model-api-');
    final tmp = File('${stage.path}/patch');
    try {
      tmp.writeAsStringSync(
        jsonEncode([
          {
            'id': 'llm-magpie',
            'name': '@deepseek-ai/dsh-llm-pi-ai',
            'config': {
              'providers': {
                provider: {
                  'displayName': '自定义模型 API',
                  'api': 'openai-completions',
                  'baseURL': baseUrl,
                  'apiKeyEnv': credentialRef,
                  'defaultContextWindow': 32768,
                  'defaultMaxTokens': 4096,
                  'models': [
                    {'id': modelId},
                  ],
                },
              },
            },
          },
          {
            'insert': [
              {
                'id': 'magpie-user-api',
                'name': '@ondra/cordis-plugin-ondra-magpie/user-api',
                'inject': ['llm', 'magpie'],
                'config': {'model': modelId},
              },
            ],
          },
        ]),
        flush: true,
      );
      if (token.isNotEmpty) {
        final result = await Keychain.write(credentialRef, token);
        if (!result.ok) throw StateError(result.message);
      }
      try {
        tmp.renameSync(file.path);
      } on FileSystemException {
        if (token.isNotEmpty) {
          await Keychain.write(credentialRef, previousKey ?? '');
        }
        rethrow;
      }
    } finally {
      if (tmp.existsSync()) tmp.deleteSync();
      stage.deleteSync();
    }
  }

  static void useAutomatic([String? dshHome]) {
    final file = patchFile(dshHome);
    if (file.existsSync()) file.deleteSync();
  }
}
