import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../driver_state.dart';
import 'menu.dart';
import 'trips_screen.dart';
import 'offer_overlay.dart';
import 'taxi_license_screen.dart';
import 'documents_screen.dart';
import 'air_screen.dart';
import 'radio_screen.dart';

class DriverHomeScreen extends StatefulWidget {
  const DriverHomeScreen({super.key});
  @override
  State<DriverHomeScreen> createState() => _DriverHomeScreenState();
}

class _DriverHomeScreenState extends State<DriverHomeScreen> {
  TaxiMapController? _map;
  bool _follow = true;
  RouteInfo? _route;
  String? _routeKey;
  DateTime _routeAt = DateTime(2000);

  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    final o = s.order;
    final n = s.takeNotice();
    if (n != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) =>
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(n), behavior: SnackBarBehavior.floating)));
    }
    if (s.lastCompleted != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _showSummary(context, s.lastCompleted!));
    }
    _maybeRoute(s);
    if (_follow && _map != null && s.position != null) {
      MapService.moveTo(_map!, s.position!.latitude, s.position!.longitude, zoom: 16);
    }

    final objects = <MapItem>[
      if (s.position != null) MapObjects.car('me', s.position!.latitude, s.position!.longitude, s.position!.heading, 'assets/car.png'),
      if (o != null) MapObjects.pin('a', o.fromLat, o.fromLng, 'assets/pin_a.png'),
      if (o != null && o.toLat != null) MapObjects.pin('b', o.toLat!, o.toLng!, 'assets/pin_b.png'),
      if (_route != null && o != null) MapObjects.route('route', _route!.points),
    ];

    return Scaffold(
      drawer: const DriverMenu(),
      bottomNavigationBar: _BottomNav(unread: s.unreadDispatcher + s.radioUnread),
      body: Stack(children: [
        TaxiMap(
          nightMode: s.nightMap,
          onCreated: (c) {
            _map = c;
            MapService.moveTo(c, AppConfig.defaultLat, AppConfig.defaultLng, zoom: 14, animate: false);
          },
          items: objects,
          onCameraChanged: (lat, lng, finished, byUser) {
            if (byUser && _follow) setState(() => _follow = false);
          },
        ),
        // верхняя панель: меню, заработок за сегодня, баланс
        Positioned(
          top: MediaQuery.of(context).padding.top + 8,
          left: 12,
          right: 12,
          child: Container(
            padding: const EdgeInsets.fromLTRB(4, 6, 6, 6),
            decoration: BoxDecoration(color: AppColors.night.withAlpha(235), borderRadius: BorderRadius.circular(20),
                border: Border.all(color: AppColors.nightLine)),
            child: Row(children: [
              Builder(builder: (ctx) => IconButton(icon: const Icon(Icons.menu), onPressed: () => Scaffold.of(ctx).openDrawer())),
              const BrandLogo(dark: true, scale: .72),
              const Spacer(),
              _Round(icon: _follow ? Icons.navigation : Icons.navigation_outlined, onTap: () => setState(() => _follow = true)),
              const SizedBox(width: 8),
              Builder(builder: (ctx) => GestureDetector(
                    onTap: () => Scaffold.of(ctx).openDrawer(),
                    child: CircleAvatar(radius: 21, backgroundColor: AppColors.nightLine,
                        child: Text(((s.me?['name'] as String?) ?? '?').trim().characters.firstOrNull?.toUpperCase() ?? '?',
                            style: const TextStyle(fontWeight: FontWeight.w800, color: Colors.white))),
                  )),
            ]),
          ),
        ),
        Align(
          alignment: Alignment.bottomCenter,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (s.pendingAction != null)
              _Strip(color: AppColors.danger, icon: Icons.cloud_off,
                  text: t('Нет связи — «{p0}» отправится автоматически', {'p0': _actionName(s.pendingAction!)})),
            if (s.nextOrder != null)
              _Strip(color: AppColors.nightCard, icon: Icons.link,
                  text: t('Следующий заказ: {p0} · {p1}', {'p0': s.nextOrder!.fromAddress, 'p1': sum(s.nextOrder!.estimatedPrice)})),
            if (o == null && !s.online && s.blockers.isNotEmpty)
              for (final b in s.blockers.take(2))
                GestureDetector(
                  onTap: b['action'] == null ? null : () => openAdmissionAction(context, '${b['action']}'),
                  child: _Strip(
                    color: b['code'] == 'DOCS_PENDING' || b['code'] == 'PROFILE' || (b['code'] == 'LICENSE' && b['action'] == null)
                        ? const Color(0xFFD97706) : AppColors.danger,
                    icon: switch ('${b['action']}') { 'documents' => Icons.photo_camera_outlined, 'license' => Icons.verified_outlined, 'wallet' => Icons.account_balance_wallet_outlined, _ => Icons.info_outline },
                    text: '${b['message']}${b['action'] != null ? ' ›' : ''}',
                  ),
                )
            else if (o == null && s.license?['blockReason'] != null && !s.online)
              GestureDetector(
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const TaxiLicenseScreen())),
                child: _Strip(color: s.license?['status'] == 'PENDING' ? const Color(0xFFD97706) : AppColors.danger,
                    icon: Icons.verified_outlined, text: s.license!['blockReason']),
              )
            else if (o == null && s.license?['status'] == 'APPROVED' && (s.license?['daysLeft'] ?? 99) <= 14)
              GestureDetector(
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const TaxiLicenseScreen())),
                child: _Strip(color: const Color(0xFFD97706), icon: Icons.event,
                    text: t('Лицензия на такси истекает через {p0} дн. — продлите заранее', {'p0': s.license?['daysLeft']})),
              ),
            if (o == null && s.online && s.airMode != 'AUTO')
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
                child: ElevatedButton.icon(
                  style: ElevatedButton.styleFrom(backgroundColor: AppColors.nightCard, foregroundColor: Colors.white),
                  icon: const Icon(Icons.cell_tower),
                  label: Text(t('Эфир · {p0} {p1}', {'p0': s.air.length, 'p1': s.air.isEmpty ? '' : t('· ближайший {p0}', {'p0': km(s.air.first.pickupDistanceM)})})),
                  onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const AirScreen())),
                ),
              ),
            o != null ? _ActiveOrderPanel(order: o) : _LinePanel(online: s.online),
          ]),
        ),
        // SuperTaxi: подсказка следующего манёвра по маршруту (свой OSRM) — во встроенной карте
        if (o != null && s.position != null && _nextStep(s) != null)
          Positioned(
            top: MediaQuery.of(context).padding.top + 76,
            left: 12,
            right: 12,
            child: _ManeuverBanner(step: _nextStep(s)!, distanceM: _distM(s.position!.latitude, s.position!.longitude, _nextStep(s)!.at)),
          ),
        if (s.offer != null) Positioned.fill(child: OfferOverlay(offer: s.offer!)),
      ]),
    );
  }

  /// Маршрут: к клиенту (ASSIGNED) или к точке назначения (IN_PROGRESS); обновляется раз в 30 секунд.
  void _maybeRoute(DriverState s) {
    final o = s.order;
    if (o == null || s.position == null) {
      _route = null;
      _routeKey = null;
      return;
    }
    final key = '${o.id}:${o.status.name}';
    if (key == _routeKey && DateTime.now().difference(_routeAt).inSeconds < 30) return;
    _routeKey = key;
    _routeAt = DateTime.now();
    final me = toPoint(s.position!.latitude, s.position!.longitude);
    final target = o.status == OrderStatus.IN_PROGRESS
        ? (o.toLat != null ? toPoint(o.toLat!, o.toLng!) : null)
        : toPoint(o.fromLat, o.fromLng);
    if (target == null) return;
    MapService.drivingRoute([me, target], steps: true).then((r) {
      if (mounted) setState(() => _route = r);
    });
  }

  /// Следующий манёвр: первый после старта; уже пройденный (ближе 25 м) — пропускается.
  RouteStep? _nextStep(DriverState s) {
    final steps = _route?.steps ?? const <RouteStep>[];
    if (steps.length < 2 || s.position == null) return null;
    for (final st in steps.skip(1)) {
      if (_distM(s.position!.latitude, s.position!.longitude, st.at) > 25 || st.type == 'arrive') return st;
    }
    return null;
  }

  static int _distM(double lat, double lng, MapPoint p) {
    const r = 6371000.0;
    final dLat = (p.lat - lat) * math.pi / 180, dLng = (p.lng - lng) * math.pi / 180;
    final a = math.sin(dLat / 2) * math.sin(dLat / 2) +
        math.cos(lat * math.pi / 180) * math.cos(p.lat * math.pi / 180) * math.sin(dLng / 2) * math.sin(dLng / 2);
    return (2 * r * math.asin(math.sqrt(a))).round();
  }

  bool _summaryShown = false;
  Future<void> _showSummary(BuildContext context, Order o) async {
    if (_summaryShown) return;
    _summaryShown = true;
    final s = context.read<DriverState>();
    var rating = 5;
    await showModalBottomSheet(
      context: context,
      isDismissible: false,
      enableDrag: false,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, set) => SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text(o.isCash ? t('Получите с клиента') : t('Оплата картой'),
                  style: const TextStyle(fontSize: 18, color: AppColors.muted), textAlign: TextAlign.center),
              Text(sum(o.toPay ?? 0),
                  style: const TextStyle(fontSize: 40, fontWeight: FontWeight.w800), textAlign: TextAlign.center),
              const SizedBox(height: 8),
              Text(t('Стоимость поездки {p0}{p1} · комиссия {p2}', {'p0': sum(o.finalPrice ?? 0), 'p1': o.discount + o.bonusUsed > 0 ? t(' · скидку {p0} компенсирует парк', {'p0': sum(o.discount + o.bonusUsed)}) : '', 'p2': sum(o.commission ?? 0)}),
                  textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
              const SizedBox(height: 16),
              Text(t('Оцените пассажира'), textAlign: TextAlign.center),
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                for (var i = 1; i <= 5; i++)
                  IconButton(iconSize: 36,
                      icon: Icon(i <= rating ? Icons.star_rounded : Icons.star_outline_rounded, color: AppColors.accentDark),
                      onPressed: () => set(() => rating = i)),
              ]),
              const SizedBox(height: 8),
              ElevatedButton(onPressed: () => Navigator.pop(ctx), child: Text(t('Готово'))),
            ]),
          ),
        ),
      ),
    );
    await s.rateClient(rating).catchError((_) {});
    _summaryShown = false;
  }
}

