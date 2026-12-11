import 'dart:async';
import 'dart:io';
import 'package:ondra/app/magpie_warmup.dart';

import 'package:flutter_test/flutter_test.dart';
import 'package:ondra/app/model_warmup.dart';

void main() {
  test('模型拒绝凭据时不把预热显示为就绪', () async {
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    addTearDown(() => server.close(force: true));
    server.listen((request) {
      request.response.statusCode = HttpStatus.unauthorized;
      request.response.close();
    });
    final request = ModelWarmupRequest(baseUrl: 'http://127.0.0.1:${server.port}', model: 'test');
    await expectLater(warmUpMagpie(request), throwsA(isA<StateError>()));
  });

  test('预热启动立即返回，后台完成后状态才变为 ready', () async {
    final gate = Completer<ModelWarmupResult>();
    final requests = <ModelWarmupRequest>[];
    final controller = ModelWarmupController(
      run: (request) {
        requests.add(request);
        return gate.future;
      },
    );
    const request = ModelWarmupRequest(
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'qwen3-coder-next',
    );

    await controller.start(request);
    // start 的 Future 已返回，但真实生成仍挂在 gate 上——这正是“不阻塞首帧”。
    expect(requests, hasLength(1));
    expect(controller.phase, ModelWarmupPhase.warming);

    gate.complete(const ModelWarmupResult(Duration(milliseconds: 31)));
    await Future<void>.delayed(Duration.zero);
    expect(controller.phase, ModelWarmupPhase.ready);
    expect(controller.duration, const Duration(milliseconds: 31));
  });

  test('同端点同模型去重，换模型后才重新预热', () async {
    var calls = 0;
    final controller = ModelWarmupController(
      run: (request) async {
        calls += 1;
        return const ModelWarmupResult(Duration(milliseconds: 1));
      },
    );
    const one = ModelWarmupRequest(
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'qwen3-coder-next',
    );
    const two = ModelWarmupRequest(
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'another-model',
    );

    await controller.start(one);
    await controller.start(one);
    await Future<void>.delayed(Duration.zero);
    expect(calls, 1);

    await controller.start(two);
    await Future<void>.delayed(Duration.zero);
    expect(calls, 2);
  });

  test('预热失败不改写内核状态，只暴露可解释的失败原因', () async {
    final controller = ModelWarmupController(
      run: (request) async => throw StateError('模型未加载'),
    );
    await controller.start(
      const ModelWarmupRequest(
        baseUrl: 'http://127.0.0.1:1234/v1',
        model: 'missing',
      ),
    );
    await Future<void>.delayed(Duration.zero);
    expect(controller.phase, ModelWarmupPhase.failed);
    expect(controller.error, contains('模型未加载'));
  });

  test('请求可注入当前真实传输层，避免预热落到已关闭的旧连接', () async {
    var calls = 0;
    final controller = ModelWarmupController(
      run: (_) async {
        calls += 100;
        return const ModelWarmupResult(Duration(milliseconds: 1));
      },
    );
    final request = ModelWarmupRequest(
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'qwen3-coder-next',
      run: (_) async {
        calls += 1;
        return const ModelWarmupResult(Duration(milliseconds: 7));
      },
    );

    await controller.start(request);
    await Future<void>.delayed(Duration.zero);

    expect(calls, 1);
    expect(controller.phase, ModelWarmupPhase.ready);
    expect(controller.duration, const Duration(milliseconds: 7));
  });

  test('预热对象取 magpie.probe() 的首条可用来源，跳过冷却与空端点', () async {
    final sources = [
      const ModelWarmupSource(
        name: 'cooling-down',
        baseUrl: 'http://127.0.0.1:1111/v1',
        model: 'm1',
        available: false,
      ),
      const ModelWarmupSource(name: 'no-endpoint', baseUrl: '', model: 'm2'),
      const ModelWarmupSource(
        name: 'first-available',
        baseUrl: 'http://127.0.0.1:2222/v1',
        model: 'qwen3-coder-next',
      ),
      const ModelWarmupSource(
        name: 'second-available',
        baseUrl: 'http://127.0.0.1:3333/v1',
        model: 'later',
      ),
    ];

    final picked = firstAvailableWarmupSource(sources);
    expect(picked?.name, 'first-available');
    expect(picked?.model, 'qwen3-coder-next');
    expect(firstAvailableWarmupSource(sources.take(2)), isNull);
    expect(firstAvailableWarmupSource(const []), isNull);
  });

  test('来源为空时不启动预热；有来源时把它的端点与模型交给控制器', () async {
    final requests = <ModelWarmupRequest>[];
    final controller = ModelWarmupController(
      run: (request) async {
        requests.add(request);
        return const ModelWarmupResult(Duration(milliseconds: 3));
      },
    );

    await startWarmupFromSources(
      const [
        ModelWarmupSource(
          name: 'offline',
          baseUrl: 'http://127.0.0.1:1111/v1',
          model: 'm1',
          available: false,
        ),
      ],
      controller: controller,
      run: (request) async {
        requests.add(request);
        return const ModelWarmupResult(Duration(milliseconds: 1));
      },
    );
    expect(requests, isEmpty);
    expect(controller.phase, ModelWarmupPhase.idle);

    await startWarmupFromSources(
      const [
        ModelWarmupSource(
          name: 'magpie-external',
          baseUrl: 'http://127.0.0.1:4444/v1',
          model: 'picked-model',
          apiKey: 'key',
        ),
      ],
      controller: controller,
      run: (request) async {
        requests.add(request);
        return const ModelWarmupResult(Duration(milliseconds: 3));
      },
    );
    expect(requests, hasLength(1));
    expect(requests.single.baseUrl, 'http://127.0.0.1:4444/v1');
    expect(requests.single.model, 'picked-model');
    expect(requests.single.apiKey, 'key');
    await Future<void>.delayed(Duration.zero);
    expect(controller.phase, ModelWarmupPhase.ready);
  });
}
