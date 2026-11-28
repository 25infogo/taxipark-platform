import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../route_state.dart';
import 'intercity_screen.dart';

const bookingStatusRu = {
  'REQUESTED': 'Заявка', 'BOOKED': 'Ждёт посадки', 'BOARDED': 'В машине', 'DONE': 'Доехал', 'CANCELLED': 'Отменил', 'NO_SHOW': 'Не пришёл',
};

/// Навигатор до точки: Google — если в панели выбраны карты Google, иначе Яндекс Навигатор (или браузер).
Future<void> openNavigator(double lat, double lng) async {
  if (MapProviderConfig.isGoogle) {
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

/// Рейс межгорода: схема мест, пассажиры (посадка / неявка, звонок, навигатор к адресу), начать / завершить / отменить.
class TripScreen extends StatefulWidget {
  final String tripId;
  const TripScreen({super.key, required this.tripId});
  @override
  State<TripScreen> createState() => _TripScreenState();
}

class _TripScreenState extends State<TripScreen> {
  Map<String, dynamic>? _trip;
  StreamSubscription? _sub;

  @override
  void initState() {
    super.initState();
    _load();
    // новая бронь или отмена пассажиром — перечитываем рейс
    _sub = context.read<Realtime>().on('route:booking').listen((d) {
      if (d is Map && d['tripId'] == widget.tripId) _load();
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await context.read<RouteState>().trip(widget.tripId);
      if (mounted) setState(() => _trip = r);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _action(String action, [Map<String, dynamic>? body]) async {
    await context.read<RouteState>().tripAction(widget.tripId, action, body);
    await _load();
  }

  Future<void> _cancel() async {
    final c = TextEditingController();
    final reason = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(t('Отменить рейс?')),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(t('Пассажиры получат уведомление, их брони вернутся в заявки — их сможет взять другой водитель.')),
          const SizedBox(height: 12),
          TextField(controller: c, decoration: InputDecoration(labelText: t('Причина'))),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('Назад'))),
          TextButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: Text(t('Отменить рейс'), style: const TextStyle(color: AppColors.danger))),
        ],
      ),
    );
    if (reason == null) return;
    if (reason.length < 3) {
      if (mounted) showError(context, t('Укажите причину'));
      return;
    }
    await _action('cancel', {'reason': reason});
    if (mounted) Navigator.pop(context);
  }

  @override
  Widget build(BuildContext context) {
    final tr = _trip;
    if (tr == null) return Scaffold(appBar: AppBar(), body: const Center(child: CircularProgressIndicator()));
    final status = tr['status'] as String;
    final bookings = (tr['bookings'] as List).cast<Map>().map((e) => Map<String, dynamic>.from(e)).toList();
    final taken = List<int>.from(tr['taken'] ?? const []);
    final at = localTime(tr['departAt']);
    final waiting = bookings.where((b) => b['status'] == 'BOOKED').length;
    return Scaffold(
      appBar: AppBar(title: Text('${tr['title']}')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Text(t('Выезд {p0}', {'p0': dateTime(at)}), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text(t('{p0} · занято {p1} из {p2} · к получению {p3}', {
            'p0': t(tripStatusRu[status] ?? status), 'p1': taken.length, 'p2': tr['seatsTotal'], 'p3': sum((tr['revenue'] as num).toInt()),
          }), style: const TextStyle(color: AppColors.muted)),
          if ((tr['comment'] ?? '').toString().isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text('${tr['comment']}')),
          const SizedBox(height: 16),
          Center(child: SeatMap(total: tr['seatsTotal'] as int, taken: taken)),
          const SizedBox(height: 8),
          Center(child: Text(t('Место 1 — переднее'), style: const TextStyle(color: AppColors.muted, fontSize: 13))),
          const SizedBox(height: 18),
          Text(t('Пассажиры'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          if (bookings.isEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(t('Пока никто не забронировал'), style: const TextStyle(color: AppColors.muted))),
          for (final b in bookings) _Passenger(b: b, tripStatus: status, onChanged: _load),
          const SizedBox(height: 18),
          Text(t('Оплата — наличными водителю. Комиссия парка спишется с баланса после завершения рейса.'),
              style: const TextStyle(color: AppColors.muted, fontSize: 13)),
          const SizedBox(height: 12),
          if (status == 'SCHEDULED' || status == 'BOARDING') ...[
            AsyncButton(
              label: waiting > 0 ? t('Выехать (ещё ждут посадки: {p0})', {'p0': waiting}) : t('Выехать'),
              onPressed: () => _action('start'),
            ),
            TextButton(onPressed: _cancel, child: Text(t('Отменить рейс'), style: const TextStyle(color: AppColors.danger))),
          ],
          if (status == 'ON_ROUTE')
            AsyncButton(label: t('Прибыли — завершить рейс'), color: AppColors.success, onPressed: () async {
              await _action('finish');
              if (context.mounted) Navigator.pop(context);
            }),
        ]),
      ),
    );
  }
}