String _actionName(String a) => switch (a) {
      'arrived' => t('На месте'), 'start' => t('Начать поездку'), 'complete' => t('Завершить'), 'cancel' => t('Отказ'), _ => a,
    };

class _Strip extends StatelessWidget {
  final Color color;
  final IconData icon;
  final String text;
  const _Strip({required this.color, required this.icon, required this.text});
  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(14)),
        child: Row(children: [
          Icon(icon, color: Colors.white, size: 18),
          const SizedBox(width: 8),
          Expanded(child: Text(text, style: const TextStyle(color: Colors.white), maxLines: 2, overflow: TextOverflow.ellipsis)),
        ]),
      );
}

/// Главная водителя (макет SuperTaxi): карточка «Онлайн» с переключателем и три показателя дня.
class _LinePanel extends StatelessWidget {
  final bool online;
  const _LinePanel({required this.online});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    final today = s.stats?['today'] as Map?;
    final balance = s.stats?['balance'] as int? ?? 0;
    final rating = double.tryParse('${s.me?['rating'] ?? 5}') ?? 5;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 10, 12),
          decoration: BoxDecoration(
            color: online ? const Color(0x2622C55E) : AppColors.night,
            borderRadius: BorderRadius.circular(18),
            border: Border.all(color: online ? AppColors.success : AppColors.nightLine),
          ),
          child: Row(children: [
            Container(width: 12, height: 12,
                decoration: BoxDecoration(color: online ? AppColors.success : AppColors.muted, shape: BoxShape.circle)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(online ? t('Онлайн') : t('Офлайн'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
                Text(!online ? t('Выйдите на линию, чтобы получать заказы')
                    : s.onBreak ? t('Перерыв {p0} мин — заказы не приходят', {'p0': DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch(s.breakSince!)).inMinutes})
                    : switch (s.airMode) {
                        'AIR' => t('Режим «Эфир»: выбирайте заказы сами'),
                        'HYBRID' => t('Ожидайте предложение или берите заказы из эфира'),
                        _ => t('Ожидайте заказ — предложение придёт со звуком'),
                      },
                    style: const TextStyle(color: AppColors.muted, fontSize: 13)),
              ]),
            ),
            _OnlineSwitch(online: online),
          ]),
        ),
        const SizedBox(height: 12),
        Row(children: [
          _Stat(icon: Icons.local_taxi, label: t('Поездок сегодня'), value: '${today?['orders'] ?? 0}'),
          const SizedBox(width: 8),
          _Stat(icon: Icons.account_balance_wallet_outlined, label: t('Доход'), value: sum(today?['net'] ?? 0), accent: true),
          const SizedBox(width: 8),
          _Stat(icon: Icons.star_rounded, label: t('Рейтинг'), value: rating.toStringAsFixed(1)),
        ]),
        if (online) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              foregroundColor: s.onBreak ? AppColors.success : AppColors.accent,
              side: BorderSide(color: s.onBreak ? AppColors.success : AppColors.nightLine),
            ),
            icon: Icon(s.onBreak ? Icons.play_arrow_rounded : Icons.coffee_outlined),
            label: Text(s.onBreak ? t('Завершить перерыв') : t('Перерыв')),
            onPressed: () => s.setBreak(!s.onBreak).catchError((e) { if (context.mounted) showError(context, e); }),
          ),
        ],
        const SizedBox(height: 10),
        Text(t('Баланс {p0}', {'p0': sum(balance)}), textAlign: TextAlign.center,
            style: TextStyle(color: balance < 0 ? AppColors.danger : AppColors.muted, fontSize: 13)),
      ]),
    );
  }
}

