import 'dart:math' as math;

import 'package:material_ui/material_ui.dart' hide Text;
import 'package:ondra/design/primitives.dart';
import 'package:ondra/design/skin.dart';
import 'package:ondra/design/text_i18n.dart';
import 'package:ondra/design/tokens.dart';

typedef LifeRecord = Map<String, dynamic>;

List<LifeRecord> lifeRecords(Object? value) =>
    (value as List? ?? const []).cast<LifeRecord>();

String lifeTime(int minute) =>
    '${(minute ~/ 60).toString().padLeft(2, '0')}:${(minute % 60).toString().padLeft(2, '0')}';

const lifeWeekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];

const lifeStatus = {
  'planned': '计划',
  'active': '进行中',
  'completed': '已完成',
  'unknown': '进度未知',
  'awaiting-result': '待确认结果',
  'cancelled': '已取消',
  'postponed': '已推迟',
  'interrupted': '已中断',
};

class WeeklySchedule extends StatelessWidget {
  const WeeklySchedule({
    super.key,
    required this.days,
    required this.today,
    this.onEmptySlot,
    required this.onItem,
  });

  final List<LifeRecord> days;
  final String today;
  final void Function(String date, int minute)? onEmptySlot;
  final void Function(String date, LifeRecord item) onItem;

