// Адрес сервера в приложении: сохранение, проверка и автопоиск сервера в Wi-Fi сети.
// Сервер в офисе (Windows/Docker) слушает порт 3000 (API) и 8080 (панель, она же проксирует API).
// «localhost» в телефоне — это сам телефон, поэтому такой адрес заменяется поиском в сети.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'config.dart';
import 'i18n.dart';
import 'maps.dart';
import 'theme.dart';

class ServerConfig {
  static const _key = 'server_url';
  static const ports = [3000, 8080];

  /// Адрес из сборки (--dart-define=API_URL), например https://supertaxiuz.uz.
  static const buildUrl = String.fromEnvironment('API_URL', defaultValue: 'http://10.0.2.2:3000');

  /// Адрес, сохранённый в телефоне, заменяет адрес из сборки. Вызывать до создания Api.
  static Future<void> load() async {
    final saved = (await SharedPreferences.getInstance()).getString(_key);
    if (saved == null || saved.isEmpty || saved == AppConfig.apiUrl) return;
    // В телефоне сохранён адрес офисной сети (192.168.x.x), а в сборке — публичный домен https.
    // В офисном Wi-Fi работает первый, в мобильном интернете — только второй: берём тот, что отвечает.
    if (isLan(saved) && AppConfig.apiUrl.startsWith('https://')) {
      const t = Duration(milliseconds: 2500);
      final ok = await Future.wait([check(saved, timeout: t), check(AppConfig.apiUrl, timeout: t)]);
      if (ok[0]) AppConfig.apiUrl = saved; // офисная сеть доступна — она быстрее
      return; // иначе остаётся домен из сборки
    }
    AppConfig.apiUrl = saved;
  }

  /// Адрес в локальной сети (192.168.x.x, 10.x.x.x, 172.16–31.x.x).
  static bool isLan(String u) {
    final host = Uri.tryParse(u)?.host ?? '';
    return _private(host);
  }

  /// «192.168.1.5:8080» → «http://192.168.1.5:8080»; убирает «/» и «/api» в конце.
  static String normalize(String input) {
    var u = input.trim().replaceAll(RegExp(r'\s'), '');
    if (u.isEmpty) return u;
    if (!RegExp(r'^https?://', caseSensitive: false).hasMatch(u)) u = 'http://$u';
    u = u.replaceAll(RegExp(r'/+$'), '').replaceAll(RegExp(r'/api$'), '');
    return u;
  }

  static bool isLocal(String u) => RegExp(r'//(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.0\.2\.2)(:|/|$)').hasMatch(u);

  /// Отвечает ли по адресу сервер SuperTaxi (публичный /api/maps/config возвращает JSON).
  static Future<bool> check(String url, {Duration timeout = const Duration(seconds: 4)}) async {
    final c = HttpClient()..connectionTimeout = timeout;
    try {
      final rq = await c.getUrl(Uri.parse('$url/api/maps/config')).timeout(timeout);
      final rs = await rq.close().timeout(timeout);
      final body = await rs.transform(utf8.decoder).join().timeout(timeout);
      return rs.statusCode == 200 && body.trimLeft().startsWith('{');
    } catch (_) {
      return false;
    } finally {
      c.close(force: true);
    }
  }

  static bool _private(String ip) =>
      ip.startsWith('192.168.') || ip.startsWith('10.') || RegExp(r'^172\.(1[6-9]|2\d|3[01])\.').hasMatch(ip);

  /// Ищет сервер в сети телефона: все адреса x.x.x.1–254 на портах 3000 и 8080.
  static Future<String?> discover({void Function(String)? progress}) async {
    final nets = <String>[];
    for (final i in await NetworkInterface.list(type: InternetAddressType.IPv4)) {
      for (final a in i.addresses) {
        final ip = a.address;
        if (_private(ip)) nets.add(ip.substring(0, ip.lastIndexOf('.')));
      }
    }
    if (nets.isEmpty) return null;
    for (final net in nets.toSet()) {
      for (final port in ports) {
        progress?.call('$net.*:$port');
        // сначала быстрый TCP-«стук» по всем адресам, потом проверка ответивших
        final open = <String>[];
        for (var start = 1; start <= 254; start += 64) {
          final batch = [for (var h = start; h < start + 64 && h <= 254; h++) '$net.$h'];
          await Future.wait(batch.map((host) async {
            try {
              final s = await Socket.connect(host, port, timeout: const Duration(milliseconds: 700));
              s.destroy();
              open.add(host);
            } catch (_) {}
          }));
        }
        for (final host in open) {
          final url = 'http://$host:$port';
          if (await check(url)) return url;
        }
      }
    }
    return null;
  }

