import 'package:material_ui/material_ui.dart';

import '../../../../../app/full_export.dart';
import '../../ondra-settings/ondra-persona/ui/persona_client.dart';
import 'transfer_engine.dart';

/// A recovery launch does not construct the normal shell, chat, or scheduler.
class RestoreStartupPage extends StatefulWidget {
  const RestoreStartupPage(this.state, {super.key, required this.retry});
  final RestoreState state;
  final Future<void> Function() retry;
  @override
  State<RestoreStartupPage> createState() => _RestoreStartupPageState();
}

class _RestoreStartupPageState extends State<RestoreStartupPage> {
  bool busy = false;
  String message = '';
  bool finished = false;
  @override
  void initState() {
    super.initState();
    if (widget.state.choosePersona) {
      personaClient.load().then((_) async {
        if (!mounted) return;
        final preferred = widget.state.preferredPersona;
        if (preferred != null &&
            preferred.isNotEmpty &&
            personaClient.packs.any((p) => p.id == preferred)) {
          final selection = await personaClient.switchTo(preferred);
          if (selection.ok && mounted) {
            await transferEngine.personaConfirmed();
            if (mounted) await widget.retry();
            return;
          }
        }
        if (mounted) setState(() {});
      });
    }
  }

  Future<void> choose(Future<String> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final notice = await action();
      if (mounted) setState(() => message = notice);
    } catch (e) {
      if (mounted) setState(() => message = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = widget.state;
    return MaterialApp(
      home: Scaffold(
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 620),
              child: ListView(
                shrinkWrap: true,
                padding: const EdgeInsets.all(24),
                children: [
                  Text(state.message),
                  for (final location in state.locations)
                    SelectableText(location),
                  if (message.isNotEmpty) SelectableText(message),
                  if (!finished && state.choosePersona)
                    for (final role in personaClient.packs)
                      TextButton(
                        onPressed: busy
                            ? null
                            : () => choose(() async {
                                final chosen = await personaClient.switchTo(
                                  role.id,
                                );
                                if (!chosen.ok) return chosen.message;
                                await transferEngine.personaConfirmed();
                                finished = true;
                                return '已选择 ${role.name}。请关闭并重新打开空谷。';
                              }),
                        child: Text(role.displayName),
                      ),
                  if (!finished)
                    for (final side in state.choices)
                      for (final owner
                          in (side == RestoreEdition.incoming &&
                                  state.needsOwner
                              ? <bool?>[true, false]
                              : <bool?>[null]))
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => choose(() async {
                                  final result = await transferEngine
                                      .chooseEdition(
                                        state.id!,
                                        side,
                                        sameOwner: owner,
                                      );
                                  finished = result.ok;
                                  return result.message;
                                }),
                          child: Text(
                            side == RestoreEdition.old
                                ? '使用导入前的资料'
                                : owner == true
                                ? '是同一个人，使用导入资料并保留本机撤回决定'
                                : owner == false
                                ? '是不同的人，单独使用导入资料'
                                : '使用这次导入的资料',
                          ),
                        ),
                  if (!finished &&
                      !state.choosePersona &&
                      transferEngine.restartMessage == null)
                    TextButton(
                      onPressed: busy ? null : widget.retry,
                      child: const Text('重新检查'),
                    ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
