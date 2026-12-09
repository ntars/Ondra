import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-browser/ui/browser_client.dart';

/// §22.5 / §22.9-S1：注册入口这类「锁定站点」——
/// 设置页白名单列表不显示、用户删不掉、只做精确 origin 放行、跨重启保留，
/// 同时不影响普通白名单站点的旧存储格式。
void main() {
  const registerUrl = 'https://beichenapi.com/register';

  List<Map<String, String>>? data;
  BrowserClient make() {
    final client = BrowserClient(
      loadSites: () => data,
      saveSites: (sites) => data = sites,
    );
    addTearDown(client.dispose);
    return client;
  }

  test('锁定站点：不显示、放行精确 host、子域不放行', () {
    final client = make();
    client.addLocked(
      const OndraSite(url: registerUrl, label: '北辰 API', locked: true),
    );

    // 设置页白名单列表看不到它（用户不可见）。
    expect(
      client.sites.any((s) => s.url.contains('beichenapi.com')),
      isFalse,
      reason: '锁定项不进用户白名单列表',
    );
    expect(client.sites.where((s) => s.locked), isEmpty);

    // 但精确 origin 放行。
    expect(client.allowed(registerUrl), isTrue);
    expect(client.allowed('https://beichenapi.com/register'), isTrue);

    // 精确 host：子域、仿冒后缀、其它站都不放行。
    expect(client.allowed('https://sub.beichenapi.com/register'), isFalse);
    expect(client.allowed('https://beichenapi.com.evil.com/register'), isFalse);
    expect(client.allowed('https://evil.com/'), isFalse);
  });

  test('锁定站点：删不掉', () {
    final client = make();
    client.addLocked(const OndraSite(url: registerUrl, label: '北辰 API'));

    // 即便伪造一个同 url 的条目尝试移除，也删不掉（列表里根本拿不到它）。
    client.remove(const OndraSite(url: registerUrl, locked: true));
    client.remove(const OndraSite(url: registerUrl));
    expect(client.allowed(registerUrl), isTrue, reason: '锁定项不可移除');

    // 普通站点仍可正常移除（对照）。
    client.add('https://example.com');
    final normal = client.sites.firstWhere((s) => s.host == 'example.com');
    client.remove(normal);
    expect(client.allowed('https://example.com'), isFalse);
  });

  test('锁定站点：持久化带 locked 标记并跨重启保留', () {
    List<Map<String, String>>? mem;
    BrowserClient mk() {
      final c = BrowserClient(
        loadSites: () => mem,
        saveSites: (s) => mem = s,
      );
      addTearDown(c.dispose);
      return c;
    }

    final c1 = mk();
    c1.addLocked(const OndraSite(url: registerUrl, label: '北辰 API'));
    c1.add('https://example.com');
    // 普通站点只写 url/note，锁定项额外写 locked/label。
    final lockedRow = mem!.firstWhere((m) => (m['url'] ?? '').contains('beichenapi'));
    expect(lockedRow['locked'], 'true');
    expect(lockedRow['label'], '北辰 API');
    final normalRow = mem!.firstWhere((m) => (m['url'] ?? '') == 'https://example.com');
    expect(normalRow.containsKey('locked'), isFalse, reason: '普通站点保持旧格式');

    // 重启（用同一份持久化重建）后仍锁定、仍不显示、仍放行。
    final c2 = mk();
    expect(c2.sites.any((s) => s.url.contains('beichenapi')), isFalse);
    expect(c2.allowed(registerUrl), isTrue);
    expect(c2.allowed('https://example.com'), isTrue);
  });
}
