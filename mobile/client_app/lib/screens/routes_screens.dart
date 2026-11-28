import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../client_state.dart';
import 'address_search.dart';

// Межгород и городские линии в приложении пассажира.
//
// Межгород: направление → дата → рейс → схема мест (или вся машина) → адрес посадки → бронь.
//           Нет подходящего рейса — заявка на желаемое время: её берёт водитель «Маршрута» или оператор.
// Линия:    линия → остановка посадки и выхода → машины, которые едут в нужную сторону,
//           со свободными местами на участке и временем подхода → бронь мест.
// Оплата — наличными водителю; цены задаёт оператор, сервер считает итог сам.

const bookingStatusRu = {
  'REQUESTED': 'Ищем водителя', 'BOOKED': 'Забронировано', 'BOARDED': 'В пути', 'DONE': 'Поездка завершена',
  'CANCELLED': 'Отменено', 'NO_SHOW': 'Не состоялась',
};

DateTime _local(dynamic iso) => DateTime.parse('$iso').toLocal();
String _carText(Map? c) => c == null ? '' : '${c['color']} ${c['brand']} ${c['model']} · ${c['plate']}';
List<Map<String, dynamic>> _maps(dynamic l) => (l as List).map((e) => Map<String, dynamic>.from(e)).toList();
Color _hex(String? h) => Color(int.parse('ff${(h ?? '#2563eb').replaceFirst('#', '')}', radix: 16));

/// Переключатель категорий на главном экране: Такси / Межгород / Маршрут.
class ServiceSwitch extends StatelessWidget {
  const ServiceSwitch({super.key});
  @override
  Widget build(BuildContext context) {
    Widget chip(String label, IconData icon, {bool active = false, VoidCallback? onTap}) => Expanded(
          child: InkWell(
            borderRadius: BorderRadius.circular(18),
            onTap: onTap,
            child: Container(
              padding: const EdgeInsets.symmetric(vertical: 9, horizontal: 4),
              decoration: BoxDecoration(color: active ? AppColors.accent : Colors.transparent, borderRadius: BorderRadius.circular(18)),
              // на узких экранах подпись уменьшается, а не обрезается
              child: FittedBox(
                fit: BoxFit.scaleDown,
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(icon, size: 18, color: AppColors.ink),
                  const SizedBox(width: 4),
                  Text(label, style: const TextStyle(fontWeight: FontWeight.w600)),
                ]),
              ),
            ),
          ),
        );
    void open(Widget w) => Navigator.push(context, MaterialPageRoute(builder: (_) => w));
    return Material(
      color: Colors.white,
      elevation: 3,
      borderRadius: BorderRadius.circular(22),
      child: Padding(
        padding: const EdgeInsets.all(4),
        child: Row(children: [
          chip(t('Такси'), Icons.local_taxi, active: true),
          chip(t('Межгород'), Icons.alt_route, onTap: () => open(const IntercityScreen())),
          chip(t('Маршрут'), Icons.directions_bus, onTap: () => open(const LinesScreen())),
        ]),
      ),
    );
  }
}

// ================================================================ межгород

class IntercityScreen extends StatefulWidget {
  const IntercityScreen({super.key});
  @override
  State<IntercityScreen> createState() => _IntercityScreenState();
}

class _IntercityScreenState extends State<IntercityScreen> {
  List<Map<String, dynamic>>? _dirs;
  String? _dirId;
  DateTime _day = DateTime.now();
  Map<String, dynamic>? _data; // {direction, date, trips}
  bool _loading = false;

  String get _dayStr => '${_day.year}-${_day.month.toString().padLeft(2, '0')}-${_day.day.toString().padLeft(2, '0')}';

  @override
  void initState() {
    super.initState();
    context.read<Api>().get('/routes/directions').then((l) {
      if (!mounted) return;
      final d = _maps(l);
      setState(() {
        _dirs = d;
        _dirId = d.isNotEmpty ? d.first['id'] : null;
      });
      _load();
    }).catchError((e) {
      if (mounted) showError(context, e);
    });
  }

