import 'package:material_ui/material_ui.dart' hide Text;
import 'package:ondra/design/dialog.dart';
import 'package:ondra/design/glyph.dart';
import 'package:ondra/design/primitives.dart';
import 'package:ondra/design/skin.dart';
import 'package:ondra/design/text_i18n.dart';
import 'package:ondra/design/tokens.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/chat_client.dart';

import 'weekly_schedule.dart';
import 'weekly_schedule_dialogs.dart';

class DailyLifePane extends StatefulWidget {
  const DailyLifePane({super.key});

  @override
  State<DailyLifePane> createState() => _DailyLifePaneState();
}

class _DailyLifePaneState extends State<DailyLifePane> {
  LifeRecord? _week;
  LifeRecord? _draft;
  String? _error;
  String _instruction = '';
  bool _busy = false;

  LifeRecord get _shown => (_draft?['week'] as LifeRecord?) ?? _week!;
  List<LifeRecord> get _days => lifeRecords(_shown['days']);
  List<LifeRecord> get _rules => lifeRecords(_shown['rules']);
  List<String> get _dates => _days.map((day) => day['date'] as String).toList();

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _run(Future<void> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
    } catch (error) {
      if (mounted) {
        setState(
          () => _error = error.toString().replaceFirst('Bad state: ', ''),
        );
      }
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _load([String? date]) => _run(() async {
    final value = await chatClient.dailyLife({'action': 'week', 'date': ?date});
    _showWeek(value);
  });

  Map<String, Object?> _request(
    String action, [
    Map<String, Object?> extra = const {},
  ]) => {
    'action': action,
    'personaId': _week!['personaId'],
    'revision': _week!['revision'],
    'weekStart': _week!['weekStart'],
    ...extra,
  };

  void _showWeek(LifeRecord value) {
    if (!mounted) return;
    setState(() {
      _week = value;
      _draft = null;
      _instruction = '';
    });
  }

  void _changeWeek(int direction) {
    final monday = DateTime.parse('${_week!['weekStart']}T00:00:00Z');
    final date = monday.add(Duration(days: 7 * direction));
    _load(date.toIso8601String().substring(0, 10));
  }

  Future<void> _model(bool generating) async {
    final instruction = await OndraDialog.show<String>(
      context,
      WeeklyModelDialog(
        generating: generating,
        dateLabel: _dateLabel(_week!),
        instruction: _instruction,
      ),
    );
    if (!mounted || instruction == null) return;
    _instruction = instruction;
    await _run(() async {
      final draft = await chatClient.dailyLife(
        _request('draft', {
          'instruction': instruction.isEmpty
              ? '按人设生成这一周的日程安排，保留已有事项，适当补充空档。'
              : instruction,
        }),
      );
      if (!mounted) return;
      final question = draft['question'] as String?;
      setState(() {
        if (question == null) _draft = draft;
        _error = question;
      });
    });
  }

  Future<void> _save() => _run(() async {
    final week = await chatClient.dailyLife(
      _request('save', {'rules': _rules, 'enable': _week!['mode'] == 'legacy'}),
    );
    _showWeek(week);
    if (mounted) OndraToast.show(context, '日程已保存', ok: true);
  });

  Future<void> _toggle(bool enabled) => _run(() async {
    _showWeek(
      await chatClient.dailyLife(_request('enable', {'enabled': enabled})),
    );
  });

  void _addFirstItem() {
    final today = _shown['today'] as String;
    final date = _dates.contains(today) ? today : _dates.first;
    final now = _shown['nowMinute'] as int? ?? 0;
    final start = date == today ? ((now ~/ 30 + 1) * 30).clamp(540, 1439) : 540;
    _editItem(date, start);
  }

  Future<void> _editItem(String date, int minute, [LifeRecord? item]) async {
    final edit = await OndraDialog.show<LifeRecord>(
      context,
      ScheduleItemDialog(
        dates: _dates,
        today: _shown['today'] as String,
        date: date,
        startMinute: minute,
        item: item,
      ),
    );
    if (!mounted || edit == null) return;
    final rules = _rules.toList();
    final ruleId = item?['ruleId'];
    final index = ruleId == null
        ? -1
        : rules.indexWhere((rule) => rule['id'] == ruleId);
    final original = index >= 0 ? rules[index] : null;
    final replaces = original?['scope'] == 'date'
        ? original!['replaces']
        : ruleId;
    final newDate = edit['date'] as String? ?? date;
    final removed = edit['remove'] == true;

    if (replaces != null && (removed || newDate != date)) {
      final cancelled = <String, dynamic>{
        ...?original,
        if (original?['scope'] != 'date') 'id': null,
        'scope': 'date',
        'date': date,
        'replaces': replaces,
        'cancelled': true,
        'title': item!['title'],
        'place': item['place'],
        'start': lifeTime(item['startMinute'] as int),
        'end': lifeTime(item['endMinute'] as int),
      };
      if (original?['scope'] == 'date') {
        rules[index] = cancelled;
      } else {
        rules.add(cancelled);
      }
    } else if (removed && index >= 0) {
      rules.removeAt(index);
    }
    if (!removed) {
      final repeat = edit['repeat'] == true;
      final replaceInPlace =
          original?['scope'] == 'date' && (replaces == null || newDate == date);
      final rule = <String, dynamic>{
        ...edit,
        if (replaceInPlace) 'id': original!['id'],
        'scope': repeat ? 'weekly' : 'date',
        if (repeat) 'from': newDate,
        if (repeat) 'days': [DateTime.parse(newDate).weekday],
        if (replaces != null && newDate == date) 'replaces': replaces,
      };
      if (replaceInPlace) {
        rules[index] = rule;
      } else {
        rules.add(rule);
      }
    }
    await _run(() async {
      final preview = await chatClient.dailyLife(
        _request('preview', {'rules': rules}),
      );
      if (mounted) setState(() => _draft = preview);
    });
  }

  void _openItem(String date, LifeRecord item) {
    if (_busy) return;
    if (item['status'] == 'planned' &&
        item['ruleId'] != null &&
        date.compareTo(_shown['today'] as String) >= 0) {
      _editItem(date, item['startMinute'] as int, item);
      return;
    }
    _showItemDetails(date, item);
  }

  Future<void> _showItemDetails(String date, LifeRecord item) async {
    final canRecord =
        _draft == null &&
        _week!['mode'] == 'enabled' &&
        date == _week!['today'] &&
        ['active', 'awaiting-result'].contains(item['status']) &&
        item['needsResult'] == true;
    final action = await OndraDialog.show<bool>(
      context,
      OndraDialog(
        title: item['title'] as String,
        body: [
          '$date  ${lifeTime(item['startMinute'] as int)}–${lifeTime(item['endMinute'] as int)}',
          '${item['place']} · ${lifeStatus[item['status']]}',
          if (item['change'] != null) item['change'],
          if (item['result'] != null && item['result'] != item['change'])
            item['result'],
        ].join('\n'),
        actions: [
          const OndraDialogButton(label: '关闭'),
          if (canRecord)
            const OndraDialogButton(label: '登记结果', filled: true, value: true),
        ],
      ),
    );
    if (action == true && mounted) await _recordChange(item);
  }

  Future<void> _recordChange([LifeRecord? item]) async {
    final input = await OndraDialog.show<LifeRecord>(
      context,
      _LifeChangeDialog(item: item),
    );
    if (!mounted || input == null) return;
    await _run(() async {
      await chatClient.dailyLife(_request('change', input));
      final value = await chatClient.dailyLife(
        _request('week', {'date': _week!['weekStart']}),
      );
      _showWeek(value);
    });
  }

  void _openDiary() {
    final today = _week!['today'] as String;
    final dates = _dates;
    final initial = dates.contains(today) ? today : dates.first;
    OndraDialog.show<void>(
      context,
      _WeeklyDiary(
        dates: dates,
        initial: initial,
        personaId: _week!['personaId'] as String,
      ),
    );
  }

  Future<void> _openExtras(bool canRecord) async {
    final enabled = _week!['mode'] != 'paused';
    final supplement = _week!['autoSupplement'] != false;
    final sharing = _week!['supplementShared'] == true;
    final action = await OndraDialog.show<String>(
      context,
      OndraDialog(
        title: '更多操作',
        content: Column(
          children: [
            _extraSwitch('模型自动补充当天安排', supplement, 'auto-supplement'),
            const SizedBox(height: 10),
            _extraSwitch('所有角色共用此设置', sharing, 'auto-supplement-sharing'),
          ],
        ),
        actions: [
          const OndraDialogButton(label: '日记', value: 'diary'),
          if (canRecord)
            const OndraDialogButton(label: '记录变动', value: 'record'),
          if (enabled || _rules.isNotEmpty)
            OndraDialogButton(
              label: enabled ? '暂停生活运行' : '恢复生活运行',
              value: 'toggle',
            ),
          const OndraDialogButton(label: '关闭'),
        ],
      ),
    );
    if (!mounted || action == null) return;
    if (action == 'diary') _openDiary();
    if (action == 'record') await _recordChange();
    if (action == 'toggle') await _toggle(!enabled);
    if (action == 'auto-supplement' || action == 'auto-supplement-sharing') {
      final sharedAction = action == 'auto-supplement-sharing';
      await _run(() async {
        _showWeek(
          await chatClient.dailyLife(
            _request(action, {
              'enabled': sharedAction ? !sharing : !supplement,
            }),
          ),
        );
        if (mounted) {
          OndraToast.show(
            context,
            sharedAction
                ? (sharing ? '已恢复各角色单独设置' : '已设为所有角色共用')
                : (supplement ? '已关闭每日自动补充' : '已开启每日自动补充'),
          );
        }
      });
    }
  }

  Widget _extraSwitch(String label, bool value, String action) => Builder(
    builder: (context) => Row(
      children: [
        Expanded(
          child: Text(
            label,
            style: ondraText(13, color: OndraSkin.of(context).ink),
          ),
        ),
        Semantics(
          label: label,
          toggled: value,
          child: OndraSwitch(
            value: value,
            onChanged: (_) => OndraDialog.close(context, action),
          ),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    final week = _week;
    if (week == null) {
      return Center(
        child: _error == null
            ? const CircularProgressIndicator()
            : Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(_error!, style: ondraText(13, color: skin.ink60)),
                  const SizedBox(height: 10),
                  OndraSmallButton(label: '重新读取', onTap: _busy ? null : _load),
                ],
              ),
      );
    }
    final hasItems = _days.any((day) => lifeRecords(day['items']).isNotEmpty);
    final editing = _draft != null;
    final canEdit =
        !_busy &&
        (week['weekEnd'] as String).compareTo(week['today'] as String) >= 0;
    final conflicts = lifeRecords(_draft?['conflicts']);
    final currentWeek = _dates.contains(week['today']);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          runSpacing: 4,
          spacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                _weekArrow(
                  '上一周',
                  Glyphs.chevronLeft,
                  _busy || editing ? null : () => _changeWeek(-1),
                ),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 7),
                  child: Text(
                    _dateLabel(week),
                    style: ondraText(15, weight: 600, color: skin.ink),
                  ),
                ),
                _weekArrow(
                  '下一周',
                  Glyphs.chevronRight,
                  _busy || editing ? null : () => _changeWeek(1),
                ),
                if (!currentWeek)
                  Padding(
                    padding: const EdgeInsets.only(left: 6),
                    child: OndraSmallButton(
                      label: '本周',
                      height: 28,
                      filled: false,
                      onTap: _busy || editing ? null : _load,
                    ),
                  ),
              ],
            ),
            GlyphButton(
              glyph: Glyphs.more,
              tooltip: '更多操作',
              onTap: _busy || editing
                  ? null
                  : () => _openExtras(currentWeek && week['mode'] == 'enabled'),
            ),
          ],
        ),
        const SizedBox(height: 9),
        Wrap(
          spacing: 7,
          runSpacing: 5,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            if (editing) ...[
              OndraSmallButton(
                label: '保存安排',
                onTap: _busy || conflicts.isNotEmpty ? null : _save,
              ),
              OndraSmallButton(
                label: '放弃草稿',
                filled: false,
                onTap: _busy
                    ? null
                    : () => setState(() {
                        _draft = null;
                        _error = null;
                      }),
              ),
              Text('草稿预览', style: ondraText(11, color: skin.ink60)),
            ] else ...[
              OndraSmallButton(
                label: hasItems ? '用模型调整' : '生成本周日程',
                onTap: canEdit ? () => _model(!hasItems) : null,
              ),
              if (canEdit && !hasItems)
                OndraSmallButton(
                  label: '新增安排',
                  filled: false,
                  onTap: _addFirstItem,
                ),
              if (canEdit && hasItems)
                Text(
                  '点击事项可修改，点击空白时段可添加',
                  style: ondraText(12, color: skin.ink60),
                ),
              if (week['mode'] == 'paused')
                Text('生活运行已暂停', style: ondraText(12, color: skin.ink60)),
            ],
          ],
        ),
        SizedBox(
          height: 8,
          child: _busy ? const LinearProgressIndicator(minHeight: 2) : null,
        ),
        if (_error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 7),
            child: Text(
              _error!,
              style: ondraText(12, color: OndraColor.danger),
            ),
          ),
        if (conflicts.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: 7),
            child: Text(
              '${conflicts.first['date']} ${conflicts.first['text']}',
              style: ondraText(12, color: OndraColor.danger),
            ),
          ),
        Expanded(
          child: WeeklySchedule(
            days: _days,
            today: _shown['today'] as String,
            onEmptySlot: canEdit ? _editItem : null,
            onItem: _openItem,
          ),
        ),
      ],
    );
  }

  Widget _weekArrow(String label, String icon, VoidCallback? action) => Tooltip(
    message: label,
    child: IconButton(
      onPressed: action,
      style: IconButton.styleFrom(
        minimumSize: const Size(30, 30),
        padding: EdgeInsets.zero,
      ),
      icon: Glyph(icon, size: 15, color: OndraSkin.of(context).ink60),
    ),
  );

  static String _dateLabel(LifeRecord week) {
    final from = DateTime.parse(week['weekStart'] as String);
    final to = DateTime.parse(week['weekEnd'] as String);
    final endYear = to.year == from.year ? '' : '${to.year} 年 ';
    return '${from.year} 年 ${from.month}/${from.day} – $endYear${to.month}/${to.day}';
  }
}