/// Переключатель линии: пока идёт запрос, показывает индикатор; ошибка — снэкбар.
class _OnlineSwitch extends StatefulWidget {
  final bool online;
  const _OnlineSwitch({required this.online});
  @override
  State<_OnlineSwitch> createState() => _OnlineSwitchState();
}

class _OnlineSwitchState extends State<_OnlineSwitch> {
  bool _busy = false;
  @override
  Widget build(BuildContext context) {
    if (_busy) return const Padding(padding: EdgeInsets.all(12), child: SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 3)));
    return Transform.scale(
      scale: 1.15,
      child: Switch(
        value: widget.online,
        activeThumbColor: Colors.white,
        activeTrackColor: AppColors.success,
        onChanged: (v) async {
          final s = context.read<DriverState>();
          setState(() => _busy = true);
          try {
            await (v ? s.goOnline() : s.goOffline());
          } catch (e) {
            final String? action = e is ApiException ? (e.data?['action'] as String?) : null;
            if (context.mounted && v && e is ApiException && e.status == 403) {
              // что мешает выйти на линию — с кнопкой, которая ведёт в нужный раздел
              await showDialog<void>(
                context: context,
                builder: (d) => AlertDialog(
                  title: Text(t('Пока нельзя выйти на линию')),
                  content: Text(e.message),
                  actions: [
                    TextButton(onPressed: () => Navigator.pop(d), child: Text(t('Понятно'))),
                    if (action != null)
                      FilledButton(
                        onPressed: () { Navigator.pop(d); openAdmissionAction(context, action); },
                        child: Text(switch (action) { 'documents' => t('Открыть документы'), 'license' => t('Открыть лицензию'), 'wallet' => t('Пополнить баланс'), _ => t('Открыть') }),
                      ),
                  ],
                ),
              );
            } else if (context.mounted) {
              showError(context, e);
            }
          } finally {
            if (mounted) setState(() => _busy = false);
          }
        },
      ),
    );
  }
}

