/// 升级时把新插件补进用户的启用清单（W24）。
///
/// ## 现象
///
/// 沿用旧资料升级时，日记、关系、做梦调度、合并版情绪服务都被补进了
/// `node_modules`，却**没登记进清单**：文件在，内核不加载，界面上一片安静。
///
/// ## 为什么不能直接覆盖清单
///
/// 清单是**用户的**：他们停用过某些插件、调过顺序、换过模型。整份覆盖等于
/// 把那些决定全部抹掉——比「没补上新插件」更糟，而且不可恢复（用户不会记得
/// 自己原来关过什么）。
///
/// ## 三份清单的用法
///
/// | 清单 | 来源 | 用来判断 |
/// |---|---|---|
/// | 旧版默认 | 上次铺种子时记下的 `order` | 用户手里这一份的「出厂状态」 |
/// | 新版默认 | 新快照的 `x-ondra-snapshot.order` | 这次该补哪些 |
/// | 用户当前 | 目标 `package.json` 的 `order` | 用户改了什么 |
///
/// 关键判据是**差集的方向**：
/// - 在旧版默认里、用户当前没有 → 用户**删掉了**，不补（补回去就是无视他的决定）
/// - 不在旧版默认里、新版默认有、用户当前没有 → 是新增项，**该补**
/// - 用户当前有、两份默认都没有 → 用户自己装的，原位保留
library;

/// 一次合并的结果。
class OrderMerge {
  const OrderMerge({
    required this.order,
    required this.added,
    required this.keptRemoved,
    required this.keptUserAdded,
    required this.needsConfirm,
    this.reason = '',
  });

  /// 合并后的清单（顺序即内核的加载顺序）。
  final List<String> order;

  /// 这次补进去的项。
  final List<String> added;

  /// 用户删掉、这次**故意没补**的项。
  final List<String> keptRemoved;

  /// 用户自己加进来的项（原位保留，顺序不动）。
  final List<String> keptUserAdded;

  /// 旧清单不可信，需要让用户确认待补项。
  ///
  /// 只在「拿不到旧版默认」时成立：没有出厂状态做基准，任何差集都可能把
  /// 用户刻意删掉的项补回来。这时**不猜**——把待补项列出来问。
  final bool needsConfirm;

  /// `needsConfirm` 时给界面看的一句话。
  final String reason;

  /// 清单有没有实质变化。
  bool get changed => added.isNotEmpty;

  @override
  String toString() =>
      'OrderMerge(order: ${order.length}, added: ${added.length}, '
      'keptRemoved: ${keptRemoved.length}, keptUserAdded: ${keptUserAdded.length}'
      '${needsConfirm ? ', needsConfirm' : ''})';
}

/// 合并三份清单。
///
/// [oldDefaults] 为空（拿不到旧版默认）时返回 `needsConfirm: true` 且**不改动**
/// [current]：宁可让用户多点一次确认，也不要在没基准的情况下猜他的意图。
OrderMerge mergePluginOrder({
  required List<String> oldDefaults,
  required List<String> newDefaults,
  required List<String> current,
}) {
  final oldSet = oldDefaults.toSet();
  final newSet = newDefaults.toSet();
  final currentSet = current.toSet();

  // 用户自己加的：两份默认里都没有，但在他的清单里。
  final keptUserAdded = <String>[
    for (final id in current)
      if (!oldSet.contains(id) && !newSet.contains(id)) id,
  ];

  // 用户删掉的：出厂有、他现在没有。
  final keptRemoved = <String>[
    for (final id in oldDefaults)
      if (!currentSet.contains(id)) id,
  ];

  // 该补的：新版有、旧版没有、他现在也没有。
  final toAdd = <String>[
    for (final id in newDefaults)
      if (!oldSet.contains(id) && !currentSet.contains(id)) id,
  ];

  // 没有基准就不猜：清单原样返回，让界面去确认。
  if (oldDefaults.isEmpty && current.isNotEmpty) {
    return OrderMerge(
      order: List<String>.of(current),
      added: const [],
      keptRemoved: const [],
      keptUserAdded: keptUserAdded,
      needsConfirm: true,
      reason: '拿不到旧版默认清单，${toAdd.length} 个待补插件需要确认',
    );
  }

  if (toAdd.isEmpty) {
    return OrderMerge(
      order: List<String>.of(current),
      added: const [],
      keptRemoved: keptRemoved,
      keptUserAdded: keptUserAdded,
      needsConfirm: false,
    );
  }

  // 插入位置跟着**新版默认里的相对顺序**走：找到它在 newDefaults 里前面
  // 最近的一个已存在项，插到那项后面。这样依赖项排在依赖它的插件之前
  // （快照的 order 本来就是装配时排好的拓扑序）。
  final merged = List<String>.of(current);
  for (final id in toAdd) {
    final here = newDefaults.indexOf(id);
    var insertAt = 0;
    for (var i = here - 1; i >= 0; i -= 1) {
      final anchor = merged.indexOf(newDefaults[i]);
      if (anchor >= 0) {
        insertAt = anchor + 1;
        break;
      }
    }
    merged.insert(insertAt.clamp(0, merged.length), id);
  }

  return OrderMerge(
    order: merged,
    added: toAdd,
    keptRemoved: keptRemoved,
    keptUserAdded: keptUserAdded,
    needsConfirm: false,
  );
}
