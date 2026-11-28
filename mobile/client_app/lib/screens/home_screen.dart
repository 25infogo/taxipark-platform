import 'package:flutter/material.dart';
import 'package:geolocator/geolocator.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../client_state.dart';
import 'order_form.dart';
import 'order_panels.dart';
import 'menu.dart';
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

    return Scaffold(
      drawer: const ClientMenu(),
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
        Positioned(
          top: MediaQuery.of(context).padding.top + 8,
          left: 12,
          child: Builder(builder: (ctx) => _RoundButton(icon: Icons.menu, onTap: () => Scaffold.of(ctx).openDrawer())),
        ),
        Positioned(
          top: MediaQuery.of(context).padding.top + 8,
          right: 12,
          child: _RoundButton(icon: Icons.my_location, onTap: _locate),
        ),
        // категории: Такси / Межгород (Ташкент — Бухара и др.) / Маршрут (городские линии)
        if (choosing)
          Positioned(
            top: MediaQuery.of(context).padding.top + 8,
            left: 72,
            right: 72,
            child: const ServiceSwitch(),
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

class _RoundButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  const _RoundButton({required this.icon, required this.onTap});
  @override
  Widget build(BuildContext context) => Material(
        color: Colors.white,
        shape: const CircleBorder(),
        elevation: 3,
        child: InkWell(customBorder: const CircleBorder(), onTap: onTap,
            child: Padding(padding: const EdgeInsets.all(12), child: Icon(icon, color: AppColors.ink))),
      );
}
