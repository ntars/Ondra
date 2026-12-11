class IndependentChat {
  const IndependentChat._();

  static bool get active => false;
  static bool get supported => false;
  static Future<bool> exists() async => false;
  static Future<void> open() async {}
  static void claim() {}
}
