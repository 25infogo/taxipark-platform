// «Мои поездки»: список с фильтром и подгрузкой, подробная карточка поездки (маршрут, время, водитель и машина,
// из чего сложилась цена, оплата, оценка) и действия — повторить, оценить, сообщить о проблеме, забытая вещь,
// отменить предзаказ.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../client_state.dart';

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

const _cancelledBy = {'CLIENT': 'вы', 'DRIVER': 'водитель', 'DISPATCHER': 'оператор', 'SYSTEM': 'нет свободных машин'};
const _pay = {'CASH': 'Наличные', 'CARD': 'Карта', 'CLICK': 'Click', 'PAYME': 'Payme'};

class TripsScreen extends StatefulWidget {
  const TripsScreen({super.key});
  @override
  State<TripsScreen> createState() => _TripsScreenState();
}

class _TripsScreenState extends State<TripsScreen> {
  String? _status; // null — все, COMPLETED, CANCELLED
  List<Map<String, dynamic>> _list = [];
  bool _loading = true, _more = false;
  Object? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load({bool append = false}) async {
    setState(() { _loading = true; _error = null; });
    try {
      final r = await context.read<Api>().get('/orders', {
        'limit': 30, 'offset': append ? _list.length : 0, if (_status != null) 'status': _status,
      }) as List;
      final items = [for (final x in r) Map<String, dynamic>.from(x)];
      if (!mounted) return;
      setState(() { _list = append ? [..._list, ...items] : items; _more = items.length >= 30; });
    } catch (e) {
      if (mounted) setState(() => _error = e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Мои поездки'))),
        body: Column(children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            child: Row(children: [
              for (final f in [(null, 'Все'), ('COMPLETED', 'Выполненные'), ('CANCELLED', 'Отменённые')])
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(t(f.$2)),
                    selected: _status == f.$1,
                    onSelected: (_) { setState(() => _status = f.$1); _load(); },
                  ),
                ),
            ]),
          ),
          if (_loading && _list.isEmpty) const LinearProgressIndicator(minHeight: 2),
          Expanded(
            child: RefreshIndicator(
              onRefresh: _load,
              child: _error != null && _list.isEmpty
                  ? ListView(children: [Padding(padding: const EdgeInsets.all(32), child: Center(child: Text('$_error', textAlign: TextAlign.center)))])
                  : !_loading && _list.isEmpty
                      ? ListView(children: [
                          const SizedBox(height: 120),
                          const Icon(Icons.local_taxi_outlined, size: 56, color: AppColors.muted),
                          const SizedBox(height: 12),
                          Center(child: Text(t('Поездок пока не было'), style: const TextStyle(color: AppColors.muted))),
                        ])
                      : ListView.separated(
                          padding: const EdgeInsets.fromLTRB(12, 0, 12, 24),
                          itemCount: _list.length + (_more ? 1 : 0),
                          separatorBuilder: (_, __) => const SizedBox(height: 8),
                          itemBuilder: (_, i) {
                            if (i == _list.length) {
                              return TextButton(onPressed: _loading ? null : () => _load(append: true), child: Text(t('Показать ещё')));
                            }
                            return _TripCard(o: _list[i], onChanged: _load);
                          },
                        ),
            ),
          ),
        ]),
      );
}

class _TripCard extends StatelessWidget {
  final Map<String, dynamic> o;
  final VoidCallback onChanged;
  const _TripCard({required this.o, required this.onChanged});

  @override
  Widget build(BuildContext context) {
    final st = '${o['status']}';
    final price = (o['toPay'] ?? o['finalPrice'] ?? o['estimatedPrice'] ?? 0) as num;
    return Card(
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () async {
          await Navigator.of(context).push(MaterialPageRoute(builder: (_) => TripDetailsScreen(id: '${o['id']}')));
          onChanged();
        },
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text(_when(o['scheduledAt'] ?? o['createdAt']), style: const TextStyle(fontWeight: FontWeight.w700)),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                decoration: BoxDecoration(color: _statusColor(st).withValues(alpha: .15), borderRadius: BorderRadius.circular(8)),
                child: Text(parseStatus(st).title, style: TextStyle(color: _statusColor(st), fontSize: 12, fontWeight: FontWeight.w600)),
              ),
              const Spacer(),
              Text(st == 'CANCELLED' ? '—' : sum(price.toInt()), style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 16)),
            ]),
            const SizedBox(height: 8),
            _Point(color: AppColors.success, text: '${o['fromAddress']}'),
            if (o['toAddress'] != null) _Point(color: AppColors.route, text: '${o['toAddress']}'),
            if (o['driverName'] != null || o['car'] != null) ...[
              const SizedBox(height: 6),
              Text([o['driverName'], o['car'], o['plate']].where((x) => x != null).join(' · '),
                  maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            ],
            if (st == 'COMPLETED' && o['clientRating'] == null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(t('Оцените поездку'), style: const TextStyle(color: AppColors.accent, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ),
          ]),
        ),
      ),
    );
  }
}