class _Stat extends StatelessWidget {
  final IconData icon;
  final String label;
  final String value;
  final bool accent;
  const _Stat({required this.icon, required this.label, required this.value, this.accent = false});
  @override
  Widget build(BuildContext context) => Expanded(
        child: Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: AppColors.night, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.nightLine)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(icon, size: 20, color: accent ? AppColors.success : AppColors.accent),
            const SizedBox(height: 8),
            FittedBox(
              fit: BoxFit.scaleDown,
              alignment: Alignment.centerLeft,
              child: Text(value, style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800, color: accent ? AppColors.success : Colors.white)),
            ),
            Text(label, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11.5, height: 1.15, color: AppColors.muted)),
          ]),
        ),
      );
}

/// Нижнее меню: Главная / Заказы / Сообщения / Доход / Профиль — открывает существующие экраны.
class _BottomNav extends StatelessWidget {
  final int unread;
  const _BottomNav({required this.unread});
  @override
  Widget build(BuildContext context) {
    void push(Widget w) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => w));
    return NavigationBar(
      height: 66,
      backgroundColor: AppColors.night,
      indicatorColor: const Color(0x3322C55E),
      selectedIndex: 0,
      labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
      onDestinationSelected: (i) {
        switch (i) {
          case 1: push(const DriverTripsScreen());
          case 2: push(const RadioScreen()); // «Рация»; текстовый чат с диспетчерской — кнопкой на её экране
          case 3: push(const EarningsScreen());
          case 4: Scaffold.of(context).openDrawer();
        }
      },
      destinations: [
        NavigationDestination(icon: const Icon(Icons.home_rounded, color: AppColors.success), label: t('Главная')),
        NavigationDestination(icon: const Icon(Icons.receipt_long_outlined), label: t('Заказы')),
        NavigationDestination(
            icon: Badge(isLabelVisible: unread > 0, label: Text('$unread'), child: const Icon(Icons.settings_voice_outlined)),
            label: t('Рация')),
        NavigationDestination(icon: const Icon(Icons.account_balance_wallet_outlined), label: t('Доход')),
        NavigationDestination(icon: const Icon(Icons.person_outline), label: t('Профиль')),
      ],
    );
  }
}