  /// Сохраняет адрес и переключает на него уже созданный Api (и карту).
  static Future<void> apply(String url, {Api? api}) async {
    await (await SharedPreferences.getInstance()).setString(_key, url);
    AppConfig.apiUrl = url;
    if (api != null) {
      api.rebase();
      unawaited(MapProviderConfig.load(api));
    }
  }
}

/// Окно «Адрес сервера»: ввод, «Найти автоматически», проверка перед сохранением.
/// Возвращает сохранённый адрес или null.
Future<String?> showServerDialog(BuildContext context, {Api? api, Future<void> Function(String url)? onSave}) =>
    showDialog<String>(context: context, builder: (_) => _ServerDialog(api: api, onSave: onSave));

class _ServerDialog extends StatefulWidget {
  final Api? api;
  final Future<void> Function(String url)? onSave;
  const _ServerDialog({this.api, this.onSave});
  @override
  State<_ServerDialog> createState() => _ServerDialogState();
}

class _ServerDialogState extends State<_ServerDialog> {
  late final _ctrl = TextEditingController(text: AppConfig.apiUrl);
  String? _status;
  bool _ok = false;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    // адрес из сборки «localhost» или не отвечает — сразу ищем сервер в сети
    if (ServerConfig.isLocal(AppConfig.apiUrl)) WidgetsBinding.instance.addPostFrameCallback((_) => _find());
  }

  Future<void> _find() async {
    setState(() { _busy = true; _ok = false; _status = t('Ищу сервер в Wi-Fi сети…'); });
    final url = await ServerConfig.discover(progress: (p) { if (mounted) setState(() => _status = t('Ищу сервер: {p0}', {'p0': p})); });
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (url != null) {
        _ctrl.text = url;
        _ok = true;
        _status = t('Сервер найден: {p0}', {'p0': url});
      } else {
        _status = t('Сервер не найден. Телефон и компьютер должны быть в одной Wi-Fi сети, на компьютере запущен start-windows.bat. Впишите адрес вручную (ipconfig → IPv4).');
      }
    });
  }

  Future<void> _save() async {
    final url = ServerConfig.normalize(_ctrl.text);
    if (url.isEmpty) return;
    if (ServerConfig.isLocal(url)) {
      setState(() => _status = t('localhost — это сам телефон. Ищу компьютер с сервером в сети…'));
      return _find();
    }
    setState(() { _busy = true; _status = t('Проверяю {p0}…', {'p0': url}); });
    final ok = await ServerConfig.check(url);
    if (!mounted) return;
    if (!ok) {
      setState(() {
        _busy = false;
        _ok = false;
        _status = t('Сервер по адресу {p0} не отвечает. Проверьте IP компьютера (ipconfig), порт 3000 или 8080 и брандмауэр Windows.', {'p0': url});
      });
      return;
    }
    await ServerConfig.apply(url, api: widget.api);
    if (widget.onSave != null) await widget.onSave!(url);
    if (mounted) Navigator.pop(context, url);
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: Text(t('Адрес сервера')),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          TextField(
            controller: _ctrl,
            keyboardType: TextInputType.url,
            autocorrect: false,
            decoration: const InputDecoration(hintText: 'https://supertaxiuz.uz', prefixIcon: Icon(Icons.dns_outlined)),
            onSubmitted: (_) => _save(),
          ),
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: _busy ? null : _find,
            icon: const Icon(Icons.wifi_find),
            label: Text(t('Найти автоматически')),
          ),
          if (ServerConfig.buildUrl.startsWith('https://'))
            TextButton.icon(
              onPressed: _busy ? null : () { _ctrl.text = ServerConfig.buildUrl; _save(); },
              icon: const Icon(Icons.public),
              label: Text('${t('Адрес по умолчанию')}: ${Uri.parse(ServerConfig.buildUrl).host}'),
            ),
          if (_status != null) ...[
            const SizedBox(height: 10),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (_busy)
                const Padding(padding: EdgeInsets.only(right: 8, top: 2), child: SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)))
              else
                Padding(padding: const EdgeInsets.only(right: 6), child: Icon(_ok ? Icons.check_circle : Icons.info_outline, size: 18, color: _ok ? AppColors.success : AppColors.muted)),
              Expanded(child: Text(_status!, style: TextStyle(fontSize: 12.5, color: _ok ? AppColors.success : AppColors.muted))),
            ]),
          ],
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: Text(t('Отмена'))),
          ElevatedButton(onPressed: _busy ? null : _save, child: Text(t('Сохранить'))),
        ],
      );
}
