import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-desktop-pet/ui/mobile_bridge.dart';

/// 手机桥的配对与在线判定。
///
/// 配对串来自二维码扫描 = **不可信输入**，所以这里的重点是「哪些必须被拒绝」。
/// 在线判定则是边界问题：阈值那一刻到底算不算断。
void main() {
  group('配对串解析：合法的', () {
    test('完整形态', () {
      final e = BridgePairing.parse('ondra://192.168.1.23:7331?token=abc123');
      expect(e, isNotNull);
      expect(e!.host, '192.168.1.23');
      expect(e.port, 7331);
      expect(e.token, 'abc123');
    });

    test('省略端口 → 落到默认端口', () {
      final e = BridgePairing.parse('ondra://192.168.1.23?token=abc123');
      expect(e!.port, BridgeEndpoint.defaultPort);
    });

    test('前后空白被容忍（扫码器常带换行）', () {
      final e = BridgePairing.parse('  ondra://10.0.0.5:9000?token=t \n');
      expect(e, isNotNull);
      expect(e!.token, 't');
    });

    test('IPv6 带方括号', () {
      final e = BridgePairing.parse('ondra://[fe80::1]:7331?token=x');
      expect(e, isNotNull);
      expect(e!.host, 'fe80::1');
      expect(e.authority, '[fe80::1]:7331');
      expect(e.baseUrl, 'http://[fe80::1]:7331');
    });

    test('baseUrl 与 ws 地址拼得对', () {
      const e = BridgeEndpoint(host: '192.168.1.5', port: 7331, token: 'k');
      expect(e.baseUrl, 'http://192.168.1.5:7331');
      expect(e.webSocketUri.toString(), 'ws://192.168.1.5:7331/api/remote.mux');
    });
  });

  group('配对串解析：必须被拒绝的', () {
    void mustReject(String raw, String why) {
      expect(BridgePairing.parse(raw), isNull, reason: why);
    }

    test('空串 / 空白', () {
      mustReject('', '空串不是配对串');
      mustReject('   ', '纯空白同理');
    });

    test('scheme 不对', () {
      mustReject('https://192.168.1.23:7331?token=x', '别的 scheme 不该被当成我们的');
      mustReject('http://192.168.1.23:7331?token=x', 'http 不是配对串');
    });

    test('没有 host', () {
      mustReject('ondra://?token=x', '没有主机连不到任何地方');
      mustReject('ondra:192.168.1.23?token=x', 'host 跑到 path 里了，不接受');
    });

    test('缺 token / token 为空白', () {
      mustReject('ondra://192.168.1.23:7331', '空 token 等于不认证');
      mustReject('ondra://192.168.1.23:7331?token=', 'token 为空值同样不行');
      mustReject('ondra://192.168.1.23:7331?token=%20%20', 'token 只有空格不行');
    });

    test('端口越界', () {
      mustReject('ondra://192.168.1.23:0?token=x', '端口 0 不合法');
      mustReject('ondra://192.168.1.23:70000?token=x', '端口超过 65535');
    });

    test('完全不成形', () {
      mustReject('hello world', '不是 URI');
      mustReject('ondra://', '什么都没有');
    });
  });

  group('配对串编码', () {
    test('编解码往返一致', () {
      const e = BridgeEndpoint(host: '192.168.1.23', port: 7331, token: 'abc123');
      final back = BridgePairing.parse(BridgePairing.encode(e));
      expect(back, e);
    });

    test('IPv6 往返一致', () {
      const e = BridgeEndpoint(host: 'fe80::1', port: 9000, token: 'k');
      final back = BridgePairing.parse(BridgePairing.encode(e));
      expect(back, e);
    });

    test('token 里的特殊字符被编码回去', () {
      const e = BridgeEndpoint(host: '10.0.0.5', port: 7331, token: 'a+b/c=');
      final encoded = BridgePairing.encode(e);
      final back = BridgePairing.parse(encoded);
      expect(back!.token, 'a+b/c=');
    });
  });

  group('在线 / 离线判定', () {
    Duration ms(int v) => Duration(milliseconds: v);

    test('没连过 → 离线', () {
      final d = OfflineDecider();
      expect(d.isOffline(Duration.zero), isTrue);
      expect(d.everConnected, isFalse);
    });

    test('刚通信过 → 在线', () {
      final d = OfflineDecider(heartbeatTimeout: ms(15000));
      d.noteReachable(Duration.zero);
      expect(d.isOffline(ms(1000)), isFalse);
      expect(d.everConnected, isTrue);
    });

    test('正好等于超时边界 → 仍算在线（不闪断）', () {
      final d = OfflineDecider(heartbeatTimeout: ms(15000));
      d.noteReachable(Duration.zero);
      expect(d.isOffline(ms(15000)), isFalse, reason: '卡在阈值上判死会让 UI 反复闪「已断开」');
    });

    test('超过阈值 → 离线', () {
      final d = OfflineDecider(heartbeatTimeout: ms(15000));
      d.noteReachable(Duration.zero);
      expect(d.isOffline(ms(15001)), isTrue);
    });

    test('明确断线 → 立即离线，不等心跳', () {
      final d = OfflineDecider(heartbeatTimeout: ms(60000));
      d.noteReachable(Duration.zero);
      d.noteUnreachable();
      expect(d.isOffline(ms(1)), isTrue, reason: '链路已断，不该再显示在线');
      expect(d.everConnected, isTrue, reason: '连过就是连过，文案要能区分');
    });

    test('时钟倒退不据此判离线', () {
      final d = OfflineDecider(heartbeatTimeout: ms(15000));
      d.noteReachable(ms(5000));
      expect(d.isOffline(ms(100)), isFalse);
    });

    test('silenceFor 给出诊断时长，且不为负', () {
      final d = OfflineDecider();
      expect(d.silenceFor(ms(100)), Duration.zero);
      d.noteReachable(Duration.zero);
      expect(d.silenceFor(ms(3000)), ms(3000));
      expect(d.silenceFor(ms(-500)), Duration.zero);
    });

    test('恢复通信后重新在线', () {
      final d = OfflineDecider(heartbeatTimeout: ms(1000));
      d.noteReachable(Duration.zero);
      expect(d.isOffline(ms(2000)), isTrue);
      d.noteReachable(ms(2000));
      expect(d.isOffline(ms(2500)), isFalse);
    });
  });
}