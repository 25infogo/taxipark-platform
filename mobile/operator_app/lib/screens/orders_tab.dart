// «Заказы»: активные заказы по вкладкам и «История» (завершённые и отменённые, поиск по номеру, телефону, имени);
// нажатие — карточка заказа с назначением водителя, снятием, перезапуском поиска и отменой.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';
import 'order_sheet.dart';

const _tabs = <(String, Set<String>)>[
  ('Новые', {'SEARCHING', 'NO_DRIVERS', 'SCHEDULED'}),
  ('В работе', {'ASSIGNED', 'ARRIVED'}),
  ('В пути', {'IN_PROGRESS'}),
];

Color statusColor(String s) => switch (s) {
      'SEARCHING' || 'SCHEDULED' => AppColors.accent,
      'NO_DRIVERS' => AppColors.danger,
      'ASSIGNED' => const Color(0xFFF59E0B),
      'ARRIVED' => const Color(0xFFA78BFA),
      'IN_PROGRESS' => const Color(0xFF3B82F6),
      'COMPLETED' => AppColors.success,
      _ => AppColors.muted,
    };

class OrdersTab extends StatelessWidget {
  const OrdersTab({super.key});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    return DefaultTabController(
      length: _tabs.length + 1,
      child: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: Row(children: [
            Text(t('Заказы'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
            const Spacer(),
            IconButton(onPressed: s.refreshAll, icon: const Icon(Icons.refresh)),
          ]),
        ),
        TabBar(
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          indicatorColor: AppColors.success,
          labelColor: Colors.white,
          unselectedLabelColor: AppColors.muted,
          tabs: [
            for (final tab in _tabs) Tab(text: '${t(tab.$1)} (${s.orders.where((o) => tab.$2.contains(o['status'])).length})'),
            Tab(text: t('История')),
          ],
        ),
        Expanded(
          child: TabBarView(children: [
            for (final tab in _tabs) _List(orders: s.orders.where((o) => tab.$2.contains(o['status'])).toList()),
            const _History(),
          ]),
        ),
      ]),
    );
  }
}

class _List extends StatelessWidget {
  final List<Map<String, dynamic>> orders;
  const _List({required this.orders});
  @override
  Widget build(BuildContext context) {
    final s = context.read<OpState>();
    if (orders.isEmpty) {
      return RefreshIndicator(
        onRefresh: s.refreshAll,
        child: ListView(children: [
          const SizedBox(height: 120),
          Center(child: Text(t('Заказов нет'), style: const TextStyle(color: AppColors.muted))),
        ]),
      );
    }
    return RefreshIndicator(
      onRefresh: s.refreshAll,
      child: ListView.separated(
        padding: const EdgeInsets.fromLTRB(12, 12, 12, 24),
        itemCount: orders.length,
        separatorBuilder: (_, __) => const SizedBox(height: 8),
        itemBuilder: (_, i) => OrderCard(o: orders[i]),
      ),
    );
  }
}

