import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../route_state.dart';
import 'trip_screen.dart';

const tripStatusRu = {
  'SCHEDULED': 'Запланирован', 'BOARDING': 'Посадка', 'ON_ROUTE': 'В пути', 'FINISHED': 'Завершён', 'CANCELLED': 'Отменён',
};

DateTime localTime(dynamic iso) => DateTime.parse('$iso').toLocal();

/// Межгород: мои рейсы, открытые заявки пассажиров, создание рейса.
class IntercityScreen extends StatelessWidget {
  const IntercityScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<RouteState>();
    final active = s.trips.where((x) => x['kind'] == 'INTERCITY' && ['SCHEDULED', 'BOARDING', 'ON_ROUTE'].contains(x['status'])).toList();
    final done = s.trips.where((x) => x['kind'] == 'INTERCITY' && !active.contains(x)).toList();
    return Scaffold(
      appBar: AppBar(title: Text(t('Межгород'))),
      floatingActionButton: FloatingActionButton.extended(
        backgroundColor: AppColors.accent,
        foregroundColor: AppColors.ink,
        icon: const Icon(Icons.add),
        label: Text(t('Новый рейс')),
        onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const CreateTripScreen())),
      ),
      body: RefreshIndicator(
        onRefresh: s.refreshAll,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 96), children: [
          _Header(t('Мои рейсы')),
          if (active.isEmpty)
            Text(t('Рейсов нет. Создайте рейс — он появится у пассажиров, или возьмите заявку ниже.'), style: const TextStyle(color: AppColors.muted)),
          for (final tr in active) _TripCard(trip: tr),
          _Header(t('Заявки пассажиров'), count: s.requests.length),
          if (s.requests.isEmpty) Text(t('Новых заявок нет — они появятся здесь сразу, как пассажир оставит заявку.'), style: const TextStyle(color: AppColors.muted)),
          for (final r in s.requests) _RequestCard(req: r),
          if (done.isNotEmpty) ...[
            _Header(t('За последние сутки')),
            for (final tr in done) _TripCard(trip: tr),
          ],
        ]),
      ),
    );
  }
}

class _Header extends StatelessWidget {
  final String text;
  final int? count;
  const _Header(this.text, {this.count});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 18, bottom: 8),
        child: Row(children: [
          Text(text, style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
          if (count != null && count! > 0) ...[
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(10)),
              child: Text('$count', style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
            ),
          ],
        ]),
      );
}

class _TripCard extends StatelessWidget {
  final Map<String, dynamic> trip;
  const _TripCard({required this.trip});
  @override
  Widget build(BuildContext context) {
    final taken = (trip['taken'] as List?)?.length ?? 0;
    final total = trip['seatsTotal'] as int;
    final at = localTime(trip['departAt']);
    return Card(
      elevation: 0,
      color: AppColors.surface,
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => TripScreen(tripId: trip['id']))),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(children: [
            Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(hhmm(at), style: const TextStyle(fontSize: 24, fontWeight: FontWeight.w800)),
              Text(dateTime(at).substring(0, 5), style: const TextStyle(color: AppColors.muted)),
            ]),
            const SizedBox(width: 16),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${trip['title']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                const SizedBox(height: 4),
                Text(t('Занято {p0} из {p1} · {p2}', {'p0': taken, 'p1': total, 'p2': sum((trip['revenue'] as num).toInt())}),
                    style: const TextStyle(color: AppColors.muted)),
              ]),
            ),
            _StatusChip(status: trip['status']),
          ]),
        ),
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  final String status;
  const _StatusChip({required this.status});
  @override
  Widget build(BuildContext context) {
    final c = switch (status) { 'ON_ROUTE' => const Color(0xFF2563EB), 'FINISHED' => AppColors.success, 'CANCELLED' => AppColors.danger, _ => AppColors.ink };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
      decoration: BoxDecoration(color: c.withOpacity(0.12), borderRadius: BorderRadius.circular(10)),
      child: Text(t(tripStatusRu[status] ?? status), style: TextStyle(color: c, fontWeight: FontWeight.w600, fontSize: 12)),
    );
  }
}

class _RequestCard extends StatelessWidget {
  final Map<String, dynamic> req;
  const _RequestCard({required this.req});

  Future<void> _take(BuildContext context) async {
    final s = context.read<RouteState>();
    final wanted = localTime(req['wantedAt']);
    // водитель может сдвинуть время выезда; пассажир получит уведомление с новым временем
    final time = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(wanted), helpText: t('Время выезда'));
    if (time == null) return;
    final at = DateTime(wanted.year, wanted.month, wanted.day, time.hour, time.minute);
    final r = await s.takeRequest(req['id'], departAt: at); // ответ: {trip, booking}
    if (context.mounted) Navigator.push(context, MaterialPageRoute(builder: (_) => TripScreen(tripId: r['trip']['id'])));
  }

  @override
  Widget build(BuildContext context) {
    final wanted = localTime(req['wantedAt']);
    return Card(
      elevation: 0,
      margin: const EdgeInsets.only(bottom: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: AppColors.accent, width: 1.5)),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(children: [
            Expanded(child: Text('${req['title']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700))),
            Text(sum((req['price'] as num).toInt()), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
          ]),
          const SizedBox(height: 4),
          Text(t('{p0} · {p1}', {'p0': dateTime(wanted), 'p1': req['wholeCar'] == true ? t('вся машина') : t('{p0} мест', {'p0': req['seatCount']})}),
              style: const TextStyle(color: AppColors.muted)),
          if (req['pickupAddress'] != null) Padding(padding: const EdgeInsets.only(top: 6), child: RouteLine(from: '${req['pickupAddress']}', to: req['dropoffAddress'])),
          if ((req['comment'] ?? '').toString().isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text('«${req['comment']}»')),
          const SizedBox(height: 10),
          AsyncButton(label: t('Взять заявку'), onPressed: () => _take(context)),
        ]),
      ),
    );
  }
}

