// Карточка заказа: адреса, клиент и водитель со звонком, назначение ближайшего свободного водителя, отмена с причиной.
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../op_state.dart';
import 'clients_screen.dart';

const _payLabel = {'CASH': 'наличные', 'CARD': 'карта', 'CLICK': 'Click', 'PAYME': 'Payme'};
const _cancelledBy = {'CLIENT': 'клиент', 'DRIVER': 'водитель', 'DISPATCHER': 'оператор', 'SYSTEM': 'система (нет машин)'};

Future<void> showOrderSheet(BuildContext context, Map<String, dynamic> o) => showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      backgroundColor: AppColors.nightCard,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(24))),
      builder: (_) => ChangeNotifierProvider.value(value: context.read<OpState>(), child: OrderSheet(orderId: o['id'] as String, fallback: o)),
    );

class OrderSheet extends StatefulWidget {
  final String orderId;
  final Map<String, dynamic> fallback;
  const OrderSheet({super.key, required this.orderId, required this.fallback});
  @override
  State<OrderSheet> createState() => _OrderSheetState();
}

class _OrderSheetState extends State<OrderSheet> {
  /// Полная карточка заказа с сервера: клиент (id для карточки), кто отменил и почему, комментарий, подъезд.
  Map<String, dynamic>? _full;
  String? _loadedFor;

  String get orderId => widget.orderId;

