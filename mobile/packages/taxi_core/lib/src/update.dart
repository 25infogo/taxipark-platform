// Обновление приложения: проверка версии, баннер «Обновить», принудительное обновление.
//
// Когда проверяется:
//   • при запуске и при возврате приложения на экран;
//   • каждые 30 минут;
//   • мгновенно — по событию app:update из Socket.IO, когда оператор публикует новую версию.
// Android: APK скачивается и устанавливается из приложения (ota_update). iOS: переход в App Store / TestFlight.
// Если сборка ниже minBuild (исправление безопасности) — показывается блокирующий экран.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:ota_update/ota_update.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'i18n.dart';
import 'theme.dart';

class UpdateInfo {
  final String version;
  final int build;
  final bool force;
  final String? url, changelog;
  const UpdateInfo(this.version, this.build, this.force, this.url, this.changelog);
}

class UpdateService extends ChangeNotifier with WidgetsBindingObserver {
  final Api api;
  final Realtime rt;
  final String app; // driver | client | route
  UpdateService(this.api, this.rt, this.app);

  String currentVersion = '';
  int currentBuild = 0;
  UpdateInfo? available;
  double? progress; // 0..1 во время скачивания APK
  String? error;
  Timer? _timer;
  StreamSubscription? _sub;

  String get platform => Platform.isIOS ? 'ios' : 'android';

  /// Вызывается до runApp: заполняет заголовки версии для всех запросов к API.
  static Future<void> initHeaders() async {
    final info = await PackageInfo.fromPlatform();
    appHeaders['X-App-Version'] = info.version;
    appHeaders['X-App-Build'] = info.buildNumber;
    appHeaders['X-App-Platform'] = Platform.isIOS ? 'ios' : 'android';
  }

  bool _started = false;

  Future<void> start() async {
    if (_started) return;
    _started = true;
    final info = await PackageInfo.fromPlatform();
    currentVersion = info.version;
    currentBuild = int.tryParse(info.buildNumber) ?? 0;
    WidgetsBinding.instance.addObserver(this);
    _sub = rt.on('app:update').listen((d) {
      if (d['app'] == app && d['platform'] == platform) check();
    });
    _timer = Timer.periodic(const Duration(minutes: 30), (_) => check());
    await check();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) check();
  }

  Future<UpdateInfo?> check() async {
    try {
      final r = await api.get('/app/version', {'app': app, 'platform': platform, 'build': currentBuild});
      available = r['updateAvailable'] == true
          ? UpdateInfo(r['latestVersion'], r['latestBuild'], r['force'] == true, r['url'], r['changelog'])
          : null;
      notifyListeners();
    } catch (_) {/* нет сети — проверим позже */}
    return available;
  }

  Future<void> install() async {
    final u = available;
    if (u?.url == null) return;
    error = null;
    if (Platform.isIOS || !u!.url!.endsWith('.apk')) {
      await launchUrl(Uri.parse(u!.url!), mode: LaunchMode.externalApplication);
      return;
    }
    progress = 0;
    notifyListeners();
    try {
      OtaUpdate().execute(u.url!, destinationFilename: 'taxipark-$app-${u.version}.apk').listen((e) {
        switch (e.status) {
          case OtaStatus.DOWNLOADING:
            progress = (double.tryParse(e.value ?? '0') ?? 0) / 100;
            break;
          case OtaStatus.INSTALLING:
            progress = 1;
            break;
          default:
            if (e.status.toString().contains('ERROR')) {
              error = t('Не удалось скачать обновление');
              progress = null;
            }
        }
        notifyListeners();
      });
    } catch (_) {
      // запасной путь — скачать через браузер
      progress = null;
      await launchUrl(Uri.parse(u.url!), mode: LaunchMode.externalApplication);
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    _sub?.cancel();
    super.dispose();
  }
}

/// Обёртка над главным экраном: баннер «Доступно обновление» или блокирующий экран при обязательном обновлении.
/// Закрытый баннер не исчезает, а сворачивается в постоянную кнопку обновления у правого края экрана —
/// пока обновление не установлено, кнопка видна всегда.
class UpdateGate extends StatefulWidget {
  final UpdateService service;
  final Widget child;
  const UpdateGate({super.key, required this.service, required this.child});
  @override
  State<UpdateGate> createState() => _UpdateGateState();
}