  Future<void> _load() async {
    if (_dirId == null) return;
    setState(() => _loading = true);
    try {
      final r = await context.read<Api>().get('/routes/directions/$_dirId/trips', {'date': _dayStr});
      if (mounted) setState(() => _data = Map<String, dynamic>.from(r));
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final dir = _data?['direction'] as Map?;
    final trips = _data == null ? <Map<String, dynamic>>[] : _maps(_data!['trips']);
    final days = [for (var i = 0; i < 7; i++) DateTime.now().add(Duration(days: i))];
    return Scaffold(
      appBar: AppBar(title: Text(t('Межгород')), actions: [
        TextButton(onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const MyBookingsScreen())), child: Text(t('Мои брони'))),
      ]),
      body: _dirs == null
          ? const Center(child: CircularProgressIndicator())
          : _dirs!.isEmpty
              ? Center(child: Text(t('Направления пока не открыты'), style: const TextStyle(color: AppColors.muted)))
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(padding: const EdgeInsets.all(16), children: [
                    DropdownButtonFormField<String>(
                      value: _dirId,
                      decoration: InputDecoration(labelText: t('Направление')),
                      items: [for (final d in _dirs!) DropdownMenuItem(value: d['id'] as String, child: Text('${d['fromCity']} → ${d['toCity']}'))],
                      onChanged: (v) {
                        setState(() => _dirId = v);
                        _load();
                      },
                    ),
                    if (dir != null) ...[
                      const SizedBox(height: 8),
                      Text(t('{p0} км · в пути ~{p1} · место от {p2} · вся машина {p3}', {
                        'p0': dir['distanceKm'], 'p1': '${(dir['durationMin'] as int) ~/ 60} ч ${(dir['durationMin'] as int) % 60} мин',
                        'p2': sum(dir['seatPrice']), 'p3': sum(dir['carPrice']),
                      }), style: const TextStyle(color: AppColors.muted)),
                    ],
                    const SizedBox(height: 12),
                    SizedBox(
                      height: 58,
                      child: ListView(scrollDirection: Axis.horizontal, children: [
                        for (final (i, d) in days.indexed)
                          Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: ChoiceChip(
                              selected: d.day == _day.day && d.month == _day.month,
                              label: Text(i == 0 ? t('Сегодня') : i == 1 ? t('Завтра') : dateTime(d).substring(0, 5)),
                              onSelected: (_) {
                                setState(() => _day = d);
                                _load();
                              },
                            ),
                          ),
                      ]),
                    ),
                    if (_loading) const LinearProgressIndicator(),
                    const SizedBox(height: 4),
                    if (!_loading && trips.isEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(vertical: 20),
                        child: Text(t('На эту дату рейсов пока нет. Оставьте заявку — водитель возьмёт её и мы пришлём SMS.'),
                            textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
                      ),
                    for (final tr in trips) _TripTile(trip: tr, direction: Map<String, dynamic>.from(dir!), onBooked: _load),
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      icon: const Icon(Icons.edit_calendar),
                      label: Text(t('Нет подходящего рейса — оставить заявку')),
                      onPressed: dir == null
                          ? null
                          : () => Navigator.push(context, MaterialPageRoute(builder: (_) => IntercityBookScreen(direction: Map<String, dynamic>.from(dir), day: _day))),
                    ),
                  ]),
                ),
    );
  }
}

