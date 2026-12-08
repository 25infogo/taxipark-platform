import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../client_state.dart';
import 'order_form.dart';
import 'order_panels.dart';
import 'menu.dart';
import 'trips_screen.dart';
import 'address_search.dart';
import 'routes_screens.dart';

/// Главный экран: карта на весь экран, пин точки подачи по центру, шторка снизу.
class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});
  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  TaxiMapController? _map;
  bool _mapMoving = false;
  String? _fittedFor; // id+статус заказа, под который уже подогнана камера

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _locate());
  }

  Future<void> _locate() async {
    var perm = await Geolocator.checkPermission();
    if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
    if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
      if (mounted) context.read<ClientState>().onMapCenter(AppConfig.defaultLat, AppConfig.defaultLng);
      return;
    }
    final p = await Geolocator.getCurrentPosition(locationSettings: const LocationSettings(accuracy: LocationAccuracy.high));
    if (_map != null) await MapService.moveTo(_map!, p.latitude, p.longitude, zoom: 17);
    if (mounted) context.read<ClientState>().onMapCenter(p.latitude, p.longitude);
  }

  List<MapItem> _objects(ClientState s) {
    final o = s.order;
    final list = <MapItem>[];
    if (o != null && o.status != OrderStatus.CANCELLED && o.status != OrderStatus.NO_DRIVERS) {
      list.add(MapObjects.pin('a', o.fromLat, o.fromLng, 'assets/pin_a.png'));
      if (o.toLat != null) list.add(MapObjects.pin('b', o.toLat!, o.toLng!, 'assets/pin_b.png'));
      if (s.driverLat != null && o.status != OrderStatus.COMPLETED) {
        list.add(MapObjects.car('car', s.driverLat!, s.driverLng!, s.driverHeading ?? 0, 'assets/car.png'));
      }
      if (o.status == OrderStatus.ASSIGNED && s.driverRoute != null) {
        list.add(MapObjects.route('driver_route', s.driverRoute!.points, color: AppColors.accentDark));
      }
    } else {
      if (s.destination != null) list.add(MapObjects.pin('b', s.destination!.lat, s.destination!.lng, 'assets/pin_b.png'));
      for (var i = 0; i < s.stops.length; i++) {
        list.add(MapObjects.pin('stop$i', s.stops[i].lat, s.stops[i].lng, 'assets/pin_stop.png', scale: 0.45));
      }
      if (s.plannedRoute != null) list.add(MapObjects.route('route', s.plannedRoute!.points));
    }
    return list;
  }

  /// Подгоняем камеру под ключевые точки при смене статуса заказа.
  void _autoFit(ClientState s) {
    final o = s.order;
    if (_map == null || o == null) return;
    final key = '${o.id}:${o.status.name}';
    if (_fittedFor == key) return;
    _fittedFor = key;
    final pts = <MapPoint>[toPoint(o.fromLat, o.fromLng)];
    if (o.status == OrderStatus.ASSIGNED && s.driverLat != null) pts.add(toPoint(s.driverLat!, s.driverLng!));
    if ((o.status == OrderStatus.IN_PROGRESS || o.status == OrderStatus.SEARCHING) && o.toLat != null) {
      pts.add(toPoint(o.toLat!, o.toLng!));
    }
    WidgetsBinding.instance.addPostFrameCallback((_) => MapService.fit(_map!, pts));
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<ClientState>();
    final o = s.order;
    final choosing = o == null;
    _autoFit(s);
    final notice = s.takePriceNotice();
    if (notice != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(
            content: Row(children: [const Icon(Icons.luggage_outlined, color: AppColors.accent), const SizedBox(width: 10), Expanded(child: Text(notice))]),
            behavior: SnackBarBehavior.floating,
            duration: const Duration(seconds: 6),
          )));
    }
    final top = MediaQuery.of(context).padding.top;
    final est = s.estimate;
    final q = s.selectedQuote;

    return Scaffold(
      drawer: const ClientMenu(),
      bottomNavigationBar: choosing ? const _ClientNav() : null,
      body: Stack(children: [
        TaxiMap(
          onCreated: (c) {
            _map = c;
            MapService.moveTo(c, AppConfig.defaultLat, AppConfig.defaultLng, zoom: 15, animate: false);
          },
          items: _objects(s),
          onCameraChanged: (lat, lng, finished, byUser) {
            if (!choosing) return;
            if (_mapMoving != !finished) setState(() => _mapMoving = !finished);
            if (finished && byUser) s.onMapCenter(lat, lng);
          },
        ),
        if (choosing) _CenterPin(moving: _mapMoving || s.pickupLoading, eta: s.selectedQuote?.etaMin),
        // верхняя панель SuperTaxi: меню, логотип, «моё место», профиль
        Positioned(
          top: top + 8,
          left: 12,
          right: 12,
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Container(
              padding: const EdgeInsets.fromLTRB(4, 6, 6, 6),
              decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(20),
                  boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 12, offset: Offset(0, 2))]),
              child: Row(children: [
                Builder(builder: (ctx) => IconButton(icon: const Icon(Icons.menu), onPressed: () => Scaffold.of(ctx).openDrawer())),
                const BrandLogo(scale: .72),
                const Spacer(),
                _RoundButton(icon: Icons.my_location, onTap: _locate),
                const SizedBox(width: 6),
                GestureDetector(
                  onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ProfileScreen())),
                  child: CircleAvatar(radius: 21, backgroundColor: AppColors.accent,
                      child: Text(((s.me?['name'] as String?) ?? '').trim().characters.firstOrNull?.toUpperCase() ?? '',
                          style: const TextStyle(fontWeight: FontWeight.w800, color: AppColors.ink))),
                ),
              ]),
            ),
            // категории: Такси / Межгород (Ташкент — Бухара и др.) / Маршрут (городские линии)
            if (choosing) ...[const SizedBox(height: 8), const ServiceSwitch()],
            // сводка маршрута: км · мин · цена
            if (choosing && est != null && s.destination != null && est.distanceM > 0) ...[
              const SizedBox(height: 8),
              Center(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                  decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(20)),
                  child: Text(
                    '${km(est.distanceM)} · ${t('{p0} мин', {'p0': (est.durationS / 60).ceil()})}'
                    '${q != null ? ' · ${sum(q.priceWithDiscount)}' : ''}',
                    style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700),
                  ),
                ),
              ),
            ],
          ]),
        ),
        Align(
          alignment: Alignment.bottomCenter,
          child: AnimatedSwitcher(
            duration: const Duration(milliseconds: 250),
            child: switch (o?.status) {
              null => const OrderForm(key: ValueKey('form')),
              OrderStatus.SEARCHING => SearchingPanel(key: const ValueKey('search'), order: o!),
              OrderStatus.ASSIGNED || OrderStatus.ARRIVED || OrderStatus.IN_PROGRESS =>
                TripPanel(key: const ValueKey('trip'), order: o!),
              OrderStatus.COMPLETED => CompletedPanel(key: ValueKey('done${o!.id}'), order: o!),
              _ => ClosedPanel(key: const ValueKey('closed'), order: o!),
            },
          ),
        ),
      ]),
    );
  }
}