class _Passenger extends StatelessWidget {
  final Map<String, dynamic> b;
  final String tripStatus;
  final Future<void> Function() onChanged;
  const _Passenger({required this.b, required this.tripStatus, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final s = context.read<RouteState>();
    final st = b['status'] as String;
    final seats = b['wholeCar'] == true ? t('вся машина') : t('места {p0}', {'p0': (b['seats'] as List).join(', ')});
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(14)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${b['name']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
              Text('$seats · ${sum((b['price'] as num).toInt())}', style: const TextStyle(color: AppColors.muted)),
            ]),
          ),
          Text(t(bookingStatusRu[st] ?? st), style: TextStyle(fontWeight: FontWeight.w600, color: st == 'BOARDED' ? AppColors.success : AppColors.ink)),
        ]),
        if (b['pickupAddress'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: RouteLine(from: '${b['pickupAddress']}', to: b['dropoffAddress'])),
        if ((b['comment'] ?? '').toString().isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text('«${b['comment']}»')),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (b['phone'] != null)
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 40)),
              onPressed: () => launchUrl(Uri.parse('tel:${b['phone']}')),
              icon: const Icon(Icons.phone, size: 18), label: Text(t('Позвонить'))),
          if (b['pickupLat'] != null && st == 'BOOKED')
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size(0, 40)),
              onPressed: () => openNavigator((b['pickupLat'] as num).toDouble(), (b['pickupLng'] as num).toDouble()),
              icon: const Icon(Icons.navigation, size: 18), label: Text(t('Навигатор'))),
          if (st == 'BOOKED') ...[
            ElevatedButton(
              style: ElevatedButton.styleFrom(minimumSize: const Size(0, 40)),
              onPressed: () async {
                try { await s.board(b['id']); await onChanged(); } catch (e) { if (context.mounted) showError(context, e); }
              },
              child: Text(t('Сел в машину'))),
            TextButton(
              onPressed: () async {
                try { await s.board(b['id'], noShow: true); await onChanged(); } catch (e) { if (context.mounted) showError(context, e); }
              },
              child: Text(t('Не пришёл'), style: const TextStyle(color: AppColors.danger))),
          ],
        ]),
      ]),
    );
  }
}

/// Схема мест: водитель и место 1 (переднее) — первый ряд, далее ряды по 3.
class SeatMap extends StatelessWidget {
  final int total;
  final List<int> taken;
  const SeatMap({super.key, required this.total, required this.taken});

  Widget _seat(int n) {
    final busy = taken.contains(n);
    return Container(
      width: 52, height: 48, margin: const EdgeInsets.all(4),
      alignment: Alignment.center,
      decoration: BoxDecoration(
        color: busy ? AppColors.ink : Colors.white,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: busy ? AppColors.ink : const Color(0xFFDDDDDD), width: 1.5),
      ),
      child: Text('$n', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 16, color: busy ? Colors.white : AppColors.ink)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final rest = [for (var i = 2; i <= total; i++) i];
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(border: Border.all(color: const Color(0xFFE0E0E0)), borderRadius: BorderRadius.circular(22)),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Row(mainAxisSize: MainAxisSize.min, children: [
          Container(
            width: 52, height: 48, margin: const EdgeInsets.all(4), alignment: Alignment.center,
            decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(10)),
            child: const Icon(Icons.airline_seat_recline_normal, color: AppColors.muted),
          ),
          const SizedBox(width: 60),
          _seat(1),
        ]),
        for (var r = 0; r < rest.length; r += 3)
          Row(mainAxisSize: MainAxisSize.min, children: [for (final n in rest.skip(r).take(3)) _seat(n)]),
      ]),
    );
  }
}
