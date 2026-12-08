// Точка на карте: оператор двигает карту под булавкой, адрес подписывается сам; «Готово» возвращает точку.
import 'package:flutter/material.dart';
import 'package:taxi_core/taxi_core.dart';

class MapPickScreen extends StatefulWidget {
  final String title;
  final GeoPoint? start;
  const MapPickScreen({super.key, required this.title, this.start});
  @override
  State<MapPickScreen> createState() => _MapPickScreenState();
}

class _MapPickScreenState extends State<MapPickScreen> {
  late double _lat = widget.start?.lat ?? AppConfig.defaultLat;
  late double _lng = widget.start?.lng ?? AppConfig.defaultLng;
  late String? _address = widget.start?.address;
  bool _moving = false;
  int _seq = 0;

  Future<void> _lookup(double lat, double lng) async {
    final my = ++_seq;
    setState(() { _lat = lat; _lng = lng; _address = null; });
    String? a;
    try { a = await MapService.addressAt(lat, lng); } catch (_) {/* без адреса — подпишем координатами */}
    if (!mounted || my != _seq) return;
    setState(() => _address = a ?? t('Точка на карте ({p0}, {p1})', {'p0': lat.toStringAsFixed(5), 'p1': lng.toStringAsFixed(5)}));
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(widget.title)),
        body: Stack(children: [
          TaxiMap(
            nightMode: true,
            items: const [],
            onCreated: (c) => c.moveTo(_lat, _lng, zoom: 16, animate: false),
            onCameraChanged: (lat, lng, finished, byUser) {
              if (_moving != !finished) setState(() => _moving = !finished);
              if (finished && byUser) _lookup(lat, lng);
            },
          ),
          IgnorePointer(
            child: Center(
              child: Padding(
                padding: const EdgeInsets.only(bottom: 36),
                child: AnimatedSlide(
                  offset: Offset(0, _moving ? -0.15 : 0),
                  duration: const Duration(milliseconds: 150),
                  child: const Icon(Icons.location_on, size: 48, color: AppColors.accent),
                ),
              ),
            ),
          ),
          Positioned(
            left: 12, right: 12, bottom: 16,
            child: Material(
              color: AppColors.nightCard,
              borderRadius: BorderRadius.circular(18),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  Text(_address ?? (_moving ? t('Отпустите карту…') : t('Определяю адрес…')),
                      maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  const SizedBox(height: 4),
                  Text(t('Двигайте карту — точка под булавкой'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
                  const SizedBox(height: 12),
                  FilledButton(
                    style: FilledButton.styleFrom(backgroundColor: AppColors.success, minimumSize: const Size.fromHeight(48)),
                    onPressed: _address == null ? null : () => Navigator.pop(context, GeoPoint(_address!, _lat, _lng)),
                    child: Text(t('Готово')),
                  ),
                ]),
              ),
            ),
          ),
        ]),
      );
}
