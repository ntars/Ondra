import '../../../../../app/demo_flag.dart';
import 'memory_types.dart';

/// 浏览器里没有文件系统，也没有子进程。
///
/// 预览环境（`flutter run -d chrome/web-server`）只能看版式与交互，
/// 拿不到 `~/.ondra/user/ondra.db`。这里如实返回一条说明，
/// 让空态写「这个环境读不到本地库」，而不是含糊地写「还没有记忆点」——
/// 后者会让人以为插件没写数据。
Future<MemorySnapshot> loadMemorySnapshot() async {
  // TEMP-DEMO：`?demo=1` 时返回一份演示记忆，只为截图。
  if (demoMode) return _demoSnapshot();
  return const MemorySnapshot(
    facts: [],
    links: [],
    note: '浏览器预览没有本地文件系统，读不到记忆库；请在桌面应用里看这一页',
  );
}

// ── TEMP-DEMO 开始：演示记忆 ────────────────────────────────────────────
const List<List<String>> _seeds = [
  ['person', '余哥住在杭州，写作和开发都在这座城市。', 'YG lives in Hangzhou, where he writes and builds.'],
  ['person', '余哥的生日是三月十七。', 'YG’s birthday is March 17.'],
  ['person', '余哥养了一只叫团子的橘猫。', 'YG has an orange cat named Tangzi.'],
  ['preference', '余哥喜欢克制、留白多的设计。', 'YG prefers restrained design that leaves whitespace.'],
  ['preference', '余哥喝咖啡不加糖，一天两杯。', 'YG drinks his coffee black, two cups a day.'],
  ['event', '十一月二十三日，余哥开始写空谷的第一版。', 'On November 23 YG started the first build of Ondra.'],
  ['event', '十二月一日，余哥把记忆链路接通了。', 'On December 1 YG got the memory pipeline connected.'],
  ['self', '哦鲸鲸说话用短句，句末常带一个语气词。', 'Jingjing speaks in short sentences, usually with a particle at the end.'],
  ['preference', '余哥晚上十一点后会关掉所有通知。', 'YG turns off every notification after 11 pm.'],
  ['person', '余哥的外婆去年冬天走了，他偶尔会提起她。', 'YG’s grandmother passed last winter; he still mentions her.'],
  ['misc', '余哥不喜欢「你今天还好吗」这种客套问法。', 'YG dislikes being asked “how are you today” as small talk.'],
  ['event', '上周三余哥第一次把空谷讲给朋友听。', 'Last Wednesday YG showed Ondra to a friend for the first time.'],
];

const List<List<double>> _salience = [
  [92, 61], [88, 40], [90, 74], [76, 52], [64, 47], [71, 58],
  [83, 66], [58, 44], [69, 51], [95, 80], [56, 39], [62, 45],
];

const List<List<double>> _edges = [
  [0, 1, 0.72], [0, 2, 0.64], [1, 2, 0.41], [0, 4, 0.55],
  [0, 5, 0.83], [5, 6, 0.91], [6, 7, 0.48], [0, 8, 0.60],
  [2, 9, 0.52], [3, 10, 0.44], [1, 11, 0.38], [6, 11, 0.67],
  [0, 3, 0.70], [7, 4, 0.33], [5, 7, 0.46], [9, 10, 0.35],
  [6, 9, 0.49], [1, 5, 0.57],
];

MemorySnapshot _demoSnapshot() {
  final facts = <MemoryRecord>[];
  for (var i = 0; i < _seeds.length; i++) {
    final seed = _seeds[i];
    final s = _salience[i];
    facts.add(
      MemoryRecord(
        id: 'f-demo-${(i + 1).toString().padLeft(2, '0')}',
        category: seed[0],
        text: demoText(seed[1], seed[2]),
        salience: s[0],
        createdAt: demoNow.subtract(Duration(hours: 6 + i * 19)),
        lastHitAt: demoNow.subtract(Duration(minutes: 12 + i * 37)),
      ),
    );
  }
  final links = <MemoryLinkRecord>[
    for (final e in _edges)
      MemoryLinkRecord(
        from: facts[e[0].toInt()].id,
        to: facts[e[1].toInt()].id,
        weight: e[2],
      ),
  ];
  return MemorySnapshot(facts: facts, links: links);
}
// ── TEMP-DEMO 结束 ─────────────────────────────────────────────────────