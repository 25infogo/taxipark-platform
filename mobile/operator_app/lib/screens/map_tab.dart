// «Карта»: машины водителей по статусам и точки подачи заказов, которые ждут машину.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';

const _carAsset = {
  DriverKind.free: 'assets/car_free.png',
  DriverKind.busy: 'assets/car_busy.png',
  DriverKind.road: 'assets/car_busy.png',
  DriverKind.pause: 'assets/car_pause.png',
  DriverKind.offline: 'assets/car_off.png',
};

class MapTab extends StatefulWidget {
  const MapTab({super.key});
  @override
  State<MapTab> createState() => _MapTabState();
}

class _MapTabState extends State<MapTab> {
  TaxiMapController? _map;
  bool _fitted = false;

  List<MapPoint> _points(OpState s) => [for (final p in s.online.values) MapPoint((p['lat'] as num).toDouble(), (p['lng'] as num).toDouble())];

  void _fit(OpState s) {
    final pts = _points(s);
    if (_map == null) return;
    if (pts.length > 1) {
      _map!.fit(pts);
    } else if (pts.length == 1) {
      _map!.moveTo(pts.first.lat, pts.first.lng, zoom: 15);
    } else {
      _map!.moveTo(AppConfig.defaultLat, AppConfig.defaultLng, zoom: 13);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final items = <MapItem>[
      for (final e in s.online.entries)
        MapObjects.car('d:${e.key}', (e.value['lat'] as num).toDouble(), (e.value['lng'] as num).toDouble(),
            ((e.value['heading'] ?? 0) as num).toDouble(), _carAsset[s.kindOf(e.key)]!),
      for (final o in s.orders.where((o) => ['SEARCHING', 'NO_DRIVERS'].contains(o['status'])))
        MapObjects.pin('o:${o['id']}', (o['fromLat'] as num).toDouble(), (o['fromLng'] as num).toDouble(), 'assets/pin_a.png', scale: .5),
    ];
    if (!_fitted && _map != null && s.online.isNotEmpty) {
      _fitted = true;
      WidgetsBinding.instance.addPostFrameCallback((_) => _fit(s));
    }
    final kinds = s.online.keys.map(s.kindOf).toList();
    int c(Set<DriverKind> k) => kinds.where(k.contains).length;
    return Stack(children: [
      TaxiMap(
        items: items,
        nightMode: true,
        onCreated: (m) {
          _map = m;
          WidgetsBinding.instance.addPostFrameCallback((_) => _fit(s));
        },
      ),
      Positioned(
        right: 12,
        top: 12,
        child: FloatingActionButton.small(
          heroTag: 'fit',
          backgroundColor: AppColors.nightCard,
          foregroundColor: AppColors.success,
          onPressed: () => _fit(s),
          child: const Icon(Icons.center_focus_strong),
        ),
      ),
      Positioned(
        left: 12,
        right: 12,
        bottom: 12,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: AppColors.night.withAlpha(235), borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.nightLine)),
          child: Wrap(spacing: 14, runSpacing: 6, children: [
            _Legend(color: AppColors.success, text: t('Свободен ({p0})', {'p0': c({DriverKind.free})})),
            _Legend(color: AppColors.accent, text: t('На заказе ({p0})', {'p0': c({DriverKind.busy, DriverKind.road})})),
            _Legend(color: AppColors.danger, text: t('Перерыв ({p0})', {'p0': c({DriverKind.pause})})),
            _Legend(color: Colors.white, text: t('Ждут машину ({p0})', {'p0': items.whereType<MapPin>().length}), pin: true),
          ]),
        ),
      ),
    ]);
  }
}

class _Legend extends StatelessWidget {
  final Color color;
  final String text;
  final bool pin;
  const _Legend({required this.color, required this.text, this.pin = false});
  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(pin ? Icons.location_on : Icons.local_taxi, color: color, size: 16),
        const SizedBox(width: 4),
        Text(text, style: const TextStyle(fontSize: 12.5)),
      ]);
}