class _LifeChangeDialog extends StatefulWidget {
  const _LifeChangeDialog({this.item});
  final LifeRecord? item;

  @override
  State<_LifeChangeDialog> createState() => _LifeChangeDialogState();
}

class _LifeChangeDialogState extends State<_LifeChangeDialog> {
  String _text = '';
  bool _checked = true;

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    return OndraDialog(
      title: item == null ? '记录今天的变动' : '登记结果',
      content: Column(
        children: [
          OndraField(
            hint: item == null ? '发生了什么' : '实际结果',
            onChanged: (value) => setState(() => _text = value),
          ),
          const SizedBox(height: 10),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(item == null ? '影响今天余下的安排' : '已办成'),
              OndraSwitch(
                value: _checked,
                onChanged: (value) => setState(() => _checked = value),
              ),
            ],
          ),
        ],
      ),
      actions: [
        const OndraDialogButton(label: '取消'),
        OndraSmallButton(
          label: '保存',
          onTap: _text.trim().isEmpty
              ? null
              : () {
                  OndraDialog.close(context, <String, dynamic>{
                    'text': _text.trim(),
                    if (item != null) ...{
                      'resultFor': item['id'],
                      'success': _checked,
                    } else
                      'blocks': _checked,
                  });
                },
        ),
      ],
    );
  }
}