  static const _railWidth = 36.0;
  static const _headerHeight = 40.0;
  static const _minBlockHeight = 18.0;

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    final items = days.expand((day) => lifeRecords(day['items']));
    final start = items.fold(
      8,
      (h, item) => math.min(h, (item['startMinute'] as int) ~/ 60),
    );
    final end = items.fold(
      20,
      (h, item) => math.max(h, ((item['endMinute'] as int) / 60).ceil()),
    );
    final hours = end - start;
    final firstMinute = start * 60;
    return LayoutBuilder(
      builder: (context, constraints) {
        final width = math.max(420.0, constraints.maxWidth);
        final height = constraints.maxHeight - _headerHeight - 1;
        final hourHeight = (height / hours).clamp(25.0, 42.0);
        final bodyHeight = hours * hourHeight;
        final gutter = bodyHeight > height + 0.5 ? 10.0 : 0.0;
        final dayWidth = (width - _railWidth - gutter) / 7;
        return SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: SizedBox(
            width: width,
            height: constraints.maxHeight,
            child: Column(
              children: [
                Row(
                  children: [
                    const SizedBox(width: _railWidth),
                    for (final (index, day) in days.indexed)
                      SizedBox(
                        width: dayWidth,
                        height: _headerHeight,
                        child: _WeekdayHeader(
                          date: day['date'] as String,
                          label: lifeWeekdays[index],
                          today: day['date'] == today,
                        ),
                      ),
                  ],
                ),
                OndraHairline(color: skin.line),
                Expanded(
                  child: OndraScroll(
                    showBar: gutter > 0,
                    thumbVisibility: true,
                    padding: EdgeInsets.only(right: gutter),
                    child: SizedBox(
                      height: bodyHeight,
                      child: Stack(
                        children: [
                          for (var hour = start; hour < end; hour++)
                            Positioned(
                              left: 0,
                              right: 0,
                              top: (hour - start) * hourHeight,
                              child: Row(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  SizedBox(
                                    width: _railWidth - 4,
                                    child: Text(
                                      lifeTime(hour * 60),
                                      style: ondraText(10, color: skin.ink60),
                                    ),
                                  ),
                                  Expanded(
                                    child: OndraHairline(color: skin.lineFaint),
                                  ),
                                ],
                              ),
                            ),
                          Positioned.fill(
                            left: _railWidth,
                            child: Row(
                              children: [
                                for (final day in days)
                                  _dayColumn(
                                    day,
                                    dayWidth,
                                    firstMinute,
                                    hourHeight / 60,
                                    bodyHeight,
                                    skin,
                                  ),
                              ],
                            ),
                          ),
                          if (items.isEmpty)
                            Positioned(
                              top: 76,
                              left: _railWidth,
                              right: 0,
                              child: IgnorePointer(
                                child: Center(
                                  child: DecoratedBox(
                                    decoration: BoxDecoration(
                                      color: skin.surface,
                                      borderRadius: BorderRadius.circular(
                                        OndraRadius.md,
                                      ),
                                    ),
                                    child: Padding(
                                      padding: const EdgeInsets.all(12),
                                      child: Text(
                                        '这周还没有安排',
                                        style: ondraText(13, color: skin.ink60),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _dayColumn(
    LifeRecord day,
    double width,
    int firstMinute,
    double scale,
    double bodyHeight,
    OndraSkin skin,
  ) {
    final date = day['date'] as String;
    final items = lifeRecords(day['items']);
    final canAdd = date.compareTo(today) >= 0 && onEmptySlot != null;
    return SizedBox(
      width: width,
      child: Stack(
        children: [
          Positioned.fill(
            child: MouseRegion(
              cursor: canAdd ? SystemMouseCursors.click : MouseCursor.defer,
              child: GestureDetector(
                key: ValueKey(date),
                behavior: HitTestBehavior.opaque,
                onTapUp: canAdd
                    ? (event) {
                        final minute =
                            firstMinute +
                            ((event.localPosition.dy / scale) ~/ 30) * 30;
                        onEmptySlot!(date, minute.clamp(0, 1410));
                      }
                    : null,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    border: Border(left: BorderSide(color: skin.lineFaint)),
                  ),
                ),
              ),
            ),
          ),
          for (final slot in _layout(items, scale, firstMinute, bodyHeight))
            Positioned(
              top: slot.top,
              left: width * slot.lane / slot.lanes + 1,
              width: math.max(1, width / slot.lanes - 2),
              height: slot.height,
              child: _ScheduleBlock(
                item: slot.item,
                onTap: () => onItem(date, slot.item),
              ),
            ),
        ],
      ),
    );
  }

  List<({LifeRecord item, int lane, int lanes, double top, double height})>
  _layout(
    List<LifeRecord> items,
    double scale,
    int firstMinute,
    double bodyHeight,
  ) {
    final result =
        <({LifeRecord item, int lane, int lanes, double top, double height})>[];
    final group = <({LifeRecord item, int lane, double top, double height})>[];
    final laneEnds = <double>[];
    var groupEnd = -1.0;
    void flush() {
      result.addAll(
        group.map(
          (entry) => (
            item: entry.item,
            lane: entry.lane,
            lanes: laneEnds.length,
            top: entry.top,
            height: entry.height,
          ),
        ),
      );
      group.clear();
      laneEnds.clear();
    }

    for (final item in items) {
      final start = (item['startMinute'] as int) - firstMinute;
      final end = (item['endMinute'] as int) - firstMinute;
      final top = math.min(start * scale + 1, bodyHeight - _minBlockHeight);
      final bottom = math.max(end * scale - 1, top + _minBlockHeight);
      if (top >= groupEnd) flush();
      groupEnd = math.max(groupEnd, bottom);
      final free = laneEnds.indexWhere((value) => value <= top);
      final lane = free < 0 ? laneEnds.length : free;
      if (free < 0) {
        laneEnds.add(bottom);
      } else {
        laneEnds[lane] = bottom;
      }
      group.add((item: item, lane: lane, top: top, height: bottom - top));
    }
    flush();
    return result;
  }
}

class _WeekdayHeader extends StatelessWidget {
  const _WeekdayHeader({
    required this.date,
    required this.label,
    required this.today,
  });
  final String date;
  final String label;
  final bool today;

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    final value = DateTime.parse(date);
    return DecoratedBox(
      decoration: BoxDecoration(
        color: today ? skin.accentWash : null,
        borderRadius: const BorderRadius.vertical(
          top: Radius.circular(OndraRadius.md),
        ),
      ),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Text(label, style: ondraText(11, color: skin.ink60)),
          Text(
            '${value.month}/${value.day}',
            style: ondraText(13, weight: today ? 700 : 500, color: skin.ink),
          ),
        ],
      ),
    );
  }
}

class _ScheduleBlock extends StatelessWidget {
  const _ScheduleBlock({required this.item, required this.onTap});
  final LifeRecord item;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final skin = OndraSkin.of(context);
    final title = item['title'] as String;
    final state = item['status'] as String;
    final start = lifeTime(item['startMinute'] as int);
    final end = lifeTime(item['endMinute'] as int);
    final inactive = [
      'cancelled',
      'postponed',
      'unknown',
      'interrupted',
    ].contains(state);
    final border = BorderRadius.circular(5);
    return Tooltip(
      message: '$title  $start–$end\n${item['place']} · ${lifeStatus[state]}',
      child: Material(
        color: state == 'active'
            ? skin.accentWashStrong
            : inactive
            ? skin.fillFaint
            : skin.fill,
        borderRadius: border,
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
            child: LayoutBuilder(
              builder: (context, bounds) => Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisAlignment: bounds.maxHeight < 23
                    ? MainAxisAlignment.center
                    : MainAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: bounds.maxHeight >= 27 ? 2 : 1,
                    overflow: TextOverflow.ellipsis,
                    style: ondraText(
                      11,
                      weight: 500,
                      height: 1.12,
                      color: inactive ? skin.ink60 : skin.ink,
                    ),
                  ),
                  if (bounds.maxHeight >= 39 && bounds.maxWidth >= 26)
                    Text(
                      start,
                      maxLines: 1,
                      overflow: TextOverflow.clip,
                      style: ondraText(10, color: skin.ink60),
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
