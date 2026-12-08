class ModelApiConnection {
  const ModelApiConnection(this.baseUrl, this.modelId);
  final String baseUrl;
  final String modelId;

  static ModelApiConnection? load() => null;
  static void useAutomatic() => throw UnsupportedError('需要桌面端');
  Future<void> save(String key) async => throw UnsupportedError('需要桌面端');
}
