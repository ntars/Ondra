import 'package:material_ui/material_ui.dart';
import 'package:ondra/app/data_maintenance.dart';
import 'package:ondra/app/model_api_connection_io.dart';

import '../../ondra-chat/ui/chat_client.dart';

class ModelApiForm extends StatefulWidget {
  const ModelApiForm({super.key});

  @override
  State<ModelApiForm> createState() => _ModelApiFormState();
}

class _ModelApiFormState extends State<ModelApiForm> {
  final address = TextEditingController();
  final model = TextEditingController();
  final keyField = TextEditingController();
  bool saving = false;
  bool configured = false;
  String status = '';

  @override
  void initState() {
    super.initState();
    try {
      final saved = ModelApiConnection.load();
      configured = saved != null;
      address.text = saved?.baseUrl ?? '';
      model.text = saved?.modelId ?? '';
    } catch (_) {
      configured = true;
      status = '无法读取已保存的连接，请重新填写或切回自动连接。';
    }
  }

  @override
  void dispose() {
    address.dispose();
    model.dispose();
    keyField.dispose();
    super.dispose();
  }

  Future<void> apply({bool automatic = false}) async {
    if (saving) return;
    if (chatClient.busy) {
      setState(() => status = '请等当前回复结束后再切换连接。');
      return;
    }
    setState(() {
      saving = true;
      status = '';
    });
    try {
      final connection = automatic
          ? null
          : ModelApiConnection(address.text, model.text);
      final key = keyField.text;
      await dataMaintenance.run(() async {
        if (connection == null) {
          ModelApiConnection.useAutomatic();
        } else {
          await connection.save(key);
        }
      });
      if (!mounted) return;
      configured = !automatic;
      keyField.clear();
      if (automatic) {
        address.clear();
        model.clear();
      }
      status = chatClient.connected
          ? (automatic ? '已切回自动连接。' : '已保存并应用，可以返回聊天。')
          : '配置已保存，内核连接失败，请重新连接。';
    } on FormatException catch (e) {
      status = e.message;
    } catch (_) {
      status = '保存或重连失败，请检查本机数据目录和内核状态。';
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      const Text('使用兼容 OpenAI Chat Completions 的服务。'),
      TextField(
        controller: address,
        enabled: !saving,
        decoration: const InputDecoration(
          labelText: 'API 基础地址',
          hintText: 'https://api.openai.com/v1',
        ),
      ),
      TextField(
        controller: model,
        enabled: !saving,
        decoration: const InputDecoration(
          labelText: '模型 ID',
          hintText: '填写服务商提供的模型名称',
        ),
      ),
      TextField(
        controller: keyField,
        enabled: !saving,
        obscureText: true,
        enableSuggestions: false,
        autocorrect: false,
        decoration: InputDecoration(
          labelText: 'API Key',
          helperText: configured ? '沿用同一地址的密钥时可留空' : null,
        ),
      ),
      const SizedBox(height: 12),
      Wrap(
        spacing: 8,
        children: [
          FilledButton(
            onPressed: saving ? null : () => apply(),
            child: Text(saving ? '正在应用…' : '保存并使用'),
          ),
          if (configured)
            TextButton(
              onPressed: saving ? null : () => apply(automatic: true),
              child: const Text('切回自动连接'),
            ),
        ],
      ),
      if (status.isNotEmpty) Semantics(liveRegion: true, child: Text(status)),
    ],
  );
}