class _TripTile extends StatelessWidget {
  final Map<String, dynamic> trip;
  final Map<String, dynamic> direction;
  final Future<void> Function() onBooked;
  const _TripTile({required this.trip, required this.direction, required this.onBooked});
  @override
  Widget build(BuildContext context) {
    final at = _local(trip['departAt']);
    final free = trip['free'] as int;
    final d = trip['driver'] as Map;
    return Card(
      elevation: 0,
      color: AppColors.surface,
      margin: const EdgeInsets.only(top: 10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: free == 0
            ? null
            : () async {
                await Navigator.push(context, MaterialPageRoute(builder: (_) => IntercityBookScreen(direction: direction, trip: trip)));
                await onBooked();
              },
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(children: [
            Text(hhmm(at), style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w800)),
            const SizedBox(width: 16),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(_carText(trip['car'] as Map?), style: const TextStyle(fontWeight: FontWeight.w600)),
                Text('${d['name']} · ★ ${d['rating']}', style: const TextStyle(color: AppColors.muted)),
                if ((trip['comment'] ?? '').toString().isNotEmpty) Text('${trip['comment']}', maxLines: 2, overflow: TextOverflow.ellipsis),
              ]),
            ),
            Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Text(free == 0 ? t('мест нет') : t('свободно {p0}', {'p0': free}),
                  style: TextStyle(fontWeight: FontWeight.w700, color: free == 0 ? AppColors.danger : AppColors.success)),
              if (trip['wholeCarAvailable'] == true) Text(t('можно всю машину'), style: const TextStyle(color: AppColors.muted, fontSize: 12)),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// Бронь мест в рейсе (trip != null) или заявка на желаемое время (trip == null).
class IntercityBookScreen extends StatefulWidget {
  final Map<String, dynamic> direction;
  final Map<String, dynamic>? trip;
  final DateTime? day;
  const IntercityBookScreen({super.key, required this.direction, this.trip, this.day});
  @override
  State<IntercityBookScreen> createState() => _IntercityBookScreenState();
}

class _IntercityBookScreenState extends State<IntercityBookScreen> {
  final _seats = <int>{};
  int _count = 1; // заявка: сколько мест
  bool _whole = false;
  GeoPoint? _pickup, _dropoff;
  final _comment = TextEditingController();
  late DateTime _wanted;

  bool get _isRequest => widget.trip == null;

  @override
  void initState() {
    super.initState();
    final d = widget.day ?? DateTime.now();
    final base = DateTime(d.year, d.month, d.day, 8);
    _wanted = base.isAfter(DateTime.now()) ? base : DateTime.now().add(const Duration(hours: 1));
    // адрес посадки по умолчанию — текущая точка подачи такси
    _pickup = context.read<ClientState>().pickup;
  }

  int get _price {
    final dir = widget.direction;
    if (_whole) return dir['carPrice'] as int;
    final n = _isRequest ? _count : _seats.length;
    return n * (dir['seatPrice'] as int) + (_seats.contains(1) ? dir['frontSeatExtra'] as int : 0);
  }

  Future<void> _pick(bool pickup) async {
    final p = await Navigator.push<GeoPoint>(context, MaterialPageRoute(builder: (_) => AddressSearchScreen(
        title: pickup ? t('Откуда вас забрать') : t('Куда отвезти'), near: _pickup)));
    if (p != null) setState(() => pickup ? _pickup = p : _dropoff = p);
  }

  Future<void> _pickTime() async {
    final d = await showDatePicker(context: context, initialDate: _wanted, firstDate: DateTime.now(), lastDate: DateTime.now().add(const Duration(days: 14)));
    if (d == null || !mounted) return;
    final tm = await showTimePicker(context: context, initialTime: TimeOfDay.fromDateTime(_wanted));
    if (tm == null) return;
    setState(() => _wanted = DateTime(d.year, d.month, d.day, tm.hour, tm.minute));
  }

  Future<void> _submit() async {
    if (_pickup == null) throw ApiException(0, t('Укажите адрес, откуда вас забрать'));
    if (!_isRequest && !_whole && _seats.isEmpty) throw ApiException(0, t('Выберите места на схеме'));
    final r = await context.read<Api>().post('/routes/bookings', {
      'directionId': widget.direction['id'],
      if (!_isRequest) 'tripId': widget.trip!['id'],
      if (_whole) 'wholeCar': true,
      if (!_whole && !_isRequest) 'seats': _seats.toList()..sort(),
      if (!_whole && _isRequest) 'seatCount': _count,
      if (_isRequest) 'wantedAt': _wanted.toUtc().toIso8601String(),
      'pickup': _pickup!.toJson(),
      if (_dropoff != null) 'dropoff': _dropoff!.toJson(),
      if (_comment.text.trim().isNotEmpty) 'comment': _comment.text.trim(),
    });
    if (!mounted) return;
    Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => MyBookingsScreen(highlight: r['id'])));
  }

