// Помощник тестов-скриншотов: настоящие шрифты (Roboto + Material Icons), размер телефона,
// статичный фон вместо карты и ответы API без сети. Скриншоты: flutter test --update-goldens test/screenshots_test.dart
import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:taxi_core/taxi_core.dart';

Future<void> loadRealFonts() async {
  final root = Platform.environment['FLUTTER_ROOT'] ?? '';
  final dir = Directory('$root/bin/cache/artifacts/material_fonts');
  if (!dir.existsSync()) return;
  Future<ByteData> read(File f) async => ByteData.view((await f.readAsBytes()).buffer);
  final roboto = FontLoader('Roboto');
  for (final f in dir.listSync().whereType<File>()) {
    final n = f.uri.pathSegments.last;
    if (n.startsWith('Roboto-') && n.endsWith('.ttf')) roboto.addFont(read(f));
    if (n.startsWith('MaterialIcons')) await (FontLoader('MaterialIcons')..addFont(read(f))).load();
  }
  await roboto.load();
}

/// Телефон 390×844 pt (@3x).
void phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(1170, 2532);
  tester.view.devicePixelRatio = 3;
  debugDisableShadows = false; // в тестах тени по умолчанию рисуются чёрной рамкой; вернуть в конце съёмки
  addTearDown(tester.view.reset);
}

/// Нарисованный «город» вместо карты: в тестах нет сети и платформенных видов карт.
void fakeMap() {
  TaxiMap.debugBackground = (night) => CustomPaint(painter: _CityPainter(night), child: const SizedBox.expand());
}

class _CityPainter extends CustomPainter {
  final bool night;
  _CityPainter(this.night);
  @override
  void paint(Canvas c, Size s) {
    final dark = night;
    c.drawRect(Offset.zero & s, Paint()..color = dark ? const Color(0xFF1B2230) : const Color(0xFFEDEFF2));
    final block = Paint()..color = dark ? const Color(0xFF222B3A) : const Color(0xFFE2E5EA);
    for (double y = 10; y < s.height; y += 110) {
      for (double x = 10; x < s.width; x += 120) {
        c.drawRRect(RRect.fromRectAndRadius(Rect.fromLTWH(x, y, 96, 88), const Radius.circular(6)), block);
      }
    }
    final park = Paint()..color = dark ? const Color(0xFF1E3326) : const Color(0xFFCFE9D3);
    c.drawRRect(RRect.fromRectAndRadius(Rect.fromLTWH(s.width * .55, s.height * .18, 150, 120), const Radius.circular(10)), park);
    final road = Paint()..color = dark ? const Color(0xFF39445A) : Colors.white..strokeWidth = 12;
    c.drawLine(Offset(0, s.height * .42), Offset(s.width, s.height * .30), road);
    c.drawLine(Offset(s.width * .3, 0), Offset(s.width * .45, s.height), road);
    final route = Paint()..color = const Color(0xFF1E6BFF)..strokeWidth = 6..strokeCap = StrokeCap.round..style = PaintingStyle.stroke;
    final p = Path()..moveTo(s.width * .4, s.height * .36)..lineTo(s.width * .52, s.height * .33)..lineTo(s.width * .7, s.height * .26);
    c.drawPath(p, route);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

/// Ответы API без сети: путь → данные; остальное — пустой ответ.
void fakeApi(Api api, Map<String, dynamic> routes) {
  api.dio.interceptors.insert(0, InterceptorsWrapper(onRequest: (o, h) {
    final key = routes.keys.firstWhere((k) => o.path.contains(k), orElse: () => '');
    h.resolve(Response(requestOptions: o, statusCode: 200, data: key.isEmpty ? null : routes[key]));
  }));
}

/// Плагины без нативной части: геолокация не отвечает, остальное — пустой ответ.
void mutePlugins() {
  final m = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  for (final ch in ['flutter.baseflow.com/geolocator', 'flutter.baseflow.com/geolocator_android', 'flutter_tts',
    'plugins.it_nomads.com/flutter_secure_storage', 'dev.fluttercommunity.plus/battery', 'plugins.flutter.io/url_launcher',
    'com.llfbandit.record/messages', 'xyz.luan/audioplayers', 'xyz.luan/audioplayers.global']) {
    m.setMockMethodCallHandler(MethodChannel(ch), (call) {
      if (ch.contains('geolocator')) return Completer<Object?>().future; // «ждём разрешение» — экран остаётся как есть
      return Future.value(null);
    });
  }
}


/// В тестах у кнопок с собственным textStyle нет fontFamily (на телефоне — системный шрифт, в тестах — квадраты Ahem).
ThemeData withTestFont(ThemeData t) {
  final st = t.elevatedButtonTheme.style;
  final ts = st?.textStyle?.resolve(<WidgetState>{});
  if (st == null || ts == null) return t;
  return t.copyWith(elevatedButtonTheme: ElevatedButtonThemeData(style: st.copyWith(textStyle: WidgetStatePropertyAll(ts.copyWith(fontFamily: 'Roboto')))));
}