/// Ведение заказа: кнопки меняются по статусу — «На месте» → «Начать поездку» → «Завершить».
class _ActiveOrderPanel extends StatefulWidget {
  final Order order;
  const _ActiveOrderPanel({required this.order});
  @override
  State<_ActiveOrderPanel> createState() => _ActiveOrderPanelState();
}

class _ActiveOrderPanelState extends State<_ActiveOrderPanel> {
  Timer? _t;
  int? _priceNow; // цена с надбавками (багаж и т. п.) — из ответа /surcharges
  @override
  void initState() {
    super.initState();
    _t = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted && widget.order.status != OrderStatus.ASSIGNED) setState(() {});
    });
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  Future<void> _navigate(double lat, double lng) async {
    if (MapProviderConfig.isGoogle) {
      // навигация Google Maps; если приложения нет — маршрут в браузере
      final gnav = Uri.parse('google.navigation:q=$lat,$lng&mode=d');
      if (await canLaunchUrl(gnav)) { await launchUrl(gnav); return; }
      await launchUrl(Uri.parse('https://www.google.com/maps/dir/?api=1&destination=$lat,$lng&travelmode=driving'), mode: LaunchMode.externalApplication);
      return;
    }
    final navi = Uri.parse('yandexnavi://build_route_on_map?lat_to=$lat&lon_to=$lng');
    if (await canLaunchUrl(navi)) {
      await launchUrl(navi);
    } else {
      await launchUrl(Uri.parse('https://yandex.uz/maps/?rtext=~$lat,$lng&rtt=auto'), mode: LaunchMode.externalApplication);
    }
  }

  String _timer() {
    final o = widget.order;
    if (o.status == OrderStatus.ARRIVED && o.arrivedAt != null) {
      final waited = DateTime.now().difference(o.arrivedAt!);
      final paid = waited.inMinutes >= o.freeWaitMin;
      return '${paid ? t('Платное ожидание') : t('Ожидание')} ${waited.inMinutes}:${(waited.inSeconds % 60).toString().padLeft(2, '0')}';
    }
    if (o.status == OrderStatus.IN_PROGRESS && o.startedAt != null) {
      return t('В пути {p0} мин', {'p0': DateTime.now().difference(o.startedAt!).inMinutes});
    }
    return t('Едете к клиенту');
  }

  @override
  Widget build(BuildContext context) {
    final s = context.read<DriverState>();
    final o = widget.order;
    final (label, action, color) = switch (o.status) {
      OrderStatus.ASSIGNED => (t('На месте'), 'arrived', AppColors.accent),
      OrderStatus.ARRIVED => (t('Начать поездку'), 'start', AppColors.success),
      _ => (t('Завершить поездку'), 'complete', AppColors.success),
    };
    final navLat = o.status == OrderStatus.IN_PROGRESS ? o.toLat : o.fromLat;
    final navLng = o.status == OrderStatus.IN_PROGRESS ? o.toLng : o.fromLng;
    final phone = o.passengerPhone ?? o.clientPhone;
    final name = o.passengerName ?? o.clientName ?? t('Пассажир');
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Text(t('Активная поездка'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
          const Spacer(),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(color: const Color(0x2622C55E), borderRadius: BorderRadius.circular(20)),
            child: Text(_timer(), style: const TextStyle(color: AppColors.success, fontWeight: FontWeight.w700, fontSize: 12.5)),
          ),
        ]),
        const SizedBox(height: 12),
        // карточка пассажира: звонок и чат — круглыми кнопками справа
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: AppColors.night, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.nightLine)),
          child: Row(children: [
            CircleAvatar(radius: 22, backgroundColor: AppColors.nightLine,
                child: Text(name.trim().characters.firstOrNull?.toUpperCase() ?? '?', style: const TextStyle(fontWeight: FontWeight.w800, color: Colors.white))),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                Text('★ ${o.clientRatingValue.toStringAsFixed(1)} · №${o.number} · ${o.tariffName}',
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
              ]),
            ),
            _Circle(icon: Icons.call, color: AppColors.success, onTap: phone == null ? null : () => launchUrl(Uri.parse('tel:$phone'))),
            const SizedBox(width: 8),
            _Circle(icon: Icons.chat_bubble_outline, color: AppColors.nightLine, onTap: () => Navigator.of(context).push(MaterialPageRoute(
                builder: (_) => ChatScreen(orderId: o.id, myUserId: s.me!['id'], title: name,
                    quickReplies: [t('Я на месте'), t('Подъезжаю'), t('Буду через 5 минут'), t('Не могу найти вас, позвоните')])))),
          ]),
        ),
        const SizedBox(height: 12),
        RouteLine(from: '${o.fromAddress}${o.entrance != null && o.entrance!.isNotEmpty ? t(', подъезд {p0}', {'p0': o.entrance}) : ''}', to: o.toAddress),
        if (o.comment != null && o.comment!.isNotEmpty) ...[
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(color: const Color(0x26FFC400), borderRadius: BorderRadius.circular(10)),
            child: Row(children: [
              const Icon(Icons.chat_outlined, size: 18, color: AppColors.accent),
              const SizedBox(width: 8),
              Expanded(child: Text(o.comment!)),
            ]),
          ),
        ],
        const SizedBox(height: 12),
        // стоимость: цена сейчас (с надбавками) и способ оплаты
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          decoration: BoxDecoration(color: AppColors.night, borderRadius: BorderRadius.circular(18), border: Border.all(color: AppColors.nightLine)),
          child: Row(children: [
            Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(t('Стоимость'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
              Text(sum(_priceNow ?? o.estimatedPrice), style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800, color: AppColors.success)),
            ]),
            const Spacer(),
            Icon(o.isCash ? Icons.payments_outlined : Icons.credit_card, color: AppColors.muted, size: 20),
            const SizedBox(width: 6),
            Text(o.isCash ? t('наличные') : t('карта'), style: const TextStyle(fontWeight: FontWeight.w600)),
          ]),
        ),
        if (o.status == OrderStatus.ARRIVED || o.status == OrderStatus.IN_PROGRESS)
          _Surcharges(orderId: o.id, onPrice: (p) => setState(() => _priceNow = p)),
        const SizedBox(height: 10),
        Row(children: [
          if (navLat != null)
            _Btn(icon: Icons.navigation, label: t('Навигатор'), onTap: () => _navigate(navLat, navLng!)),
          if (o.status != OrderStatus.IN_PROGRESS)
            _Btn(icon: Icons.close, label: t('Отказ'), onTap: () => _cancel(context)),
        ]),
        const SizedBox(height: 12),
        AsyncButton(
          label: label,
          color: color,
          textColor: color == AppColors.accent ? AppColors.ink : Colors.white,
          onPressed: () async {
            if (action == 'complete') {
              final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
                    title: Text(t('Завершить поездку?')),
                    actions: [
                      TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(t('Нет'))),
                      TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('Завершить'))),
                    ],
                  ));
              if (ok != true) return;
            }
            await s.action(action);
          },
        ),
      ]),
    );
  }

  Future<void> _cancel(BuildContext context) async {
    final s = context.read<DriverState>();
    final reason = await showModalBottomSheet<String>(
      context: context,
      builder: (ctx) => SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
        Padding(padding: EdgeInsets.all(16),
            child: Text(t('Отказ снижает активность'), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w600))),
        for (final r in [t('Клиент не вышел'), t('Клиент попросил отменить'), t('Поломка автомобиля'), t('Далеко ехать'), t('Другое')])
          ListTile(title: Text(r), onTap: () => Navigator.pop(ctx, r)),
      ])),
    );
    if (reason != null) {
      try {
        await s.action('cancel', reason: reason);
      } catch (e) {
        if (context.mounted) showError(context, e);
      }
    }
  }
}

