import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/profile_order_merge.dart';

/// W24：升级时把新插件补进用户的启用清单。
///
/// 台账现象：「沿用旧资料升级时，日记、关系、做梦调度、合并版情绪服务都被补进
/// 文件却未登记进清单」——文件在、清单里没有，内核就不加载，界面上一片安静。
///
/// 这份测试钉的是**判据的方向**，不是某种实现的形状：
/// 用户删掉的不能补回来，用户自己加的要原位保留，新增的按新版拓扑序插进去。
void main() {
  group('三份清单合并（W24）', () {
    test('补进新增项，顺序跟新版默认走', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a', 'b', 'c'],
        newDefaults: ['a', 'b', 'new', 'c'],
        current: ['a', 'b', 'c'],
      );
      expect(merge.added, ['new']);
      expect(merge.order, ['a', 'b', 'new', 'c']);
      expect(merge.changed, isTrue);
    });

    test('用户删掉的项不补回来', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a', 'b', 'c'],
        newDefaults: ['a', 'b', 'c', 'new'],
        current: ['a', 'c'],
      );
      expect(merge.keptRemoved, ['b']);
      expect(merge.added, ['new']);
      // b 是用户删的，不能因为「新版里还有」就塞回来。
      expect(merge.order.contains('b'), isFalse);
      expect(merge.order, ['a', 'c', 'new']);
    });

    test('用户自己加的项原位保留', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a', 'b'],
        newDefaults: ['a', 'b', 'new'],
        current: ['mine', 'a', 'b'],
      );
      expect(merge.keptUserAdded, ['mine']);
      expect(merge.order.first, 'mine');
    });

    test('没有新增时清单一个字节都不动', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a', 'b'],
        newDefaults: ['a', 'b'],
        current: ['b', 'a'],
      );
      expect(merge.changed, isFalse);
      // 顺序也不动：用户调过顺序就是他的决定。
      expect(merge.order, ['b', 'a']);
    });

    test('拿不到旧版默认时不猜，交给用户确认', () {
      final merge = mergePluginOrder(
        oldDefaults: const [],
        newDefaults: ['a', 'b', 'new'],
        current: ['a'],
      );
      expect(merge.needsConfirm, isTrue);
      expect(merge.added, isEmpty);
      expect(merge.order, ['a'], reason: '没有基准就不许改清单');
      expect(merge.reason.contains('待补'), isTrue);
    });

    test('全新安装（用户清单为空）不需要确认', () {
      final merge = mergePluginOrder(
        oldDefaults: const [],
        newDefaults: ['a', 'b'],
        current: const [],
      );
      expect(merge.needsConfirm, isFalse);
      // 空清单没什么可保护的，直接把新版默认铺进去。
      expect(merge.order, ['a', 'b']);
      expect(merge.added, ['a', 'b']);
    });

    test('新增项插在它在新版里前一个已知项之后', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a', 'x', 'b'],
        newDefaults: ['a', 'n1', 'n2', 'b', 'x'],
        current: ['a', 'b', 'x'],
      );
      expect(merge.added, ['n1', 'n2']);
      expect(merge.order, ['a', 'n1', 'n2', 'b', 'x']);
    });

    test('一次升级同时补多个模块（日记/关系/做梦/情绪）', () {
      final merge = mergePluginOrder(
        oldDefaults: ['core', 'chat'],
        newDefaults: [
          'core',
          'chat',
          'diary',
          'relationship',
          'dream-schedule',
          'emotion-merged',
        ],
        current: ['core', 'chat'],
      );
      expect(merge.added.length, 4);
      expect(
        merge.added,
        ['diary', 'relationship', 'dream-schedule', 'emotion-merged'],
      );
      expect(merge.needsConfirm, isFalse);
    });

    test('清单去重：已在用户清单里的新增项不重复插', () {
      final merge = mergePluginOrder(
        oldDefaults: ['a'],
        newDefaults: ['a', 'b'],
        current: ['a', 'b'],
      );
      expect(merge.added, isEmpty);
      expect(merge.order.where((id) => id == 'b').length, 1);
    });
  });
}
