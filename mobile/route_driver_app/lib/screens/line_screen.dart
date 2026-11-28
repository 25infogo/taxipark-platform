import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../route_state.dart';

Color hexColor(String? h) => Color(int.parse('ff${(h ?? '#2563eb').replaceFirst('#', '')}', radix: 16));

/// Городская линия: выбор направления, карта с остановками, кто садится и выходит, «+1» без приложения.
///
/// Прибытие на остановку сервер отмечает сам по GPS (70 м). Кнопка «Прибыл» — на случай плохого GPS.
/// На прибытии: доехавшие пассажиры — выполнены (комиссия списывается), не пришедшие к своей остановке — неявка.
class LineScreen extends StatelessWidget {
  const LineScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<RouteState>();
    final line = s.myLine;
    if (line == null) {
      return _Empty(text: t('Линия не назначена. Оператор выбирает линию в карточке водителя.'));
    }
    return s.line == null ? _Start(line: line) : _OnLine(trip: s.line!);
  }
}

class _Empty extends StatelessWidget {
  final String text;
  const _Empty({required this.text});
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(padding: const EdgeInsets.all(32), child: Text(text, textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted, fontSize: 16))),
      );
}

class _Start extends StatelessWidget {
  final Map<String, dynamic> line;
  const _Start({required this.line});
  @override
  Widget build(BuildContext context) {
    final s = context.read<RouteState>();
    final stops = (line['stops'] as List).cast<Map>();
    final first = stops.first['name'], last = stops.last['name'];
    return ListView(padding: const EdgeInsets.all(16), children: [
      Row(children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          decoration: BoxDecoration(color: hexColor(line['color']), borderRadius: BorderRadius.circular(10)),
          child: Text('${line['number']}', style: const TextStyle(color: Colors.white, fontSize: 22, fontWeight: FontWeight.w800)),
        ),
        const SizedBox(width: 12),
        Expanded(child: Text('${line['name']}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700))),
      ]),
      const SizedBox(height: 8),
      Text(t('{p0} остановок · место {p1}', {'p0': stops.length, 'p1': sum((line['seatPrice'] as num).toInt())}), style: const TextStyle(color: AppColors.muted)),
      const SizedBox(height: 20),
      Text(t('Начать проход'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
      const SizedBox(height: 10),
      AsyncButton(label: '$first → $last', onPressed: () => s.startLine(true)),
      const SizedBox(height: 10),
      AsyncButton(label: '$last → $first', color: AppColors.ink, onPressed: () => s.startLine(false)),
      const SizedBox(height: 16),
      Text(t('После старта машина появится у пассажиров на карте, а они смогут бронировать места до нужной остановки. Держите приложение открытым — экран не погаснет.'),
          style: const TextStyle(color: AppColors.muted)),
      const SizedBox(height: 18),
      for (final (i, st) in stops.indexed)
        ListTile(dense: true, contentPadding: EdgeInsets.zero, leading: CircleAvatar(radius: 13, child: Text('${i + 1}', style: const TextStyle(fontSize: 12))), title: Text('${st['name']}')),
    ]);
  }
}

class _OnLine extends StatefulWidget {
  final Map<String, dynamic> trip;
  const _OnLine({required this.trip});
  @override
  State<_OnLine> createState() => _OnLineState();
}

class _OnLineState extends State<_OnLine> {

  List<Map<String, dynamic>> get _stops => (widget.trip['stops'] as List).cast<Map>().map((e) => Map<String, dynamic>.from(e)).toList();

  Future<void> _walkIn() async {
    final s = context.read<RouteState>();
    final cur = widget.trip['stopIdx'] as int;
    final next = _stops.where((x) => (x['idx'] as int) > cur).toList();
    if (next.isEmpty) return;
    int to = next.last['idx'] as int, count = 1;
    final ok = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(builder: (ctx, set) {
        return Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.of(ctx).viewInsets.bottom),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Text(t('Пассажир без приложения'), style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text(t('Место будет занято до остановки выхода — приложение не продаст его другим.'), style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 12),
            DropdownButtonFormField<int>(
              value: to,
              decoration: InputDecoration(labelText: t('Выйдет на остановке')),
              items: [for (final x in next) DropdownMenuItem(value: x['idx'] as int, child: Text('${(x['idx'] as int) + 1}. ${x['name']}'))],
              onChanged: (v) => set(() => to = v!),
            ),
            const SizedBox(height: 10),
            Row(children: [
              Expanded(child: Text(t('Человек'), style: const TextStyle(fontSize: 16))),
              IconButton(onPressed: count > 1 ? () => set(() => count--) : null, icon: const Icon(Icons.remove_circle_outline)),
              Text('$count', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
              IconButton(onPressed: count < 10 ? () => set(() => count++) : null, icon: const Icon(Icons.add_circle_outline)),
            ]),
            const SizedBox(height: 10),
            ElevatedButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('Посадить'))),
          ]),
        );
      }),
    );
    if (ok != true) return;
    try {
      await s.walkIn(to, count);
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.read<RouteState>();
    final tr = widget.trip;
    final stops = _stops;
    final cur = tr['stopIdx'] as int;
    final next = cur + 1 < stops.length ? stops[cur + 1] : null;
    final color = hexColor(tr['line']?['color']);
    final pos = context.watch<RouteState>().lastPosition;
    final items = <MapItem>[
      MapObjects.route('line', [for (final x in stops) MapPoint((x['lat'] as num).toDouble(), (x['lng'] as num).toDouble())], color: color),
      for (final x in stops)
        MapObjects.pin('st${x['idx']}', (x['lat'] as num).toDouble(), (x['lng'] as num).toDouble(),
            x['idx'] == 0 ? 'assets/pin_a.png' : x['idx'] == stops.length - 1 ? 'assets/pin_b.png' : 'assets/pin_stop.png', scale: 0.45),
      if (pos != null) MapObjects.car('me', pos.latitude, pos.longitude, pos.heading, 'assets/car.png'),
    ];
    return Column(children: [
      SizedBox(
        height: MediaQuery.of(context).size.height * 0.34,
        child: TaxiMap(
          items: items,
          // один раз показываем всю линию; дальше камеру водитель двигает сам
          onCreated: (c) => c.fit([for (final x in stops) MapPoint((x['lat'] as num).toDouble(), (x['lng'] as num).toDouble())]),
        ),
      ),
      Container(
        width: double.infinity,
        color: AppColors.ink,
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(t('Линия {p0} · в машине {p1} из {p2}', {'p0': tr['line']?['number'], 'p1': tr['onboard'], 'p2': tr['seatsTotal']}),
              style: const TextStyle(color: Colors.white70)),
          const SizedBox(height: 4),
          Text(next == null ? t('Конечная') : t('Следующая: {p0}', {'p0': next['name']}),
              style: const TextStyle(color: Colors.white, fontSize: 20, fontWeight: FontWeight.w800)),
          if (next != null)
            Text(t('сядут {p0} · выйдут {p1}', {'p0': next['pickups'], 'p1': next['dropoffs']}), style: const TextStyle(color: AppColors.accent, fontSize: 15)),
        ]),
      ),
      Expanded(
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
          for (final x in stops)
            Opacity(
              opacity: x['passed'] == true ? 0.4 : 1,
              child: ListTile(
                contentPadding: EdgeInsets.zero,
                leading: CircleAvatar(
                  radius: 14,
                  backgroundColor: x['current'] == true ? AppColors.accent : AppColors.surface,
                  child: Text('${(x['idx'] as int) + 1}', style: const TextStyle(fontSize: 12, color: AppColors.ink)),
                ),
                title: Text('${x['name']}', style: TextStyle(fontWeight: x['current'] == true ? FontWeight.w700 : FontWeight.w400)),
                subtitle: (x['pickups'] as int) + (x['dropoffs'] as int) > 0
                    ? Text(t('сядут {p0} · выйдут {p1}', {'p0': x['pickups'], 'p1': x['dropoffs']}))
                    : null,
                trailing: x['current'] == true ? Text(t('здесь'), style: const TextStyle(fontWeight: FontWeight.w700)) : null,
              ),
            ),
        ]),
      ),
      SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
          child: Column(children: [
            Row(children: [
              Expanded(child: OutlinedButton.icon(onPressed: next == null ? null : _walkIn, icon: const Icon(Icons.person_add_alt), label: Text(t('+1 пассажир')))),
              const SizedBox(width: 10),
              Expanded(
                child: AsyncButton(
                  label: next == null ? t('Завершить') : t('Прибыл'),
                  onPressed: () => next == null ? s.finishLine() : s.arrive(next['idx'] as int),
                ),
              ),
            ]),
            TextButton(
              onPressed: () async {
                final yes = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
                      title: Text(t('Закончить проход?')),
                      content: Text(t('Пассажиры в машине будут отмечены как доехавшие, ожидающие на остановках — получат уведомление.')),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(t('Назад'))),
                        TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('Закончить'))),
                      ],
                    ));
                if (yes == true) {
                  try { await s.finishLine(); } catch (e) { if (context.mounted) showError(context, e); }
                }
              },
              child: Text(t('Закончить проход досрочно'), style: const TextStyle(color: AppColors.danger)),
            ),
          ]),
        ),
      ),
    ]);
  }
}