  @override
  Widget build(BuildContext context) {
    final dir = widget.direction;
    final trip = widget.trip;
    final taken = List<int>.from(trip?['taken'] ?? const []);
    final total = (trip?['seatsTotal'] as int?) ?? 4;
    return Scaffold(
      appBar: AppBar(title: Text('${dir['fromCity']} → ${dir['toCity']}')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        if (trip != null) ...[
          Text(t('Выезд {p0}', {'p0': dateTime(_local(trip['departAt']))}), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          Text(_carText(trip['car'] as Map?), style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 16),
          if (trip['wholeCarAvailable'] == true)
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _whole,
              title: Text(t('Вся машина — {p0}', {'p0': sum(dir['carPrice'])})),
              subtitle: Text(t('Едете без попутчиков')),
              onChanged: (v) => setState(() {
                _whole = v;
                _seats.clear();
              }),
            ),
          if (!_whole) ...[
            Text(t('Выберите места'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
            const SizedBox(height: 10),
            Center(child: _SeatPicker(total: total, taken: taken, selected: _seats, onTap: (n) => setState(() => _seats.contains(n) ? _seats.remove(n) : _seats.add(n)))),
            const SizedBox(height: 6),
            Center(
              child: Text(
                (dir['frontSeatExtra'] as int) > 0 ? t('Место 1 — переднее, доплата {p0}', {'p0': sum(dir['frontSeatExtra'])}) : t('Место 1 — переднее'),
                style: const TextStyle(color: AppColors.muted, fontSize: 13)),
            ),
          ],
        ] else ...[
          Text(t('Заявка на поездку'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          Text(t('Водитель возьмёт заявку и подтвердит время — придёт уведомление и SMS с номером машины.'), style: const TextStyle(color: AppColors.muted)),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.schedule),
            title: Text(t('Когда выезжать')),
            subtitle: Text(dateTime(_wanted), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: AppColors.ink)),
            trailing: TextButton(onPressed: _pickTime, child: Text(t('Изменить'))),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            value: _whole,
            title: Text(t('Вся машина — {p0}', {'p0': sum(dir['carPrice'])})),
            onChanged: (v) => setState(() => _whole = v),
          ),
          if (!_whole)
            Row(children: [
              Expanded(child: Text(t('Мест'), style: const TextStyle(fontSize: 16))),
              IconButton(onPressed: _count > 1 ? () => setState(() => _count--) : null, icon: const Icon(Icons.remove_circle_outline)),
              Text('$_count', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
              IconButton(onPressed: _count < 7 ? () => setState(() => _count++) : null, icon: const Icon(Icons.add_circle_outline)),
            ]),
        ],
        const SizedBox(height: 16),
        _AddressRow(icon: Icons.trip_origin, label: t('Откуда забрать'), value: _pickup?.address, onTap: () => _pick(true)),
        const SizedBox(height: 8),
        _AddressRow(icon: Icons.place, label: t('Куда отвезти (необязательно)'), value: _dropoff?.address, onTap: () => _pick(false)),
        const SizedBox(height: 12),
        TextField(controller: _comment, maxLength: 300, decoration: InputDecoration(labelText: t('Комментарий водителю'), hintText: t('Багаж, детское кресло, ориентир'))),
        const SizedBox(height: 8),
        Text(t('Оплата наличными водителю'), style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 8),
        AsyncButton(
          label: _isRequest ? t('Оставить заявку · {p0}', {'p0': sum(_price)}) : t('Забронировать · {p0}', {'p0': sum(_price)}),
          onPressed: _submit,
        ),
      ]),
    );
  }
}

class _AddressRow extends StatelessWidget {
  final IconData icon;
  final String label;
  final String? value;
  final VoidCallback onTap;
  const _AddressRow({required this.icon, required this.label, this.value, required this.onTap});
  @override
  Widget build(BuildContext context) => Material(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(14),
        child: ListTile(
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
          leading: Icon(icon),
          title: Text(value ?? label, style: TextStyle(color: value == null ? AppColors.muted : AppColors.ink)),
          subtitle: value == null ? null : Text(label),
          onTap: onTap,
        ),
      );
}

/// Схема мест с выбором: занятые — тёмные и недоступны, выбранные — жёлтые.
class _SeatPicker extends StatelessWidget {
  final int total;
  final List<int> taken;
  final Set<int> selected;
  final void Function(int) onTap;
  const _SeatPicker({required this.total, required this.taken, required this.selected, required this.onTap});

