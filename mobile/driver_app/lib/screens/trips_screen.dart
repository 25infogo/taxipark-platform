// «Заказы» водителя: итоги за период (сколько заработал чистыми, комиссия, наличные и безнал),
// список поездок с доходом по каждой и карточка поездки — маршрут, время, из чего сложился доход, оценка.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

Color _statusColor(String s) => switch (s) {
      'COMPLETED' => AppColors.success,
      'CANCELLED' || 'NO_DRIVERS' => AppColors.danger,
      'SCHEDULED' => AppColors.route,
      _ => AppColors.accent,
    };

String _when(dynamic iso) {
  final d = DateTime.tryParse('${iso ?? ''}')?.toLocal();
  return d == null ? '—' : dateTime(d);
}

int _n(dynamic v) => ((v ?? 0) as num).toInt();

const _cancelledBy = {'CLIENT': 'клиент', 'DRIVER': 'вы', 'DISPATCHER': 'оператор', 'SYSTEM': 'система'};
const _pay = {'CASH': 'Наличные', 'CARD': 'Карта', 'CLICK': 'Click', 'PAYME': 'Payme'};

class DriverTripsScreen extends StatefulWidget {
  const DriverTripsScreen({super.key});
  @override
  State<DriverTripsScreen> createState() => _DriverTripsScreenState();
}

class _DriverTripsScreenState extends State<DriverTripsScreen> {
  static const _periods = [('today', 'Сегодня'), ('week', '7 дней'), ('month', '30 дней'), ('all', 'Всё время')];
  String _period = 'today';
  String? _status;
  Map<String, dynamic>? _summary;
  List<Map<String, dynamic>> _list = [];
  bool _loading = true, _more = false;

  Map<String, dynamic> get _range {
    final now = DateTime.now();
    final day0 = DateTime(now.year, now.month, now.day);
    final from = switch (_period) {
      'today' => day0,
      'week' => day0.subtract(const Duration(days: 6)),
      'month' => day0.subtract(const Duration(days: 29)),
      _ => null,
    };
    return {if (from != null) 'from': from.toUtc().toIso8601String()};
  }

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({bool append = false}) async {
    setState(() => _loading = true);
    final api = context.read<Api>();
    try {
      final r = await api.get('/driver/orders', {..._range, 'limit': 30, 'offset': append ? _list.length : 0, if (_status != null) 'status': _status}) as List;
      final items = [for (final x in r) Map<String, dynamic>.from(x)];
      Map<String, dynamic>? sm = _summary;
      if (!append) sm = Map<String, dynamic>.from(await api.get('/driver/orders/summary', _range));
      if (!mounted) return;
      setState(() { _list = append ? [..._list, ...items] : items; _more = items.length >= 30; _summary = sm; });
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final sm = _summary;
    return Scaffold(
      appBar: AppBar(title: Text(t('Мои заказы'))),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(12, 4, 12, 24), children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              for (final p in _periods)
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(label: Text(t(p.$2)), selected: _period == p.$1, onSelected: (_) { setState(() => _period = p.$1); _load(); }),
                ),
            ]),
          ),
          const SizedBox(height: 10),
          if (sm != null)
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(color: Theme.of(context).cardColor, borderRadius: BorderRadius.circular(18)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(t('Заработано чистыми'), style: const TextStyle(color: AppColors.muted)),
                Text(sum(_n(sm['net'])), style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800, color: AppColors.success)),
                const SizedBox(height: 10),
                Wrap(spacing: 18, runSpacing: 8, children: [
                  _Fig(t('поездок'), '${sm['completed']}'),
                  _Fig(t('выручка'), sum(_n(sm['gross']))),
                  _Fig(t('комиссия'), '−${sum(_n(sm['commission']))}'),
                  if (_n(sm['tips']) > 0) _Fig(t('чаевые'), sum(_n(sm['tips']))),
                  _Fig(t('наличными'), sum(_n(sm['cash']))),
                  _Fig(t('безнал'), sum(_n(sm['cashless']))),
                  if (_n(sm['distanceM']) > 0) _Fig(t('пробег'), km(_n(sm['distanceM']))),
                  if (_n(sm['cancelled']) > 0) _Fig(t('отменено'), '${sm['cancelled']}'),
                ]),
              ]),
            ),
          const SizedBox(height: 10),
          Row(children: [
            for (final f in [(null, 'Все'), ('COMPLETED', 'Выполненные'), ('CANCELLED', 'Отменённые')])
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: FilterChip(label: Text(t(f.$2)), selected: _status == f.$1, onSelected: (_) { setState(() => _status = f.$1); _load(); }),
              ),
          ]),
          const SizedBox(height: 8),
          if (_loading && _list.isEmpty) const LinearProgressIndicator(minHeight: 2),
          if (!_loading && _list.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 60),
              child: Center(child: Text(t('За этот период заказов нет'), style: const TextStyle(color: AppColors.muted))),
            ),
          for (final o in _list) _TripCard(o: o),
          if (_more) TextButton(onPressed: _loading ? null : () => _load(append: true), child: Text(t('Показать ещё'))),
        ]),
      ),
    );
  }
}