class _WeeklyDiary extends StatefulWidget {
  const _WeeklyDiary({
    required this.dates,
    required this.initial,
    required this.personaId,
  });
  final List<String> dates;
  final String initial;
  final String personaId;

  @override
  State<_WeeklyDiary> createState() => _WeeklyDiaryState();
}

class _WeeklyDiaryState extends State<_WeeklyDiary> {
  late String _date = widget.initial;
  late Future<LifeRecord> _entry = _read(_date);
  Future<LifeRecord> _read(String date) => chatClient.dailyLife({
    'action': 'view',
    'date': date,
    'personaId': widget.personaId,
  });

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    return OndraDialog(
      title: '日记',
      width: 480,
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 5,
            runSpacing: 4,
            children: [
              for (final (index, date) in widget.dates.indexed)
                OndraTag(
                  label: lifeWeekdays[index],
                  selected: date == _date,
                  onTap: () {
                    setState(() {
                      _date = date;
                      _entry = _read(date);
                    });
                  },
                ),
            ],
          ),
          const SizedBox(height: 12),
          Text(_date, style: ondraText(12, color: skin.ink60)),
          const SizedBox(height: 8),
          FutureBuilder<LifeRecord>(
            future: _entry,
            builder: (context, snapshot) {
              if (snapshot.connectionState != ConnectionState.done) {
                return const LinearProgressIndicator();
              }
              if (snapshot.hasError) return Text(snapshot.error.toString());
              final data = snapshot.data!;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _diarySection(
                    '生活经历',
                    lifeRecords(data['experiences']),
                    (entry) => '${entry['time']}  ${entry['text']}',
                    skin,
                  ),
                  const SizedBox(height: 12),
                  _diarySection(
                    '聊天原文',
                    lifeRecords(data['chats']),
                    (entry) =>
                        '${entry['role'] == 'user' ? '我' : '角色'}  ${entry['text']}',
                    skin,
                  ),
                ],
              );
            },
          ),
        ],
      ),
      actions: const [OndraDialogButton(label: '关闭')],
    );
  }

  Widget _diarySection(
    String title,
    List<LifeRecord> entries,
    String Function(LifeRecord) line,
    OndraSkin skin,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(title, style: ondraText(13, weight: 600, color: skin.ink)),
      const SizedBox(height: 4),
      if (entries.isEmpty)
        Text('这天没有记录', style: ondraText(12, color: skin.ink60)),
      for (final entry in entries)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: SelectableText(
            line(entry),
            style: ondraText(13, color: skin.ink),
          ),
        ),
    ],
  );
}