class _Btn extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  const _Btn({required this.icon, required this.label, this.onTap});
  @override
  Widget build(BuildContext context) => Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 4),
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46)),
            onPressed: onTap,
            icon: Icon(icon, size: 18),
            label: Text(label),
          ),
        ),
      );
}

class _Circle extends StatelessWidget {
  final IconData icon;
  final Color color;
  final VoidCallback? onTap;
  const _Circle({required this.icon, required this.color, this.onTap});
  @override
  Widget build(BuildContext context) => Material(
        color: onTap == null ? AppColors.nightLine : color,
        shape: const CircleBorder(),
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(11), child: Icon(icon, color: Colors.white, size: 20))),
      );
}

/// Надбавки водителя (FR: багаж и др.): сумма берётся из тарифа на сервере, клиент видит её сразу,
/// без подтверждения. Повторное нажатие снимает надбавку (до завершения поездки).
class _Surcharges extends StatefulWidget {
  final String orderId;
  final ValueChanged<int> onPrice;
  const _Surcharges({required this.orderId, required this.onPrice});
  @override
  State<_Surcharges> createState() => _SurchargesState();
}

class _SurchargesState extends State<_Surcharges> {
  List<Map<String, dynamic>> _types = [];
  String? _busy;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = Map<String, dynamic>.from(await context.read<DriverState>().api.get('/driver/orders/${widget.orderId}/surcharges'));
      if (!mounted) return;
      setState(() => _types = [for (final x in (r['types'] as List? ?? const [])) Map<String, dynamic>.from(x)]);
      if (r['priceNow'] is int) widget.onPrice(r['priceNow']);
    } catch (_) {/* нет связи — кнопки появятся при следующем открытии */}
  }

  Future<void> _toggle(Map<String, dynamic> x) async {
    final api = context.read<DriverState>().api;
    setState(() => _busy = x['code']);
    try {
      final added = x['added'] as String?;
      final r = added == null
          ? await api.post('/driver/orders/${widget.orderId}/surcharges', {'type': x['code']})
          : await api.delete('/driver/orders/${widget.orderId}/surcharges/$added');
      if (r is Map && r['priceNow'] is int) widget.onPrice(r['priceNow']);
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_types.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Wrap(spacing: 8, runSpacing: 8, children: [
        for (final x in _types)
          FilterChip(
            selected: x['added'] != null,
            showCheckmark: true,
            checkmarkColor: Colors.white,
            selectedColor: AppColors.success,
            backgroundColor: AppColors.night,
            side: BorderSide(color: x['added'] != null ? AppColors.success : AppColors.nightLine),
            avatar: _busy == x['code'] ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : (x['added'] == null ? Icon(x['code'] == 'luggage' ? Icons.luggage_outlined : Icons.add, size: 18) : null),
            label: Text('${Lang.code == 'uz' ? x['nameUz'] : x['nameRu']} +${sum(x['amount'] ?? 0)}'),
            onSelected: _busy != null ? null : (_) => _toggle(x),
          ),
      ]),
    );
  }
}