  Widget _seat(int n) {
    final busy = taken.contains(n), sel = selected.contains(n);
    return GestureDetector(
      onTap: busy ? null : () => onTap(n),
      child: Container(
        width: 56, height: 52, margin: const EdgeInsets.all(4), alignment: Alignment.center,
        decoration: BoxDecoration(
          color: busy ? const Color(0xFFBDBDBD) : sel ? AppColors.accent : Colors.white,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(color: sel ? AppColors.ink : const Color(0xFFDDDDDD), width: sel ? 2 : 1.5),
        ),
        child: busy ? const Icon(Icons.person, color: Colors.white) : Text('$n', style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final rest = [for (var i = 2; i <= total; i++) i];
    return Container(
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(border: Border.all(color: const Color(0xFFE0E0E0)), borderRadius: BorderRadius.circular(24)),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 56, height: 52, margin: const EdgeInsets.all(4), alignment: Alignment.center,
              decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(12)),
              child: const Icon(Icons.airline_seat_recline_normal, color: AppColors.muted)),
          const SizedBox(width: 64),
          _seat(1),
        ]),
        for (var r = 0; r < rest.length; r += 3) Row(mainAxisSize: MainAxisSize.min, children: [for (final n in rest.skip(r).take(3)) _seat(n)]),
      ]),
    );
  }
}

// ================================================================ городские линии

class LinesScreen extends StatelessWidget {
  const LinesScreen({super.key});
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: Text(t('Маршрут')), actions: [
        TextButton(onPressed: () => Navigator.push(context, MaterialPageRoute(builder: (_) => const MyBookingsScreen())), child: Text(t('Мои брони'))),
      ]),
      body: FutureBuilder(
        future: context.read<Api>().get('/routes/lines'),
        builder: (ctx, snap) {
          if (snap.hasError) return Center(child: Text('${snap.error}'));
          if (!snap.hasData) return const Center(child: CircularProgressIndicator());
          final lines = _maps(snap.data);
          if (lines.isEmpty) return Center(child: Text(t('Линии пока не открыты'), style: const TextStyle(color: AppColors.muted)));
          return ListView(padding: const EdgeInsets.all(16), children: [
            Text(t('Машины ходят по постоянному маршруту. Забронируйте место от своей остановки — водитель остановится и заберёт вас.'),
                style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 10),
            for (final l in lines)
              Card(
                elevation: 0,
                color: AppColors.surface,
                margin: const EdgeInsets.only(top: 10),
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
                child: ListTile(
                  contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
                  leading: Container(
                    width: 48, height: 40, alignment: Alignment.center,
                    decoration: BoxDecoration(color: _hex(l['color']), borderRadius: BorderRadius.circular(10)),
                    child: Text('${l['number']}', style: const TextStyle(color: Colors.white, fontSize: 18, fontWeight: FontWeight.w800)),
                  ),
                  title: Text('${l['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text(t('{p0} остановок · {p1}', {'p0': (l['stops'] as List).length, 'p1': sum(l['seatPrice'])})),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.push(context, MaterialPageRoute(builder: (_) => LineBookScreen(line: l))),
                ),
              ),
          ]);
        },
      ),
    );
  }
}

/// Линия: карта, выбор остановок, машины на подходе со свободными местами и временем подхода.
class LineBookScreen extends StatefulWidget {
  final Map<String, dynamic> line;
  const LineBookScreen({super.key, required this.line});
  @override
  State<LineBookScreen> createState() => _LineBookScreenState();
}

