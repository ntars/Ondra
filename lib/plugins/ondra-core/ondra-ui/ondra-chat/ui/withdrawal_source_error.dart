/// The SDK currently transports plugin exceptions as strings with code UNKNOWN.
class WithdrawalSourceUnavailable implements Exception {
  const WithdrawalSourceUnavailable();

  static const message = '旧版撤回记录缺少可核实的原话。已暂停发送，你仍可在本机查看历史。';

  static bool matches(String message) =>
      message.startsWith('[ONDRA_WITHDRAWAL_SOURCE_MISSING] ') ||
      message.startsWith('旧版撤回记录缺少可核实的原话，当前资料已暂停发送。');

  @override
  String toString() => message;
}
