import 'model_warmup_controller.dart';

export 'model_warmup_controller.dart';

/// 应用级预热状态。启动装配层只在本地模型会被使用时触发它。
///
/// P1 后 `ModelRuntimeBinding` 已拆除；P2 起由 `magpie.probe()` 的可用来源
/// 通过 [startWarmupFromSources] 接入。不能用静态全局传输，否则重连时预热
/// 会打到上一条已经关闭的连接。
final ModelWarmupController modelWarmup = ModelWarmupController(
  run: (_) async => throw StateError('模型预热尚未接入真实内核会话'),
);

/// `magpie.probe()` 返回的一条来源在 Dart 侧的最小投影。
///
/// 这里只认「可用 + 端点 + 模型」三件事；分支是谁（llamacpp / ofm / external）
/// 属于插件域，Dart 侧不猜、也不据此选路。
class ModelWarmupSource {
  const ModelWarmupSource({
    required this.name,
    required this.baseUrl,
    required this.model,
    this.available = true,
    this.apiKey,
  });

  final String name;
  final String baseUrl;
  final String model;
  final bool available;
  final String? apiKey;
}

/// 预热对象 = `magpie.probe()` 里第一条真正可用的来源。
///
/// `available=false` 的分支可能是冷却中、缺凭据或未装运行时；它们不能成为
/// 预热目标——打到坏端点只会把状态机标成 failed，用户首句仍要等冷启动。
/// 没有可用来源时返回 null，调用方保持 idle，不制造失败提示。
ModelWarmupSource? firstAvailableWarmupSource(
  Iterable<ModelWarmupSource> sources,
) {
  for (final source in sources) {
    if (!source.available) continue;
    if (source.baseUrl.trim().isEmpty || source.model.trim().isEmpty) continue;
    return source;
  }
  return null;
}

/// 从探针结果里选源并启动预热；不等待实际生成（本地冷启动可达 30s）。
Future<void> startWarmupFromSources(
  Iterable<ModelWarmupSource> sources, {
  required ModelWarmupController controller,
  required ModelWarmupRunner run,
}) async {
  final source = firstAvailableWarmupSource(sources);
  if (source == null) return;
  await controller.start(
    ModelWarmupRequest(
      baseUrl: source.baseUrl,
      model: source.model,
      apiKey: source.apiKey,
      run: run,
    ),
  );
}
