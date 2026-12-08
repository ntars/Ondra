import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:ondra/app/ondra_app.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ui/chassis.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ui/shell_state.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-chat/ui/ambient_rail.dart';
import 'package:ondra/app/platform_actions_io.dart';
import 'package:ondra/app/prefs.dart';
import 'package:ondra/design/tokens.dart';
import 'package:ondra/plugins/ondra-core/ondra-ui/ondra-settings/ui/settings_client.dart';

void main() {
  testWidgets('changing font with a draft in the desktop chat field', (
    t,
  ) async {
    final h = Directory.systemTemp.createTempSync('ondra-font-');
    setPrefHome(h.path);
    PlatformActions.probe = const PlatformActionsProbe();
    t.view.physicalSize = const Size(1280, 800);
    t.view.devicePixelRatio = 1;
    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    try {
      settingsClient.load();
      await t.pumpWidget(const OndraApp());
      await t.pump(const Duration(milliseconds: 900));
      await t.pump(const Duration(milliseconds: 250));
      final state = ShellScope.of(t.element(find.byType(OndraChassis)));
      state.railOpen = true;
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      final field = find.descendant(
        of: find.byType(OndraAmbientRail),
        matching: find.byType(TextField),
      );
      expect(field, findsOneWidget);
      const draft = '还没发送的合成草稿';
      await t.enterText(field, draft);
      final controller = t.widget<TextField>(field).controller!;
      controller.selection = const TextSelection.collapsed(offset: 2);
      state.settingsOpen = true;
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      final withSettings = t.widget<TextField>(field).controller!.text;
      final applied = await settingsClient.set('general.fontFamily', 'serif');
      await t.pump();
      final resumedAfterBoot = find.byType(OndraChassis).evaluate().isEmpty;
      await t.pump(const Duration(milliseconds: 900));
      await t.pump(const Duration(milliseconds: 250));
      state.settingsOpen = false;
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      final updated = t.widget<TextField>(field);
      expect(updated.controller, same(controller));
      expect(updated.controller!.selection.extentOffset, 2);
      expect(updated.style?.fontFamily, 'Songti SC');
      final after = updated.controller!.text;
      expect(
        [
          withSettings == draft,
          applied,
          ondraFontFamily,
          resumedAfterBoot,
          after,
        ],
        [true, true, 'Songti SC', false, draft],
      );
      await t.pumpWidget(const SizedBox());
      await t.pump(const Duration(seconds: 1));
    } finally {
      debugDefaultTargetPlatformOverride = null;
      PlatformActions.probe = null;
      setPrefHome(null);
      t.view.reset();
      h.deleteSync(recursive: true);
    }
  });
}