  Future<void> _loadFull(OpState s, String status) async {
    final key = '$orderId/$status';
    if (_loadedFor == key) return;
    _loadedFor = key;
    try {
      final r = await s.api.get('/admin/orders/$orderId');
      if (r is Map && mounted) setState(() => _full = Map<String, dynamic>.from(r));
    } catch (_) {/* без подробностей — показываем то, что есть в списке */}
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final o = s.orders.where((x) => x['id'] == orderId).firstOrNull ?? _full ?? widget.fallback;
    final st = o['status'] as String;
    _loadFull(s, st);
    final full = _full;
    final clientId = (full?['client'] as Map?)?['id'] as String?;
    final canAssign = ['SEARCHING', 'NO_DRIVERS', 'SCHEDULED'].contains(st);
    final canCancel = !['COMPLETED', 'CANCELLED'].contains(st);
    final driver = s.driver(o['driverId'] as String?);
    final near = canAssign
        ? s.nearestFree((o['fromLat'] as num).toDouble(), (o['fromLng'] as num).toDouble())
        : <({Map<String, dynamic> driver, Map<String, dynamic> pos, int meters})>[];
    return DraggableScrollableSheet(
      expand: false,
      initialChildSize: canAssign ? .85 : .6,
      maxChildSize: .95,
      builder: (_, scroll) => ListView(controller: scroll, padding: const EdgeInsets.fromLTRB(18, 10, 18, 24), children: [
        Center(child: Container(width: 40, height: 4, decoration: BoxDecoration(color: AppColors.nightLine, borderRadius: BorderRadius.circular(2)))),
        const SizedBox(height: 12),
        Row(children: [
          Text(t('Заказ №{p0}', {'p0': o['number']}), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          const Spacer(),
          Text(orderStatusLabel(st), style: const TextStyle(color: AppColors.accent, fontWeight: FontWeight.w700)),
        ]),
        const SizedBox(height: 12),
        RouteLine(from: '${o['fromAddress']}', to: o['toAddress'] as String?),
        const SizedBox(height: 12),
        _Row(icon: Icons.payments_outlined, text: '${sum(((o['finalPrice'] ?? o['estimatedPrice'] ?? 0) as num).toInt())} · ${o['tariff'] is Map ? o['tariff']['name'] : o['tariff'] ?? ''} · ${t(_payLabel[o['paymentMethod']] ?? '${o['paymentMethod'] ?? ''}')}'),
        _Row(
          icon: Icons.person_outline,
          text: '${o['clientName'] ?? full?['client']?['name'] ?? t('Клиент')} · ${o['clientPhone'] ?? full?['client']?['phone'] ?? ''}',
          onTap: clientId == null ? null : () => openClientCard(context, clientId),
          action: _CallButton(phone: (o['clientPhone'] ?? full?['client']?['phone']) as String?),
        ),
        if (full?['entrance'] != null) _Row(icon: Icons.door_front_door_outlined, text: t('Подъезд: {p0}', {'p0': full!['entrance']})),
        if (full?['comment'] != null) _Row(icon: Icons.chat_bubble_outline, text: '${full!['comment']}'),
        if (st == 'CANCELLED')
          _Row(
            icon: Icons.cancel_outlined,
            text: t('Отменил: {p0}{p1}', {
              'p0': t(_cancelledBy[full?['cancelledBy']] ?? '—'),
              'p1': full?['cancelReason'] != null ? ' — ${full!['cancelReason']}' : '',
            }),
          ),
        if (driver != null)
          _Row(
            icon: Icons.local_taxi,
            text: '${s.driverName(driver['id'])} · ${driver['car'] != null ? '${driver['car']['brand']} ${driver['car']['model']} · ${driver['car']['plate']}' : ''}',
            action: _CallButton(phone: driver['phone'] as String?),
          ),
        if (canAssign) ...[
          const SizedBox(height: 16),
          Text(t('Назначить водителя'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
          const SizedBox(height: 4),
          Text(t('Свободные водители на линии — ближайшие к точке подачи'), style: const TextStyle(color: AppColors.muted, fontSize: 12.5)),
          const SizedBox(height: 8),
          if (near.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 14),
              child: Text(t('Свободных водителей на линии нет. Скажите в рацию «Общий эфир» — кто-нибудь освободится.'),
                  style: const TextStyle(color: AppColors.muted)),
            ),
          for (final n in near.take(8))
            Card(
              color: AppColors.night,
              margin: const EdgeInsets.only(bottom: 8),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: const BorderSide(color: AppColors.nightLine)),
              child: ListTile(
                leading: const CircleAvatar(backgroundColor: Color(0x3322C55E), child: Icon(Icons.local_taxi, color: AppColors.success)),
                title: Text(s.driverName(n.driver['id'] as String), maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text('${km(n.meters)}${n.pos['battery'] != null ? ' · 🔋${n.pos['battery']}%' : ''}', style: const TextStyle(color: AppColors.muted)),
                trailing: FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: AppColors.success, minimumSize: const Size(0, 40)),
                  onPressed: () => _assign(context, s, o, n.driver['id'] as String),
                  child: Text(t('Назначить')),
                ),
              ),
            ),
        ],
        if (['SEARCHING', 'NO_DRIVERS'].contains(st)) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: () => _simple(context, () => s.research(orderId), t('Поиск перезапущен')),
            icon: const Icon(Icons.refresh),
            label: Text(t('Искать заново')),
          ),
        ],
        if (['ASSIGNED', 'ARRIVED'].contains(st)) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: () => _unassign(context, s, o),
            icon: const Icon(Icons.person_remove_outlined),
            label: Text(t('Снять водителя')),
          ),
        ],
        if (canCancel) ...[
          const SizedBox(height: 14),
          OutlinedButton.icon(
            style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger, side: const BorderSide(color: AppColors.danger)),
            onPressed: () => _cancel(context, s, o),
            icon: const Icon(Icons.close),
            label: Text(t('Отменить заказ')),
          ),
        ],
      ]),
    );
  }

  Future<void> _simple(BuildContext context, Future<void> Function() fn, String done) async {
    final messenger = ScaffoldMessenger.of(context);
    try {
      await fn();
      messenger.showSnackBar(SnackBar(content: Text(done)));
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  Future<void> _unassign(BuildContext context, OpState s, Map<String, dynamic> o) async {
    final reason = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (dctx) => AlertDialog(
        title: Text(t('Снять водителя с заказа №{p0}?', {'p0': o['number']})),
        content: TextField(controller: reason, autofocus: true, decoration: InputDecoration(labelText: t('Причина (видна в журнале)'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dctx, false), child: Text(t('Назад'))),
          FilledButton(onPressed: () => Navigator.pop(dctx, true), child: Text(t('Снять'))),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    await _simple(context, () => s.unassign(orderId, reason.text.trim()), t('Водитель снят, заказ снова в поиске'));
  }

  Future<void> _assign(BuildContext context, OpState s, Map<String, dynamic> o, String driverId) async {
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await s.assign(o['id'] as String, driverId);
      nav.pop();
      messenger.showSnackBar(SnackBar(content: Text(t('Заказ №{p0} назначен: {p1}', {'p0': o['number'], 'p1': s.driverName(driverId)}))));
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }

  Future<void> _cancel(BuildContext context, OpState s, Map<String, dynamic> o) async {
    final reason = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (dctx) => AlertDialog(
        title: Text(t('Отменить заказ №{p0}?', {'p0': o['number']})),
        content: TextField(controller: reason, autofocus: true, decoration: InputDecoration(labelText: t('Причина (видна в журнале)'))),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dctx, false), child: Text(t('Назад'))),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: AppColors.danger),
            onPressed: () => Navigator.pop(dctx, true),
            child: Text(t('Отменить заказ')),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    final nav = Navigator.of(context);
    try {
      await s.cancel(o['id'] as String, reason.text.trim());
      nav.pop();
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }
}

class _Row extends StatelessWidget {
  final IconData icon;
  final String text;
  final Widget? action;
  final VoidCallback? onTap;
  const _Row({required this.icon, required this.text, this.action, this.onTap});
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Row(children: [
            Icon(icon, color: AppColors.muted, size: 20),
            const SizedBox(width: 10),
            Expanded(child: Text(text, style: onTap != null ? const TextStyle(decoration: TextDecoration.underline, decorationColor: AppColors.muted) : null)),
            if (action != null) action!,
          ]),
        ),
      );
}

class _CallButton extends StatelessWidget {
  final String? phone;
  const _CallButton({required this.phone});
  @override
  Widget build(BuildContext context) => phone == null
      ? const SizedBox.shrink()
      : IconButton.filled(
          style: IconButton.styleFrom(backgroundColor: AppColors.success),
          onPressed: () => launchUrl(Uri.parse('tel:$phone')),
          icon: const Icon(Icons.call, color: Colors.white, size: 20),
        );
}