class _LineBookScreenState extends State<LineBookScreen> {
  int? _from, _to;
  int _count = 1;
  List<Map<String, dynamic>> _vehicles = [];
  Timer? _timer;

  List<Map<String, dynamic>> get _stops => _maps(widget.line['stops']);

  @override
  void initState() {
    super.initState();
    _from = _nearestStop();
    _load();
    // машины движутся — обновляем каждые 10 секунд
    _timer = Timer.periodic(const Duration(seconds: 10), (_) => _load());
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  /// Ближайшая к точке подачи остановка — как стартовый выбор.
  int? _nearestStop() {
    final p = context.read<ClientState>().pickup;
    if (p == null) return null;
    var best = 0;
    var bestD = double.infinity;
    for (final (i, s) in _stops.indexed) {
      final d = ((s['lat'] as num) - p.lat) * ((s['lat'] as num) - p.lat) + ((s['lng'] as num) - p.lng) * ((s['lng'] as num) - p.lng);
      if (d < bestD) { bestD = d.toDouble(); best = i; }
    }
    return best;
  }

  Future<void> _load() async {
    try {
      final r = await context.read<Api>().get('/routes/lines/${widget.line['id']}/vehicles', {
        if (_from != null && _to != null) 'fromStop': _from,
        if (_from != null && _to != null) 'toStop': _to,
      });
      if (mounted) setState(() => _vehicles = _maps(r['vehicles']));
    } catch (_) {/* следующий опрос */}
  }

  Future<void> _book(Map<String, dynamic> v) async {
    final r = await context.read<Api>().post('/routes/lines/book', {'tripId': v['tripId'], 'fromStop': _from, 'toStop': _to, 'seatCount': _count});
    if (mounted) Navigator.pushReplacement(context, MaterialPageRoute(builder: (_) => MyBookingsScreen(highlight: r['id'])));
  }

  @override
  Widget build(BuildContext context) {
    final l = widget.line;
    final stops = _stops;
    final color = _hex(l['color']);
    final pts = [for (final s in stops) MapPoint((s['lat'] as num).toDouble(), (s['lng'] as num).toDouble())];
    final items = <MapItem>[
      MapObjects.route('line', pts, color: color),
      for (final (i, s) in stops.indexed)
        MapObjects.pin('s$i', (s['lat'] as num).toDouble(), (s['lng'] as num).toDouble(),
            i == _from ? 'assets/pin_a.png' : i == _to ? 'assets/pin_b.png' : 'assets/pin_stop.png', scale: i == _from || i == _to ? 0.6 : 0.4),
      for (final v in _vehicles)
        if (v['lat'] != null) MapObjects.car('car${v['tripId']}', (v['lat'] as num).toDouble(), (v['lng'] as num).toDouble(), (v['heading'] as num? ?? 0).toDouble(), 'assets/car.png'),
    ];
    final ready = _from != null && _to != null && _from != _to;
    final fit = _vehicles.where((v) => v['suits'] == true).toList();
    return Scaffold(
      appBar: AppBar(title: Text(t('Линия {p0}', {'p0': l['number']}))),
      body: Column(children: [
        SizedBox(height: MediaQuery.of(context).size.height * 0.32, child: TaxiMap(items: items, onCreated: (c) => c.fit(pts))),
        Expanded(
          child: ListView(padding: const EdgeInsets.all(16), children: [
            DropdownButtonFormField<int>(
              value: _from,
              decoration: InputDecoration(labelText: t('Остановка посадки')),
              items: [for (final (i, s) in stops.indexed) DropdownMenuItem(value: i, child: Text('${i + 1}. ${s['name']}'))],
              onChanged: (v) { setState(() => _from = v); _load(); },
            ),
            const SizedBox(height: 10),
            DropdownButtonFormField<int>(
              value: _to,
              decoration: InputDecoration(labelText: t('Остановка выхода')),
              items: [for (final (i, s) in stops.indexed) if (i != _from) DropdownMenuItem(value: i, child: Text('${i + 1}. ${s['name']}'))],
              onChanged: (v) { setState(() => _to = v); _load(); },
            ),
            Row(children: [
              Expanded(child: Text(t('Мест'), style: const TextStyle(fontSize: 16))),
              IconButton(onPressed: _count > 1 ? () => setState(() => _count--) : null, icon: const Icon(Icons.remove_circle_outline)),
              Text('$_count', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
              IconButton(onPressed: _count < 10 ? () => setState(() => _count++) : null, icon: const Icon(Icons.add_circle_outline)),
              const SizedBox(width: 8),
              Text(sum(_count * (l['seatPrice'] as int)), style: const TextStyle(fontWeight: FontWeight.w700)),
            ]),
            const SizedBox(height: 8),
            if (!ready)
              Text(t('Выберите остановки — покажем машины, которые едут в вашу сторону.'), style: const TextStyle(color: AppColors.muted))
            else if (fit.isEmpty)
              Text(_vehicles.isEmpty ? t('Сейчас на линии нет машин. Загляните через несколько минут.') : t('Машины на линии едут в другую сторону или уже проехали вашу остановку.'),
                  style: const TextStyle(color: AppColors.muted))
            else
              for (final v in fit) _VehicleTile(v: v, count: _count, onBook: () => _book(v)),
          ]),
        ),
      ]),
    );
  }
}

class _VehicleTile extends StatelessWidget {
  final Map<String, dynamic> v;
  final int count;
  final Future<void> Function() onBook;
  const _VehicleTile({required this.v, required this.count, required this.onBook});
  @override
  Widget build(BuildContext context) {
    final free = (v['free'] as int?) ?? 0;
    final eta = v['etaMin'];
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(eta == null ? t('Время подхода уточняется') : t('Будет через {p0} мин', {'p0': eta}), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700)),
              Text(_carText(v['car'] as Map?), style: const TextStyle(color: AppColors.muted)),
              Text(t('в сторону: {p0}', {'p0': v['towards']}), style: const TextStyle(color: AppColors.muted, fontSize: 13)),
            ]),
          ),
          Text(t('свободно {p0}', {'p0': free}), style: TextStyle(fontWeight: FontWeight.w700, color: free >= count ? AppColors.success : AppColors.danger)),
        ]),
        const SizedBox(height: 8),
        AsyncButton(label: free >= count ? t('Забронировать') : t('Недостаточно мест'), onPressed: free >= count ? onBook : null),
      ]),
    );
  }
}

