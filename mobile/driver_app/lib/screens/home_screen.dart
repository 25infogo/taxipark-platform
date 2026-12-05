import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../driver_state.dart';
import 'menu.dart';
import 'offer_overlay.dart';
import 'taxi_license_screen.dart';
import 'air_screen.dart';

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
          child: Row(children: [
            Builder(builder: (ctx) => _Round(icon: Icons.menu, onTap: () => Scaffold.of(ctx).openDrawer())),
            const Spacer(),
            _EarningsPill(stats: s.stats),
            const Spacer(),
            _Round(icon: _follow ? Icons.navigation : Icons.navigation_outlined, onTap: () => setState(() => _follow = true)),
          ]),
        ),
        Align(
          alignment: Alignment.bottomCenter,
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (s.pendingAction != null)
              _Strip(color: AppColors.danger, icon: Icons.cloud_off,
                  text: t('Нет связи — «{p0}» отправится автоматически', {'p0': _actionName(s.pendingAction!)})),
            if (s.nextOrder != null)
              _Strip(color: AppColors.ink, icon: Icons.link,
                  text: t('Следующий заказ: {p0} · {p1}', {'p0': s.nextOrder!.fromAddress, 'p1': sum(s.nextOrder!.estimatedPrice)})),
            if (o == null && s.license?['blockReason'] != null && !s.online)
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
                  style: ElevatedButton.styleFrom(backgroundColor: AppColors.ink, foregroundColor: Colors.white),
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
            top: MediaQuery.of(context).padding.top + 64,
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

class _LinePanel extends StatelessWidget {
  final bool online;
  const _LinePanel({required this.online});
  @override
  Widget build(BuildContext context) {
    final s = context.read<DriverState>();
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(online ? t('Вы на линии') : t('Вы не на линии'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(!online ? t('Выйдите на линию, чтобы получать заказы')
            : switch (context.watch<DriverState>().airMode) {
                'AIR' => t('Режим «Эфир»: выбирайте заказы сами'),
                'HYBRID' => t('Ожидайте предложение или берите заказы из эфира'),
                _ => t('Ожидайте заказ — предложение придёт со звуком'),
              },
            style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 14),
        AsyncButton(
          label: online ? t('Уйти с линии') : t('Выйти на линию'),
          color: online ? AppColors.surface : AppColors.success,
          textColor: online ? AppColors.ink : Colors.white,
          onPressed: online ? s.goOffline : s.goOnline,
        ),
      ]),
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
      _ => (t('Завершить поездку'), 'complete', AppColors.ink),
    };
    final navLat = o.status == OrderStatus.IN_PROGRESS ? o.toLat : o.fromLat;
    final navLng = o.status == OrderStatus.IN_PROGRESS ? o.toLng : o.fromLng;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Text(_timer(), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700))),
          Text(sum(o.estimatedPrice), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
        ]),
        if (o.passengerPhone != null)
          Text(t('Пассажир: {p0} {p1}', {'p0': o.passengerName ?? '', 'p1': o.passengerPhone}), style: const TextStyle(fontWeight: FontWeight.w600)),
        Text('№${o.number} · ${o.tariffName} · ${o.isCash ? t('наличные') : t('карта')}'
            '${o.clientName != null ? ' · ${o.clientName}' : ''} · ★ ${o.clientRatingValue.toStringAsFixed(1)}',
            style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 12),
        RouteLine(from: '${o.fromAddress}${o.entrance != null && o.entrance!.isNotEmpty ? t(', подъезд {p0}', {'p0': o.entrance}) : ''}', to: o.toAddress),
        if (o.comment != null && o.comment!.isNotEmpty) ...[
          const SizedBox(height: 8),
          Container(
            padding: const EdgeInsets.all(10),
            decoration: BoxDecoration(color: const Color(0xFFFFF8D6), borderRadius: BorderRadius.circular(10)),
            child: Row(children: [
              const Icon(Icons.chat_outlined, size: 18),
              const SizedBox(width: 8),
              Expanded(child: Text(o.comment!)),
            ]),
          ),
        ],
        const SizedBox(height: 12),
        Row(children: [
          if (navLat != null)
            _Btn(icon: Icons.navigation, label: t('Навигатор'), onTap: () => _navigate(navLat, navLng!)),
          _Btn(icon: Icons.call, label: t('Позвонить'),
              onTap: (o.passengerPhone ?? o.clientPhone) == null ? null : () => launchUrl(Uri.parse('tel:${o.passengerPhone ?? o.clientPhone}'))),
          _Btn(icon: Icons.chat_bubble_outline, label: t('Чат'), onTap: () => Navigator.of(context).push(MaterialPageRoute(
              builder: (_) => ChatScreen(orderId: o.id, myUserId: s.me!['id'], title: o.clientName ?? t('Пассажир'),
                  quickReplies: [t('Я на месте'), t('Подъезжаю'), t('Буду через 5 минут'), t('Не могу найти вас, позвоните')])))),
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
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Column(children: [
            CircleAvatar(backgroundColor: AppColors.surface, child: Icon(icon, color: AppColors.ink)),
            const SizedBox(height: 4),
            Text(label, style: const TextStyle(fontSize: 12)),
          ]),
        ),
      );
}

class _EarningsPill extends StatelessWidget {
  final Map<String, dynamic>? stats;
  const _EarningsPill({this.stats});
  @override
  Widget build(BuildContext context) {
    final today = stats?['today'] as Map?;
    final balance = stats?['balance'] as int? ?? 0;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
      decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(24)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [
        Text(sum(today?['net'] ?? 0), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
        const SizedBox(width: 10),
        Container(width: 1, height: 16, color: Colors.white24),
        const SizedBox(width: 10),
        Text(t('Баланс {p0}', {'p0': sum(balance)}), style: TextStyle(color: balance < 0 ? const Color(0xFFFF8A80) : Colors.white70, fontSize: 13)),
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
        color: Colors.white,
        shape: const CircleBorder(),
        elevation: 3,
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(12), child: Icon(icon))),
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
