// Локализация RU / UZ (латиница) / EN.
// Ключ перевода — русская строка: t('Ищем машину'). Нет перевода — показывается русский текст.
// Подстановки: t('Будет через {n} мин', {'n': 5}).
import 'dart:ui' as ui;

import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'i18n_table.dart';

class Lang extends ChangeNotifier {
  Lang._();
  static final instance = Lang._();
  static String code = 'ru';
  static const supported = ['ru', 'uz', 'en'];
  static const names = {'ru': 'Русский', 'uz': "O'zbekcha", 'en': 'English'};

  /// Язык: сохранённый выбор пользователя, иначе язык телефона, иначе русский.
  static Future<void> load() async {
    final prefs = await SharedPreferences.getInstance();
    final saved = prefs.getString('lang');
    final device = ui.PlatformDispatcher.instance.locale.languageCode;
    code = saved ?? (supported.contains(device) ? device : 'ru');
  }

  Future<void> set(String c) async {
    if (!supported.contains(c) || c == code) return;
    code = c;
    (await SharedPreferences.getInstance()).setString('lang', c);
    notifyListeners();
  }
}

String t(String ru, [Map<String, Object?>? args]) {
  var s = Lang.code == 'ru' ? ru : (Lang.code == 'uz' ? kUz[ru] : kEn[ru]) ?? ru;
  args?.forEach((k, v) => s = s.replaceAll('{$k}', '$v'));
  return s;
}