// ================================================================ мои брони

class MyBookingsScreen extends StatefulWidget {
  final String? highlight;
  const MyBookingsScreen({super.key, this.highlight});
  @override
  State<MyBookingsScreen> createState() => _MyBookingsScreenState();
}

class _MyBookingsScreenState extends State<MyBookingsScreen> {
  List<Map<String, dynamic>>? _items;
  StreamSubscription? _sub;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    // водитель взял заявку, выехал, пассажира посадили — статус меняется сразу
    _sub = context.read<Realtime>().on('booking:update').listen((d) {
      _load();
      final m = d is Map ? d['message'] : null;
      if (m != null && mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$m'), behavior: SnackBarBehavior.floating));
    });
    // положение машины перед выездом и в пути
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => _load());
  }

  @override
  void dispose() {
    _sub?.cancel();
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await context.read<Api>().get('/routes/bookings/my');
      if (mounted) setState(() => _items = _maps(r));
    } catch (e) {
      if (mounted && _items == null) showError(context, e);
    }
  }

  Future<void> _cancel(Map<String, dynamic> b) async {
    final yes = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
          title: Text(t('Отменить бронь?')),
          content: Text(t('Место освободится, водитель получит уведомление.')),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(t('Назад'))),
            TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(t('Отменить бронь'), style: const TextStyle(color: AppColors.danger))),
          ],
        ));
    if (yes != true) return;
    try {
      await context.read<Api>().post('/routes/bookings/${b['id']}/cancel');
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = _items;
    return Scaffold(
      appBar: AppBar(title: Text(t('Мои брони'))),
      body: items == null
          ? const Center(child: CircularProgressIndicator())
          : items.isEmpty
              ? Center(child: Text(t('Броней пока нет'), style: const TextStyle(color: AppColors.muted)))
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(padding: const EdgeInsets.all(16), children: [for (final b in items) _BookingCard(b: b, highlight: b['id'] == widget.highlight, onCancel: () => _cancel(b))]),
                ),
    );
  }
}