class _Round extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  const _Round({required this.icon, required this.onTap});
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.nightCard,
        shape: const CircleBorder(side: BorderSide(color: AppColors.nightLine)),
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(10), child: Icon(icon, color: AppColors.success))),
      );
}

/// Плашка «через 300 м — направо на Мустакиллик».
class _ManeuverBanner extends StatelessWidget {
  final RouteStep step;
  final int distanceM;
  const _ManeuverBanner({required this.step, required this.distanceM});

  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.ink,
        borderRadius: BorderRadius.circular(14),
        elevation: 4,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: Row(children: [
            Icon(step.icon, color: Colors.white, size: 34),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(t('Через {m} м', {'m': distanceM >= 1000 ? (distanceM / 100).round() * 100 : (distanceM / 10).round() * 10}),
                    style: const TextStyle(color: Colors.white70, fontSize: 13)),
                Text(step.label, maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w700)),
              ]),
            ),
          ]),
        ),
      );
}

/// Раздел приложения, где устраняется причина отказа в выходе на линию.
void openAdmissionAction(BuildContext context, String action) {
  final Widget? screen = switch (action) {
    'documents' => const DocumentsScreen(),
    'license' => const TaxiLicenseScreen(),
    'wallet' => const EarningsScreen(), // там пополнение баланса
    _ => null,
  };
  if (screen == null) return;
  final s = context.read<DriverState>();
  Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen)).then((_) => s.refreshAdmission());
}