class OrderCard extends StatelessWidget {
  final Map<String, dynamic> o;
  const OrderCard({super.key, required this.o});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final st = o['status'] as String;
    final pos = o['driverId'] != null ? s.online[o['driverId']] : null;
    final eta = pos != null && pos['order'] == o['id'] ? pos['etaMin'] : null;
    final created = DateTime.tryParse('${o['createdAt']}')?.toLocal();
    final waitMin = created == null ? null : DateTime.now().difference(created).inMinutes;
    return Material(
      color: AppColors.nightCard,
      borderRadius: BorderRadius.circular(16),
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: () => showOrderSheet(context, o),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.nightLine)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text('№${o['number']}', style: const TextStyle(fontWeight: FontWeight.w800, color: Color(0xFF60A5FA), fontSize: 16)),
              const SizedBox(width: 8),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
                decoration: BoxDecoration(color: statusColor(st).withAlpha(50), borderRadius: BorderRadius.circular(8)),
                child: Text(orderStatusLabel(st), style: TextStyle(color: statusColor(st), fontWeight: FontWeight.w700, fontSize: 12)),
              ),
              const Spacer(),
              Text(sum(((o['finalPrice'] ?? o['estimatedPrice'] ?? 0) as num).toInt()), style: const TextStyle(fontWeight: FontWeight.w800)),
            ]),
            const SizedBox(height: 8),
            Text('${o['fromAddress']}', maxLines: 1, overflow: TextOverflow.ellipsis),
            Text('→ ${o['toAddress'] ?? t('по счётчику')}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 8),
            Row(children: [
              const Icon(Icons.person_outline, size: 16, color: AppColors.muted),
              const SizedBox(width: 4),
              Text('${o['clientPhone']}', style: const TextStyle(fontSize: 13)),
              const SizedBox(width: 12),
              if (o['driverId'] != null) ...[
                const Icon(Icons.local_taxi, size: 16, color: AppColors.muted),
                const SizedBox(width: 4),
                Flexible(child: Text(o['driverName'] != null ? '${o['driverCallsign'] ?? ''} ${o['driverName']}'.trim() : s.driverName(o['driverId']), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13))),
              ],
              const Spacer(),
              Text(
                eta != null
                    ? t('{p0} мин', {'p0': eta})
                    : ['SEARCHING', 'NO_DRIVERS'].contains(st) && waitMin != null
                        ? t('ждёт {p0} мин', {'p0': waitMin})
                        : ['COMPLETED', 'CANCELLED'].contains(st) && created != null
                            ? '${created.day.toString().padLeft(2, '0')}.${created.month.toString().padLeft(2, '0')} ${created.hour.toString().padLeft(2, '0')}:${created.minute.toString().padLeft(2, '0')}'
                            : '',
                style: TextStyle(color: ['SEARCHING', 'NO_DRIVERS'].contains(st) ? AppColors.accent : AppColors.muted, fontSize: 13),
              ),
            ]),
          ]),
        ),
      ),
    );
  }
}

/// История заказов: завершённые и отменённые, поиск по номеру, телефону или имени клиента, подгрузка по 30.
class _History extends StatefulWidget {
  const _History();
  @override
  State<_History> createState() => _HistoryState();
}

class _HistoryState extends State<_History> with AutomaticKeepAliveClientMixin {
  final _q = TextEditingController();
  List<Map<String, dynamic>> _list = [];
  bool _loading = true, _more = false;
  Timer? _debounce;

  @override
  bool get wantKeepAlive => true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _q.dispose();
    super.dispose();
  }

  Future<void> _load({bool append = false}) async {
    setState(() => _loading = true);
    try {
      final items = await context.read<OpState>().history(search: _q.text, offset: append ? _list.length : 0);
      if (!mounted) return;
      setState(() {
        _list = append ? [..._list, ...items] : items;
        _more = items.length >= 30;
      });
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
        child: TextField(
          controller: _q,
          onChanged: (_) {
            _debounce?.cancel();
            _debounce = Timer(const Duration(milliseconds: 400), _load);
          },
          decoration: InputDecoration(prefixIcon: const Icon(Icons.search), hintText: t('№ заказа, телефон или имя клиента')),
        ),
      ),
      if (_loading && _list.isEmpty) const Padding(padding: EdgeInsets.only(top: 8), child: LinearProgressIndicator(minHeight: 2)),
      Expanded(
        child: RefreshIndicator(
          onRefresh: _load,
          child: ListView.separated(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 90),
            itemCount: _list.isEmpty ? 1 : _list.length + (_more ? 1 : 0),
            separatorBuilder: (_, __) => const SizedBox(height: 8),
            itemBuilder: (_, i) {
              if (_list.isEmpty) {
                return Padding(
                  padding: const EdgeInsets.only(top: 100),
                  child: Center(child: Text(_loading ? '' : t('Заказов нет'), style: const TextStyle(color: AppColors.muted))),
                );
              }
              if (i == _list.length) return TextButton(onPressed: _loading ? null : () => _load(append: true), child: Text(t('Показать ещё')));
              return OrderCard(o: _list[i]);
            },
          ),
        ),
      ),
    ]);
  }
}