class _UpdateGateState extends State<UpdateGate> {
  bool collapsed = false;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: widget.service,
        builder: (context, _) {
          final s = widget.service;
          final u = s.available;
          if (u != null && u.force) return _ForceUpdate(service: s);
          final pad = MediaQuery.of(context).padding;
          return Stack(children: [
            widget.child,
            if (u != null && !collapsed)
              Positioned(
                left: 12, right: 12, bottom: pad.bottom + 8,
                child: _Banner(service: s, onCollapse: () => setState(() => collapsed = true)),
              ),
            if (u != null && collapsed)
              Positioned(
                right: 12, top: pad.top + 68,
                child: _UpdateFab(service: s, onExpand: () => setState(() => collapsed = false)),
              ),
          ]);
        },
      );
}

/// Свёрнутое напоминание: круглая кнопка с прогрессом загрузки; нажатие — обновить, долгое — развернуть баннер.
class _UpdateFab extends StatelessWidget {
  final UpdateService service;
  final VoidCallback onExpand;
  const _UpdateFab({required this.service, required this.onExpand});
  @override
  Widget build(BuildContext context) {
    final p = service.progress;
    return Tooltip(
      message: '${t('Доступна версия')} ${service.available!.version}',
      child: Material(
        color: AppColors.ink,
        shape: const CircleBorder(),
        elevation: 6,
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: p == null ? service.install : null,
          onLongPress: onExpand,
          child: SizedBox(
            width: 48, height: 48,
            child: Stack(alignment: Alignment.center, children: [
              if (p != null) CircularProgressIndicator(value: p, strokeWidth: 3, color: AppColors.accent),
              const Icon(Icons.system_update, color: AppColors.accent),
              Positioned(top: 8, right: 8, child: Container(width: 9, height: 9,
                  decoration: const BoxDecoration(color: AppColors.danger, shape: BoxShape.circle))),
            ]),
          ),
        ),
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  final UpdateService service;
  final VoidCallback onCollapse;
  const _Banner({required this.service, required this.onCollapse});
  @override
  Widget build(BuildContext context) {
    final s = service;
    final u = s.available!;
    return Material(
      elevation: 6,
      borderRadius: BorderRadius.circular(16),
      color: AppColors.ink,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 8, 10),
        child: Row(children: [
          Expanded(
            child: Text(
              s.progress != null ? '${t('Загрузка обновления')} ${(s.progress! * 100).round()}%' : '${t('Доступна версия')} ${u.version}',
              style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600),
            ),
          ),
          if (s.progress == null)
            TextButton(onPressed: s.install, child: Text(t('Обновить'), style: const TextStyle(color: AppColors.accent))),
          IconButton(icon: const Icon(Icons.expand_more, color: Colors.white54), tooltip: t('Свернуть'), onPressed: onCollapse),
        ]),
      ),
    );
  }
}

class _ForceUpdate extends StatelessWidget {
  final UpdateService service;
  const _ForceUpdate({required this.service});
  @override
  Widget build(BuildContext context) {
    final u = service.available!;
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Spacer(),
            const Icon(Icons.system_update, size: 72, color: AppColors.accentDark),
            const SizedBox(height: 16),
            Text(t('Требуется обновление'), textAlign: TextAlign.center,
                style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            Text('${t('Установите версию')} ${u.version}. ${t('Текущая версия больше не поддерживается из соображений безопасности.')}',
                textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
            if (u.changelog != null) ...[
              const SizedBox(height: 16),
              Text(u.changelog!, textAlign: TextAlign.center),
            ],
            const Spacer(),
            if (service.progress != null) ...[
              LinearProgressIndicator(value: service.progress, minHeight: 6),
              const SizedBox(height: 8),
              Text('${(service.progress! * 100).round()}%', textAlign: TextAlign.center),
            ] else
              ElevatedButton(onPressed: service.install, child: Text(t('Обновить'))),
            if (service.error != null) Text(service.error!, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.danger)),
          ]),
        ),
      ),
    );
  }
}

/// Пункт меню «Обновления» — доступен всегда: проверить вручную и обновить.
class UpdateMenuTile extends StatelessWidget {
  final UpdateService service;
  const UpdateMenuTile({super.key, required this.service});
  @override
  Widget build(BuildContext context) => ListenableBuilder(
        listenable: service,
        builder: (context, _) => ListTile(
          leading: Icon(Icons.system_update, color: service.available != null ? AppColors.danger : null),
          title: Text(t('Обновить приложение')),
          subtitle: Text(service.available != null
              ? '${t('Доступна версия')} ${service.available!.version}'
              : '${t('Версия')} ${service.currentVersion} · ${t('актуальная')}'),
          onTap: () async {
            final u = await service.check();
            if (u != null) {
              await service.install();
            } else if (context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('У вас последняя версия'))));
            }
          },
        ),
      );
}