class _Fig extends StatelessWidget {
  final String label, value;
  const _Fig(this.label, this.value);
  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(value, style: const TextStyle(fontWeight: FontWeight.w700)),
        Text(label, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
      ]);
}

class _TripCard extends StatelessWidget {
  final Map<String, dynamic> o;
  const _TripCard({required this.o});
  @override
  Widget build(BuildContext context) {
    final st = '${o['status']}';
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => DriverTripDetailsScreen(id: '${o['id']}'))),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text(_when(o['completedAt'] ?? o['scheduledAt'] ?? o['createdAt']), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(width: 8),
              Text(parseStatus(st).title, style: TextStyle(color: _statusColor(st), fontSize: 12.5, fontWeight: FontWeight.w600)),
              const Spacer(),
              if (st == 'COMPLETED')
                Text('+${sum(_n(o['earned']))}', style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16, color: AppColors.success)),
            ]),
            const SizedBox(height: 6),
            Text('${o['fromAddress']}', maxLines: 1, overflow: TextOverflow.ellipsis),
            Text('→ ${o['toAddress'] ?? t('по счётчику')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted)),
            if (st == 'COMPLETED')
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  [sum(_n(o['finalPrice'])), t(_pay['${o['paymentMethod']}'] ?? ''), if (_n(o['distanceM']) > 0) km(_n(o['distanceM'])), '${o['tariff'] ?? ''}']
                      .where((x) => x.isNotEmpty).join(' · '),
                  style: const TextStyle(color: AppColors.muted, fontSize: 12.5),
                ),
              ),
          ]),
        ),
      ),
    );
  }
}

class DriverTripDetailsScreen extends StatefulWidget {
  final String id;
  const DriverTripDetailsScreen({super.key, required this.id});
  @override
  State<DriverTripDetailsScreen> createState() => _DriverTripDetailsScreenState();
}

