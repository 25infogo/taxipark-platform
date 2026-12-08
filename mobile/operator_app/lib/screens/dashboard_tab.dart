// «Главная»: показатели дня, водители по статусам, ключевые метрики — как в веб-панели оператора.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';

class DashboardTab extends StatelessWidget {
  const DashboardTab({super.key});

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final d = s.dash;
    if (d == null) return const Center(child: CircularProgressIndicator());
    final today = Map<String, dynamic>.from(d['today'] ?? {});
    final active = Map<String, dynamic>.from(d['active'] ?? {});
    final approved = (d['drivers']?['approved'] ?? s.drivers.length) as num;
    final kinds = s.online.keys.map(s.kindOf).toList();
    int count(DriverKind k) => kinds.where((x) => x == k).length;
    num n(String k) => (today[k] ?? 0) as num;
    String dec(num? v, String unit) => v == null || v == 0 ? '—' : '${v.toString().replaceAll('.', ',')} $unit';
    return RefreshIndicator(
      onRefresh: s.refreshAll,
      child: ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
        Row(children: [
          const BrandLogo(dark: true, scale: .75),
          const Spacer(),
          ValueListenableBuilder<bool>(
            valueListenable: s.rt.connected,
            builder: (_, on, __) => Row(children: [
              Container(width: 9, height: 9, decoration: BoxDecoration(shape: BoxShape.circle, color: on ? AppColors.success : AppColors.danger)),
              const SizedBox(width: 6),
              Text(on ? t('онлайн') : t('нет связи'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
            ]),
          ),
        ]),
        const SizedBox(height: 14),
        Text(t('Сегодня'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        GridView.count(
          crossAxisCount: 2,
          shrinkWrap: true,
          physics: const NeverScrollableScrollPhysics(),
          mainAxisSpacing: 10,
          crossAxisSpacing: 10,
          childAspectRatio: 1.42,
          children: [
            _Kpi(icon: Icons.local_taxi, color: AppColors.success, label: t('Активных заказов'),
                value: '${((active['searching'] ?? 0) as num) + ((active['inWork'] ?? 0) as num)}', grow: d['growth']?['orders'] as num?),
            _Kpi(icon: Icons.person_pin_circle_outlined, color: AppColors.success, label: t('Водителей онлайн'), value: '${s.online.length} / $approved'),
            _Kpi(icon: Icons.groups_outlined, color: const Color(0xFF38BDF8), label: t('Клиентов'), value: '${n('clients')}', grow: d['growth']?['clients'] as num?),
            _Kpi(icon: Icons.receipt_long_outlined, color: AppColors.accent, label: t('Заказов всего'), value: '${n('total')}'),
            _Kpi(icon: Icons.paid_outlined, color: AppColors.accent, label: t('Комиссия'), value: sum(n('commission').toInt())),
            _Kpi(icon: Icons.account_balance_wallet_outlined, color: const Color(0xFFA78BFA), label: t('Доход'), value: sum(n('revenue').toInt())),
          ],
        ),
        const SizedBox(height: 18),
        Text(t('Водители на линии'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        Row(children: [
          _Chip(color: AppColors.success, label: t('Свободны'), value: count(DriverKind.free)),
          const SizedBox(width: 8),
          _Chip(color: AppColors.accent, label: t('На заказе'), value: count(DriverKind.busy) + count(DriverKind.road)),
          const SizedBox(width: 8),
          _Chip(color: AppColors.danger, label: t('Перерыв'), value: count(DriverKind.pause)),
        ]),
        const SizedBox(height: 18),
        Text(t('Заказы за день'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        _Card(children: [
          _Line(t('Завершено'), '${n('completed')}', AppColors.success),
          _Line(t('В процессе'), '${n('inProgress')}', AppColors.accent),
          _Line(t('Отменено и без машины'), '${n('cancelled') + n('noDrivers')}', const Color(0xFF3B82F6)),
        ]),
        const SizedBox(height: 18),
        Text(t('Ключевые показатели'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
        const SizedBox(height: 10),
        _Card(children: [
          _Line(t('Средний чек'), n('avgCheck') == 0 ? '—' : sum(n('avgCheck').toInt()), null),
          _Line(t('Среднее время подачи'), dec(today['avgPickupMin'] as num?, t('мин')), null),
          _Line(t('Средняя поездка'), dec(today['avgTripKm'] as num?, t('км')), null),
          _Line(t('Рейтинг сервиса'), d['rating30d'] == null ? '—' : '${d['rating30d'].toString().replaceAll('.', ',')} / 5', null),
        ]),
      ]),
    );
  }
}

class _Kpi extends StatelessWidget {
  final IconData icon;
  final Color color;
  final String label, value;
  final num? grow;
  const _Kpi({required this.icon, required this.color, required this.label, required this.value, this.grow});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.nightLine)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
          Row(children: [
            Container(
              padding: const EdgeInsets.all(6),
              decoration: BoxDecoration(color: color.withAlpha(40), borderRadius: BorderRadius.circular(10)),
              child: Icon(icon, color: color, size: 18),
            ),
            const Spacer(),
            if (grow != null)
              Text('${grow! >= 0 ? '↑ +' : '↓ −'}${grow!.abs()}%',
                  style: TextStyle(color: grow! >= 0 ? AppColors.success : AppColors.danger, fontSize: 12, fontWeight: FontWeight.w700)),
          ]),
          FittedBox(
            fit: BoxFit.scaleDown,
            alignment: Alignment.centerLeft,
            child: Text(value, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800)),
          ),
          Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
        ]),
      );
}

class _Chip extends StatelessWidget {
  final Color color;
  final String label;
  final int value;
  const _Chip({required this.color, required this.label, required this.value});
  @override
  Widget build(BuildContext context) => Expanded(
        child: Container(
          padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 10),
          decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(14), border: Border.all(color: color.withAlpha(120))),
          child: Column(children: [
            Text('$value', style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: color)),
            Text(label, style: const TextStyle(color: AppColors.muted, fontSize: 12)),
          ]),
        ),
      );
}

class _Card extends StatelessWidget {
  final List<Widget> children;
  const _Card({required this.children});
  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.nightLine)),
        child: Column(children: children),
      );
}

class _Line extends StatelessWidget {
  final String label, value;
  final Color? dot;
  const _Line(this.label, this.value, this.dot);
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 9),
        child: Row(children: [
          if (dot != null) ...[Container(width: 10, height: 10, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)), const SizedBox(width: 10)],
          Expanded(child: Text(label)),
          Text(value, style: const TextStyle(fontWeight: FontWeight.w800)),
        ]),
      );
}
