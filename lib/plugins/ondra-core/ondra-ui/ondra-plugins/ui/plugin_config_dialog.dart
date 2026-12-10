import 'dart:math';

import 'package:material_ui/material_ui.dart' hide Text;

import '../../../../../../app/desktop_picker.dart';
import '../../../../../../app/keychain.dart';
import '../../../../../design/dialog.dart';
import '../../../../../design/primitives.dart';
import '../../../../../design/skin.dart';
import '../../../../../design/text_i18n.dart';
import '../../ondra-settings/ui/profile_config.dart';
import 'plugin_config_catalog.dart';
import 'plugin_config_files.dart';

class PluginConfigDialog extends StatefulWidget {
  const PluginConfigDialog({super.key, required this.id, required this.spec});

  final String id;
  final PluginConfigSpec spec;

  @override
  State<PluginConfigDialog> createState() => _PluginConfigDialogState();
}

class _PluginConfigDialogState extends State<PluginConfigDialog> {
  late final Map<String, String> _initial;
  final _controllers = <String, TextEditingController>{};
  final _remove = <String>{};
  final _values = <String, String>{};
  String? _error;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _initial = {
      for (final field in widget.spec.fields)
        field.key:
            readPluginConfigField(widget.id, _camel(field.key)) ??
            readPluginConfigField(widget.id, field.key) ??
            '${field.initial}',
    };
    for (final field in widget.spec.fields) {
      _values[field.key] = _initial[field.key]!;
      _controllers[field.key] = TextEditingController(
        text: field.kind == PluginValueKind.secret ? '' : _initial[field.key],
      );
    }
  }

  static String _camel(String key) =>
      key.replaceAllMapped(RegExp(r'-([a-z])'), (m) => m[1]!.toUpperCase());

  @override
  void dispose() {
    for (final controller in _controllers.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _pick(PluginField field) async {
    final selected = field.kind == PluginValueKind.directory
        ? await DesktopPicker.pickDirectory(field.label)
        : await DesktopPicker.pickFile(prompt: field.label);
    if (selected != null && mounted) _controllers[field.key]!.text = selected;
  }

  Future<void> _save() async {
    if (_saving) return;
    setState(() {
      _saving = true;
      _error = null;
    });
    final edits = <String, Object?>{};
    final credentials = <String, String>{};
    final written = <String>[];
    try {
      for (final field in widget.spec.fields) {
        if (field.kind == PluginValueKind.secret) continue;
        final value = switch (field.kind) {
          PluginValueKind.toggle ||
          PluginValueKind.choice => _values[field.key]!,
          _ => _controllers[field.key]!.text,
        };
        if (value == _initial[field.key]) continue;
        try {
          final parsed = field.parse(value);
          if (parsed is String && parsed.isNotEmpty) {
            if (field.kind == PluginValueKind.file ||
                field.kind == PluginValueKind.directory) {
              if (field.extension != null &&
                  !parsed.toLowerCase().endsWith(field.extension!)) {
                throw FormatException('请选择 ${field.extension} 文件');
              }
              validatePluginPath(
                parsed,
                directory: field.kind == PluginValueKind.directory,
              );
            }
          }
          edits[field.key] = parsed;
        } on FormatException catch (error) {
          throw FormatException('${field.label}：${error.message}');
        }
      }
      final endpoint = widget.spec.endpointKey;
      final endpointChanged =
          (endpoint != null && edits.containsKey(endpoint)) ||
          (edits.containsKey('provider') &&
              widget.spec.fields.any((f) => f.kind == PluginValueKind.secret));
      for (final field in widget.spec.fields.where(
        (f) => f.kind == PluginValueKind.secret,
      )) {
        final legacy = _legacyKey(field.key);
        if (_remove.contains(field.key)) {
          edits[field.key] = legacy == null ? '' : null;
          if (legacy != null) edits[legacy] = null;
          continue;
        }
        final secret = field.parse(_controllers[field.key]!.text) as String;
        if (secret.isEmpty) {
          if (endpointChanged && _hasCredential(field.key)) {
            throw FormatException('服务地址已更改，请重新填写或移除${field.label}');
          }
          continue;
        }
        final random = Random.secure();
        final suffix = List.generate(
          18,
          (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
        ).join().toUpperCase();
        final ref = 'ONDRA_PLUGIN_$suffix';
        credentials[ref] = secret;
        edits[field.key] = ref;
        if (legacy != null) edits[legacy] = null;
      }
      if (edits.containsKey('worldbook-file')) {
        final path = edits['worldbook-file'] as String;
        edits['worldbook-file'] = path.isEmpty
            ? 'worldbook.json'
            : await importPluginWorldbook(path);
        if (path.isNotEmpty) edits['load-file'] = true;
      }
      for (final credential in credentials.entries) {
        final result = await Keychain.write(credential.key, credential.value);
        if (!result.ok) throw FormatException(result.message);
        written.add(credential.key);
      }
      final canonical = <String, Object?>{};
      for (final edit in edits.entries) {
        final key = _camel(edit.key);
        if (key != edit.key) canonical[edit.key] = null;
        canonical[key] = edit.value;
      }
      final result = writePluginConfigFields(
        widget.id,
        canonical,
        allowInactive: true,
      );
      if (!result.ok) throw FormatException(result.error ?? '配置未保存');
      if (mounted) OndraDialog.close(context, result.changed);
    } catch (error) {
      for (final key in written) {
        await Keychain.erase(key);
      }
      if (mounted) {
        setState(
          () => _error = error is FormatException
              ? error.message
              : '无法保存配置，请检查文件格式和数据目录权限。',
        );
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  static String? _legacyKey(String key) =>
      key.endsWith('Ref') ? key.substring(0, key.length - 3) : null;

  bool _hasCredential(String key) {
    final legacy = _legacyKey(key);
    return _initial[key]!.isNotEmpty ||
        (legacy != null &&
            (readPluginConfigField(widget.id, legacy)?.isNotEmpty ?? false));
  }

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    final help = widget.spec.help;
    return OndraDialog(
      title: widget.spec.title,
      width: 448,
      body: [?help, '保存后重启空谷，内核会读取新配置。'].join('\n'),
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          for (final field in widget.spec.fields)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: _field(field),
            ),
          if (_error != null) Text(_error!, style: TextStyle(color: skin.ink)),
        ],
      ),
      actions: [
        const OndraDialogButton(label: '取消'),
        OndraDialogButton(
          label: _saving ? '保存中…' : '保存',
          filled: true,
          closeAfter: false,
          onTap: _save,
        ),
      ],
    );
  }

  Widget _field(PluginField field) {
    final value = _values[field.key]!;
    if (field.kind == PluginValueKind.toggle) {
      return Row(
        children: [
          Expanded(child: Text(field.label)),
          OndraSwitch(
            value: value == 'true',
            onChanged: _saving
                ? null
                : (on) => setState(() => _values[field.key] = '$on'),
          ),
        ],
      );
    }
    if (field.kind == PluginValueKind.choice) {
      return DropdownButtonFormField<String>(
        initialValue: field.options.containsKey(value) ? value : null,
        isExpanded: true,
        decoration: InputDecoration(labelText: field.label),
        items: [
          for (final entry in field.options.entries)
            DropdownMenuItem(value: entry.key, child: Text(entry.value)),
        ],
        onChanged: _saving
            ? null
            : (selection) {
                if (selection != null) {
                  setState(() => _values[field.key] = selection);
                }
              },
      );
    }
    final secret = field.kind == PluginValueKind.secret;
    final picker = const {
      PluginValueKind.file,
      PluginValueKind.directory,
      PluginValueKind.worldbook,
    }.contains(field.kind);
    return TextField(
      controller: _controllers[field.key],
      enabled: !_saving && !_remove.contains(field.key),
      obscureText: secret,
      autocorrect: !secret,
      enableSuggestions: !secret,
      keyboardType: field.kind == PluginValueKind.integer
          ? TextInputType.number
          : TextInputType.text,
      decoration: InputDecoration(
        isDense: true,
        border: const OutlineInputBorder(),
        labelText: field.label,
        hintText: secret
            ? '留空沿用现有凭据'
            : field.kind == PluginValueKind.time
            ? 'HH:mm'
            : null,
        suffixIcon: picker
            ? TextButton(
                onPressed: _saving ? null : () => _pick(field),
                child: const Text('选择'),
              )
            : secret && _hasCredential(field.key)
            ? TextButton(
                onPressed: _saving
                    ? null
                    : () => setState(() {
                        if (!_remove.add(field.key)) {
                          _remove.remove(field.key);
                        }
                      }),
                child: Text(_remove.contains(field.key) ? '撤销移除' : '移除'),
              )
            : null,
      ),
    );
  }
}