/// Создание рейса: направление, дата и время, места, разрешить ли выкуп всей машины.
class CreateTripScreen extends StatefulWidget {
  const CreateTripScreen({super.key});
  @override
  State<CreateTripScreen> createState() => _CreateTripScreenState();
}

class _CreateTripScreenState extends State<CreateTripScreen> {
  List<Map<String, dynamic>>? _dirs;
  String? _dirId;
  DateTime _at = DateTime.now().add(const Duration(hours: 2));
  int? _seats;
  bool _whole = true;
  final _comment = TextEditingController();

  @override
  void initState() {
    super.initState();
    final s = context.read<RouteState>();
    s.directions().then((d) {
      if (!mounted) return;
      setState(() {
          _dirs = d;
          _dirId = d.isNotEmpty ? d.first['id'] : null;
          _seats = (s.profile?['car']?['seats'] as num?)?.toInt() ?? 4;
      });
    }).catchError((e) {
      if (mounted) showError(context, e);
    });
  }

  Future<void> _pickDate() async {
    final d = await showDatePicker(context: context, initialDate: _at, firstDate: DateTime.now(), lastDate: DateTime.now().add(const Duration(days: 14)));
    if (d == null || !mounted) return;
    final tm = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(_at));
    if (tm == null) return;
    setState(() => _at = DateTime(d.year, d.month, d.day, tm.hour, tm.minute));
  }

  @override
  Widget build(BuildContext context) {
    final dir = _dirs?.firstWhere((x) => x['id'] == _dirId, orElse: () => {});
    return Scaffold(
      appBar: AppBar(title: Text(t('Новый рейс'))),
      body: _dirs == null
          ? const Center(child: CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.all(16), children: [
              DropdownButtonFormField<String>(
                value: _dirId,
                decoration: InputDecoration(labelText: t('Направление')),
                items: [for (final d in _dirs!) DropdownMenuItem(value: d['id'] as String, child: Text('${d['fromCity']} → ${d['toCity']}'))],
                onChanged: (v) => setState(() => _dirId = v),
              ),
              if (dir != null && dir.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(t('{p0} км · в пути ~{p1} · место {p2} · вся машина {p3}', {
                  'p0': dir['distanceKm'], 'p1': '${(dir['durationMin'] as int) ~/ 60} ч ${(dir['durationMin'] as int) % 60} мин',
                  'p2': sum(dir['seatPrice']), 'p3': sum(dir['carPrice']),
                }), style: const TextStyle(color: AppColors.muted)),
              ],
              const SizedBox(height: 14),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.schedule),
                title: Text(t('Выезд')),
                subtitle: Text(dateTime(_at), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.ink)),
                trailing: TextButton(onPressed: _pickDate, child: Text(t('Изменить'))),
              ),
              Row(children: [
                Expanded(child: Text(t('Мест для пассажиров'), style: const TextStyle(fontSize: 16))),
                IconButton(onPressed: (_seats ?? 4) > 1 ? () => setState(() => _seats = _seats! - 1) : null, icon: const Icon(Icons.remove_circle_outline)),
                Text('${_seats ?? 4}', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
                IconButton(onPressed: (_seats ?? 4) < 20 ? () => setState(() => _seats = _seats! + 1) : null, icon: const Icon(Icons.add_circle_outline)),
              ]),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                value: _whole,
                title: Text(t('Можно выкупить всю машину')),
                subtitle: Text(t('Пока мест не продано, пассажир может забрать машину целиком по цене оператора')),
                onChanged: (v) => setState(() => _whole = v),
              ),
              TextField(controller: _comment, maxLength: 200,
                  decoration: InputDecoration(labelText: t('Комментарий для пассажиров'), hintText: t('Например: выезд от Алмазара, есть кондиционер'))),
              const SizedBox(height: 12),
              AsyncButton(
                label: t('Опубликовать рейс'),
                onPressed: _dirId == null
                    ? null
                    : () async {
                        final trip = await context.read<RouteState>().createTrip({
                          'directionId': _dirId,
                          'departAt': _at.toUtc().toIso8601String(),
                          'seatsTotal': _seats,
                          'wholeCarAllowed': _whole,
                          if (_comment.text.trim().isNotEmpty) 'comment': _comment.text.trim(),
                        });
                        if (context.mounted) Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => TripScreen(tripId: trip['id'])));
                      },
              ),
            ]),
    );
  }
}