class _BookingCard extends StatelessWidget {
  final Map<String, dynamic> b;
  final bool highlight;
  final VoidCallback onCancel;
  const _BookingCard({required this.b, required this.highlight, required this.onCancel});
  @override
  Widget build(BuildContext context) {
    final st = b['status'] as String;
    final trip = b['trip'] as Map?;
    final d = b['driver'] as Map?;
    final when = trip != null ? _local(trip['departAt']) : (b['wantedAt'] != null ? _local(b['wantedAt']) : null);
    final active = ['REQUESTED', 'BOOKED', 'BOARDED'].contains(st);
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: active ? Colors.white : AppColors.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: highlight ? AppColors.accent : const Color(0xFFE6E6E6), width: highlight ? 2 : 1),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Text('${b['title']}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700))),
          Text(t(bookingStatusRu[st] ?? st), style: TextStyle(fontWeight: FontWeight.w600, color: active ? AppColors.success : AppColors.muted)),
        ]),
        const SizedBox(height: 4),
        Text([
          if (when != null && b['kind'] == 'INTERCITY') dateTime(when),
          if (b['kind'] == 'LINE' && b['fromName'] != null) '${b['fromName']} → ${b['toName']}',
          b['wholeCar'] == true ? t('вся машина') : (b['kind'] == 'INTERCITY' && (b['seats'] as List).isNotEmpty ? t('места {p0}', {'p0': (b['seats'] as List).join(', ')}) : t('{p0} мест', {'p0': b['seatCount']})),
          sum((b['price'] as num).toInt()),
        ].join(' · '), style: const TextStyle(color: AppColors.muted)),
        if (b['pickupAddress'] != null) Padding(padding: const EdgeInsets.only(top: 8), child: RouteLine(from: '${b['pickupAddress']}', to: b['dropoffAddress'])),
        if (d != null) ...[
          const Divider(height: 22),
          Row(children: [
            const Icon(Icons.person, color: AppColors.muted),
            const SizedBox(width: 8),
            Expanded(child: Text('${d['name']} · ★ ${d['rating']}\n${_carText(d['car'] as Map?)}')),
            if (active && d['phone'] != null)
              IconButton(onPressed: () => launchUrl(Uri.parse('tel:${d['phone']}')), icon: const Icon(Icons.phone)),
          ]),
          if (d['position'] != null && active)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: SizedBox(
                height: 160,
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(14),
                  child: TaxiMap(
                    items: [
                      MapObjects.car('car', (d['position']['lat'] as num).toDouble(), (d['position']['lng'] as num).toDouble(), (d['position']['heading'] as num? ?? 0).toDouble(), 'assets/car.png'),
                      if (b['pickupLat'] != null) MapObjects.pin('a', (b['pickupLat'] as num).toDouble(), (b['pickupLng'] as num).toDouble(), 'assets/pin_a.png'),
                    ],
                    onCreated: (c) => c.fit([
                      MapPoint((d['position']['lat'] as num).toDouble(), (d['position']['lng'] as num).toDouble()),
                      if (b['pickupLat'] != null) MapPoint((b['pickupLat'] as num).toDouble(), (b['pickupLng'] as num).toDouble()),
                    ]),
                  ),
                ),
              ),
            ),
        ],
        if (st == 'REQUESTED' || st == 'BOOKED') Align(alignment: Alignment.centerRight, child: TextButton(onPressed: onCancel, child: Text(t('Отменить бронь'), style: const TextStyle(color: AppColors.danger)))),
      ]),
    );
  }
}