/// Пин в центре карты с подписью времени подачи — как в агрегаторах.
class _CenterPin extends StatelessWidget {
  final bool moving;
  final int? eta;
  const _CenterPin({required this.moving, this.eta});
  @override
  Widget build(BuildContext context) => IgnorePointer(
        child: Center(
          child: Transform.translate(
            offset: const Offset(0, -28),
            child: AnimatedSlide(
              offset: moving ? const Offset(0, -0.15) : Offset.zero,
              duration: const Duration(milliseconds: 150),
              child: Column(mainAxisSize: MainAxisSize.min, children: [
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(20)),
                  child: Text(
                    moving ? '…' : (eta != null ? t('{p0} мин', {'p0': eta}) : t('Здесь')),
                    style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600),
                  ),
                ),
                Container(width: 3, height: 18, color: AppColors.ink),
                Container(width: 8, height: 8, decoration: const BoxDecoration(color: AppColors.ink, shape: BoxShape.circle)),
              ]),
            ),
          ),
        ),
      );
}

/// Нижнее меню клиента: Главная / Заказы / Избранное / Профиль (в UZ — Bosh sahifa / Buyurtmalar / Sevimlilar / Profil).
class _ClientNav extends StatelessWidget {
  const _ClientNav();
  @override
  Widget build(BuildContext context) {
    void push(Widget w) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => w));
    return NavigationBar(
      height: 66,
      backgroundColor: Colors.white,
      indicatorColor: const Color(0x33FFC400),
      selectedIndex: 0,
      labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
      onDestinationSelected: (i) async {
        switch (i) {
          case 1: push(const TripsScreen());
          case 2:
            // избранные адреса — в начале экрана поиска; выбранный становится точкой «Куда»
            final s = context.read<ClientState>();
            final p = await Navigator.of(context).push<GeoPoint>(MaterialPageRoute(
                builder: (_) => AddressSearchScreen(title: t('Куда'), near: s.pickup)));
            if (p != null) s.setDestination(p);
          case 3: push(const ProfileScreen());
        }
      },
      destinations: [
        NavigationDestination(icon: const Icon(Icons.home_rounded, color: AppColors.accentDark), label: t('Главная')),
        NavigationDestination(icon: const Icon(Icons.receipt_long_outlined), label: t('Заказы')),
        NavigationDestination(icon: const Icon(Icons.favorite_border), label: t('Избранное')),
        NavigationDestination(icon: const Icon(Icons.person_outline), label: t('Профиль')),
      ],
    );
  }
}

class _RoundButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  const _RoundButton({required this.icon, required this.onTap});
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.surface,
        shape: const CircleBorder(),
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(10), child: Icon(icon, color: AppColors.route))),
      );
}
