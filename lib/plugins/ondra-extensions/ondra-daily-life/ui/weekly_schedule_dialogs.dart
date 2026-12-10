import 'package:material_ui/material_ui.dart' hide Text;
import 'package:ondra/design/dialog.dart';
import 'package:ondra/design/primitives.dart';
import 'package:ondra/design/skin.dart';
import 'package:ondra/design/text_i18n.dart';
import 'package:ondra/design/tokens.dart';

import 'weekly_schedule.dart';

class WeeklyModelDialog extends StatefulWidget {
  const WeeklyModelDialog({
    super.key,
    required this.dateLabel,
    required this.instruction,
    required this.generating,
  });

  final String dateLabel;
  final String instruction;
  final bool generating;

  @override
  State<WeeklyModelDialog> createState() => _WeeklyModelDialogState();
}

class _WeeklyModelDialogState extends State<WeeklyModelDialog> {
  late final _instruction = TextEditingController(text: widget.instruction);

  @override
  void dispose() {
    _instruction.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => OndraDialog(
    title: widget.generating ? '生成本周日程' : '用模型调整',
    body: '${widget.dateLabel}\n留空时按人设补充这一周的安排。',
    width: 420,
    content: OndraField(
      controller: _instruction,
      autofocus: true,
      hint: widget.generating ? '可补充一句要求' : '例如「把周五的复习移到周六上午」',
    ),
    actions: [
      const OndraDialogButton(label: '取消'),
      OndraSmallButton(
        label: '生成草稿',
        onTap: () => OndraDialog.close(context, _instruction.text.trim()),
      ),
    ],
  );
}

class ScheduleItemDialog extends StatefulWidget {
  const ScheduleItemDialog({
    super.key,
    required this.dates,
    required this.today,
    required this.date,
    required this.startMinute,
    this.item,
  });

  final List<String> dates;
  final String today;
  final String date;
  final int startMinute;
  final LifeRecord? item;

  @override
  State<ScheduleItemDialog> createState() => _ScheduleItemDialogState();
}

class _ScheduleItemDialogState extends State<ScheduleItemDialog> {
  late String _date = widget.date;
  late final _title = TextEditingController(
    text: widget.item?['title'] as String?,
  );
  late final _place = TextEditingController(
    text: widget.item?['place'] as String?,
  );
  late final _start = TextEditingController(
    text: lifeTime(widget.item?['startMinute'] as int? ?? widget.startMinute),
  );
  late final _end = TextEditingController(
    text: lifeTime(
      widget.item?['endMinute'] as int? ??
          (widget.startMinute + 60).clamp(0, 1440),
    ),
  );
  bool _repeat = false;
  late bool _needsResult = widget.item?['needsResult'] == true;
  String? _error;

  static int? _minute(String value) {
    if (value == '24:00') return 1440;
    if (!RegExp(r'^(?:[01]?\d|2[0-3]):[0-5]\d$').hasMatch(value)) return null;
    final parts = value.split(':').map(int.parse).toList();
    return parts.first * 60 + parts.last;
  }

  void _submit() {
    final start = _minute(_start.text.trim());
    final end = _minute(_end.text.trim());
    if (_title.text.trim().isEmpty || _place.text.trim().isEmpty) {
      setState(() => _error = '请填写事项和地点');
      return;
    }
    if (start == null || end == null || start >= end) {
      setState(() => _error = '请填写有效的起止时间');
      return;
    }
    OndraDialog.close(context, <String, dynamic>{
      'title': _title.text.trim(),
      'place': _place.text.trim(),
      'start': lifeTime(start),
      'end': lifeTime(end),
      'date': _date,
      'repeat': _repeat,
      'needsResult': _needsResult,
    });
  }

  @override
  void dispose() {
    for (final controller in [_title, _place, _start, _end]) {
      controller.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    return OndraDialog(
      title: widget.item == null ? '新增安排' : '调整安排',
      width: 430,
      content: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Wrap(
            spacing: 5,
            runSpacing: 5,
            children: [
              for (final (index, date) in widget.dates.indexed)
                OndraTag(
                  label: lifeWeekdays[index],
                  selected: date == _date,
                  onTap: date.compareTo(widget.today) < 0
                      ? null
                      : () => setState(() => _date = date),
                ),
            ],
          ),
          const SizedBox(height: 12),
          OndraField(
            controller: _title,
            hint: '事项',
            height: 40,
            autofocus: true,
          ),
          const SizedBox(height: 8),
          OndraField(controller: _place, hint: '地点', height: 40),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(child: _timeField('开始时间', _start, skin)),
              const SizedBox(width: 8),
              Expanded(child: _timeField('结束时间', _end, skin)),
            ],
          ),
          const SizedBox(height: 10),
          if (widget.item == null)
            _option(
              '每周重复',
              _repeat,
              (value) => setState(() => _repeat = value),
              skin,
            ),
          _option(
            '需要登记结果',
            _needsResult,
            (value) => setState(() => _needsResult = value),
            skin,
          ),
          if (_error != null)
            Text(_error!, style: ondraText(12, color: OndraColor.danger)),
        ],
      ),
      actions: [
        if (widget.item != null)
          const OndraDialogButton(
            label: '移除本次',
            danger: true,
            value: {'remove': true},
          ),
        const OndraDialogButton(label: '取消'),
        OndraDialogButton(
          label: '预览调整',
          filled: true,
          onTap: _submit,
          closeAfter: false,
        ),
      ],
    );
  }

  Widget _timeField(
    String label,
    TextEditingController controller,
    OndraSkin skin,
  ) => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Text(label, style: ondraText(11, color: skin.ink60)),
      const SizedBox(height: 4),
      OndraField(controller: controller, hint: 'HH:mm', height: 38),
    ],
  );

  Widget _option(
    String label,
    bool value,
    ValueChanged<bool> change,
    OndraSkin skin,
  ) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(label, style: ondraText(12, color: skin.ink60)),
        OndraSwitch(value: value, onChanged: change),
      ],
    ),
  );
}