class _Point extends StatelessWidget {
  final Color color;
  final String text;
  const _Point({required this.color, required this.text});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Row(children: [
          Icon(Icons.circle, size: 9, color: color),
          const SizedBox(width: 8),
          Expanded(child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis)),
        ]),
      );
}

class TripDetailsScreen extends StatefulWidget {
  final String id;
  const TripDetailsScreen({super.key, required this.id});
  @override
  State<TripDetailsScreen> createState() => _TripDetailsScreenState();
}

class _TripDetailsScreenState extends State<TripDetailsScreen> {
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

  Future<void> _rate() async {
    var rating = 5;
    final review = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => StatefulBuilder(builder: (d, set) => AlertDialog(
            title: Text(t('Оцените поездку')),
            content: Column(mainAxisSize: MainAxisSize.min, children: [
              Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                for (var i = 1; i <= 5; i++)
                  IconButton(onPressed: () => set(() => rating = i), icon: Icon(i <= rating ? Icons.star : Icons.star_border, color: AppColors.accent, size: 32)),
              ]),
              TextField(controller: review, maxLength: 500, decoration: InputDecoration(labelText: t('Отзыв (необязательно)'))),
            ]),
            actions: [
              TextButton(onPressed: () => Navigator.pop(d, false), child: Text(t('Отмена'))),
              FilledButton(onPressed: () => Navigator.pop(d, true), child: Text(t('Оценить'))),
            ],
          )),
    );
    if (ok != true || !mounted) return;
    try {
      await context.read<Api>().post('/orders/${widget.id}/rate', {'rating': rating, if (review.text.trim().isNotEmpty) 'review': review.text.trim()});
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('Спасибо за оценку!'))));
      _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  Future<void> _cancelPreorder() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(t('Отменить предзаказ?')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(d, false), child: Text(t('Назад'))),
          FilledButton(onPressed: () => Navigator.pop(d, true), child: Text(t('Отменить предзаказ'))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    try {
      await context.read<Api>().post('/orders/${widget.id}/cancel', {'reason': t('Отмена предзаказа')});
      _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  Widget build(BuildContext context) {
    final o = _o;
    if (o == null) {
      return Scaffold(
        appBar: AppBar(title: Text(t('Поездка'))),
        body: Center(child: _error != null ? Text('$_error', textAlign: TextAlign.center) : const CircularProgressIndicator()),
      );
    }
    final st = '${o['status']}';
    final driver = o['driver'] as Map?;
    final car = driver?['car'] as Map?;
    final title = '№${o['number']} · ${o['fromAddress']}';
    final surcharges = ((o['surcharges'] as List?) ?? const []).cast<Map>();
    int n(dynamic v) => ((v ?? 0) as num).toInt();
    final dist = n(o['actualDistanceM'] ?? o['estDistanceM']);
    final started = DateTime.tryParse('${o['startedAt'] ?? ''}');
    final completed = DateTime.tryParse('${o['completedAt'] ?? ''}');
    final minutes = started != null && completed != null ? completed.difference(started).inMinutes : null;
    final s = context.read<ClientState>();

    return Scaffold(
      appBar: AppBar(title: Text(t('Поездка №{p0}', {'p0': o['number']}))),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.fromLTRB(16, 8, 16, 24), children: [
          Row(children: [
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(color: _statusColor(st).withValues(alpha: .15), borderRadius: BorderRadius.circular(10)),
              child: Text(parseStatus(st).title, style: TextStyle(color: _statusColor(st), fontWeight: FontWeight.w700)),
            ),
            const Spacer(),
            Text(_when(o['scheduledAt'] ?? o['createdAt']), style: const TextStyle(color: AppColors.muted)),
          ]),
          const SizedBox(height: 14),
          _Section(children: [
            _Point(color: AppColors.success, text: '${o['fromAddress']}${o['entrance'] != null ? ', ${t('подъезд')} ${o['entrance']}' : ''}'),
            for (final stop in ((o['stops'] as List?) ?? const [])) _Point(color: AppColors.accent, text: '${stop['address']}'),
            _Point(color: AppColors.route, text: '${o['toAddress'] ?? t('По счётчику, без точки назначения')}'),
            if (dist > 0 || minutes != null) ...[
              const SizedBox(height: 8),
              Text([if (dist > 0) km(dist), if (minutes != null) t('{p0} мин в пути', {'p0': minutes}), '${o['tariff']?['name'] ?? ''}'].where((x) => x.isNotEmpty).join(' · '),
                  style: const TextStyle(color: AppColors.muted)),
            ],
          ]),
          if (driver != null)
            _Section(title: t('Водитель'), children: [
              Text('${driver['name'] ?? ''}  ★ ${(driver['rating'] as num?)?.toStringAsFixed(1) ?? ''}', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
              if (car != null) Text('${car['color'] ?? ''} ${car['brand'] ?? ''} ${car['model'] ?? ''} · ${car['plate'] ?? ''}', style: const TextStyle(color: AppColors.muted)),
            ]),
          if (st != 'CANCELLED')
            _Section(title: t('Стоимость'), children: [
              _Line(t('Поездка, тариф {p0}', {'p0': o['tariff']?['name'] ?? ''}), sum(n(o['finalPrice'] ?? o['priceNow'] ?? o['estimatedPrice']))),
              for (final x in surcharges)
                _Line('   ${t('в т. ч.')} ${Lang.code == 'uz' ? x['nameUz'] ?? x['nameRu'] : x['nameRu']}', sum(n(x['amount']))),
              if (n(o['waitPaidMin']) > 0) _Line(t('Платное ожидание, {p0} мин', {'p0': o['waitPaidMin']}), ''),
              if (n(o['discount']) > 0) _Line(t('Скидка'), '−${sum(n(o['discount']))}'),
              if (n(o['bonusUsed']) > 0) _Line(t('Оплачено бонусами'), '−${sum(n(o['bonusUsed']))}'),
              const Divider(),
              _Line(t('К оплате'), sum(n(o['toPay'] ?? o['finalPrice'] ?? o['priceNow'] ?? o['estimatedPrice'])), bold: true),
              if (n(o['tips']) > 0) _Line(t('Чаевые водителю'), sum(n(o['tips']))),
              _Line(t('Оплата'), '${t(_pay['${o['paymentMethod']}'] ?? '${o['paymentMethod']}')}${o['paymentStatus'] == 'PAID' ? ' · ${t('оплачено')}' : o['paymentStatus'] == 'PENDING' && st == 'COMPLETED' ? ' · ${t('ожидает оплаты')}' : ''}'),
            ]),
          if (st == 'CANCELLED')
            _Section(title: t('Отмена'), children: [
              Text(t('Отменил: {p0}', {'p0': t(_cancelledBy['${o['cancelledBy']}'] ?? '—')})),
              if (o['cancelReason'] != null) Text('${o['cancelReason']}', style: const TextStyle(color: AppColors.muted)),
            ]),
          if (st == 'COMPLETED')
            _Section(title: t('Ваша оценка'), children: [
              if (o['clientRating'] != null) ...[
                Row(children: [for (var i = 1; i <= 5; i++) Icon(i <= n(o['clientRating']) ? Icons.star : Icons.star_border, color: AppColors.accent)]),
                if (o['clientReview'] != null) Text('${o['clientReview']}', style: const TextStyle(color: AppColors.muted)),
              ] else
                OutlinedButton.icon(onPressed: _rate, icon: const Icon(Icons.star_outline), label: Text(t('Оценить поездку'))),
            ]),
          const SizedBox(height: 8),
          if (st == 'SCHEDULED')
            OutlinedButton.icon(onPressed: _cancelPreorder, icon: const Icon(Icons.event_busy), label: Text(t('Отменить предзаказ'))),
          if (st == 'COMPLETED' || st == 'CANCELLED') ...[
            FilledButton.icon(
              style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
              onPressed: () async {
                final nav = Navigator.of(context);
                await s.repeat('${o['id']}');
                nav.popUntil((r) => r.isFirst);
              },
              icon: const Icon(Icons.replay),
              label: Text(t('Повторить поездку')),
            ),
            const SizedBox(height: 4),
            ListTile(
              leading: const Icon(Icons.report_outlined),
              title: Text(t('Сообщить о проблеме')),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => CreateTicketScreen(orderId: '${o['id']}', orderTitle: title))),
            ),
            if (driver != null)
              ListTile(
                leading: const Icon(Icons.search),
                title: Text(t('Забыл вещь в машине')),
                onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => CreateTicketScreen(orderId: '${o['id']}', initialKind: 'LOST_ITEM', orderTitle: title))),
              ),
          ],
        ]),
      ),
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
          Text(value, style: TextStyle(fontWeight: bold ? FontWeight.w800 : FontWeight.w600, fontSize: bold ? 17 : 14)),
        ]),
      );
}