class _DriverTripDetailsScreenState extends State<DriverTripDetailsScreen> {
  Map<String, dynamic>? _o;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final r = Map<String, dynamic>.from(await context.read<Api>().get('/orders/${widget.id}'));
      if (mounted) setState(() { _o = r; _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final o = _o;
    if (o == null) {
      return Scaffold(
        appBar: AppBar(title: Text(t('Заказ'))),
        body: Center(child: _error != null ? Text('$_error', textAlign: TextAlign.center) : const CircularProgressIndicator()),
      );
    }
    final st = '${o['status']}';
    final client = o['client'] as Map?;
    final surcharges = ((o['surcharges'] as List?) ?? const []).cast<Map>();
    final price = _n(o['finalPrice'] ?? o['priceNow'] ?? o['estimatedPrice']);
    final earned = price - _n(o['commission']) + _n(o['tips']);
    final dist = _n(o['actualDistanceM'] ?? o['estDistanceM']);
    final started = DateTime.tryParse('${o['startedAt'] ?? ''}');
    final completed = DateTime.tryParse('${o['completedAt'] ?? ''}');
    final minutes = started != null && completed != null ? completed.difference(started).inMinutes : null;
    return Scaffold(
      appBar: AppBar(title: Text(t('Заказ №{p0}', {'p0': o['number']}))),
      body: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
        Row(children: [
          Text(parseStatus(st).title, style: TextStyle(color: _statusColor(st), fontWeight: FontWeight.w700, fontSize: 16)),
          const Spacer(),
          Text(_when(o['createdAt']), style: const TextStyle(color: AppColors.muted)),
        ]),
        const SizedBox(height: 12),
        _Section(children: [
          Text('${o['fromAddress']}${o['entrance'] != null ? ', ${t('подъезд')} ${o['entrance']}' : ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
          for (final stop in ((o['stops'] as List?) ?? const [])) Text('• ${stop['address']}'),
          Text('→ ${o['toAddress'] ?? t('по счётчику')}'),
          const SizedBox(height: 6),
          Text([
            if (dist > 0) km(dist),
            if (minutes != null) t('{p0} мин в пути', {'p0': minutes}),
            '${o['tariff']?['name'] ?? ''}',
          ].where((x) => x.isNotEmpty).join(' · '), style: const TextStyle(color: AppColors.muted)),
          if (o['assignedAt'] != null || o['startedAt'] != null)
            Text(
              [
                if (o['assignedAt'] != null) '${t('принят')} ${_when(o['assignedAt'])}',
                if (o['startedAt'] != null) '${t('посадка')} ${_when(o['startedAt'])}',
                if (o['completedAt'] != null) '${t('завершён')} ${_when(o['completedAt'])}',
              ].join(' · '),
              style: const TextStyle(color: AppColors.muted, fontSize: 12.5),
            ),
        ]),
        if (client != null)
          _Section(title: t('Клиент'), children: [
            Text('${client['name'] ?? t('Клиент')}  ★ ${(client['rating'] as num?)?.toStringAsFixed(1) ?? ''}'),
            if (o['driverRating'] != null) Text(t('Ваша оценка клиенту: {p0}', {'p0': o['driverRating']}), style: const TextStyle(color: AppColors.muted)),
            if (o['clientRating'] != null) Text(t('Оценка клиента вам: {p0}', {'p0': o['clientRating']}), style: const TextStyle(color: AppColors.muted)),
          ]),
        if (st == 'COMPLETED')
          _Section(title: t('Доход'), children: [
            _Line(t('Цена поездки'), sum(price)),
            for (final x in surcharges) _Line('   ${t('в т. ч.')} ${Lang.code == 'uz' ? x['nameUz'] ?? x['nameRu'] : x['nameRu']}', sum(_n(x['amount']))),
            _Line(t('Комиссия парка'), '−${sum(_n(o['commission']))}'),
            if (_n(o['tips']) > 0) _Line(t('Чаевые'), '+${sum(_n(o['tips']))}'),
            const Divider(),
            _Line(t('Ваш доход'), sum(earned), bold: true),
            _Line(t('Оплата'), t(_pay['${o['paymentMethod']}'] ?? '${o['paymentMethod']}')),
            if (o['paymentMethod'] == 'CASH' && _n(o['toPay']) != price)
              Text(t('Наличными с клиента: {p0}', {'p0': sum(_n(o['toPay']))}),
                  style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
          ]),
        if (st == 'CANCELLED')
          _Section(title: t('Отмена'), children: [
            Text(t('Отменил: {p0}', {'p0': t(_cancelledBy['${o['cancelledBy']}'] ?? '—')})),
            if (o['cancelReason'] != null) Text('${o['cancelReason']}', style: const TextStyle(color: AppColors.muted)),
          ]),
        ListTile(
          leading: const Icon(Icons.support_agent),
          title: Text(t('Вопрос по заказу в поддержку')),
          onTap: () => Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => CreateTicketScreen(orderId: '${o['id']}', orderTitle: '№${o['number']} · ${o['fromAddress']}'),
          )),
        ),
      ]),
    );
  }
}

class _Section extends StatelessWidget {
  final String? title;
  final List<Widget> children;
  const _Section({this.title, required this.children});
  @override
  Widget build(BuildContext context) => Card(
        margin: const EdgeInsets.only(bottom: 12),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (title != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(title!, style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 15))),
            ...children,
          ]),
        ),
      );
}

class _Line extends StatelessWidget {
  final String label, value;
  final bool bold;
  const _Line(this.label, this.value, {this.bold = false});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(children: [
          Expanded(child: Text(label, style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w400))),
          Text(value, style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w600, fontSize: bold ? 17 : 14, color: bold ? AppColors.success : null)),
        ]),
      );
}
