import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';
import 'package:url_launcher/url_launcher.dart';

import '../client_state.dart';

Future<void> _confirmCancel(BuildContext context, Order o) async {
  final s = context.read<ClientState>();
  final paid = o.status == OrderStatus.ARRIVED && !o.isCash;
  final reason = await showModalBottomSheet<String>(
    context: context,
    builder: (ctx) => SafeArea(
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Padding(
          padding: const EdgeInsets.all(16),
          child: Text(paid ? t('Водитель уже на месте — отмена может быть платной') : t('Отменить заказ?'),
              style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600), textAlign: TextAlign.center),
        ),
        for (final r in [t('Долго ждать'), t('Изменились планы'), t('Заказал другую машину'), t('Водитель попросил отменить')])
          ListTile(title: Text(r), onTap: () => Navigator.pop(ctx, r)),
        TextButton(onPressed: () => Navigator.pop(ctx), child: Text(t('Не отменять'))),
      ]),
    ),
  );
  if (reason != null) {
    try {
      await s.cancel(reason);
    } catch (e) {
      if (context.mounted) showError(context, e);
    }
  }
}

class SearchingPanel extends StatelessWidget {
  final Order order;
  const SearchingPanel({super.key, required this.order});
  @override
  Widget build(BuildContext context) => BottomPanel(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Ищем машину'), style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text('${order.tariffName} · ${sum(order.estimatedPrice - order.discount)}', style: const TextStyle(color: AppColors.muted)),
          const SizedBox(height: 14),
          const LinearProgressIndicator(minHeight: 4, color: AppColors.accent, backgroundColor: AppColors.surface),
          const SizedBox(height: 14),
          RouteLine(from: order.fromAddress, to: order.toAddress),
          const SizedBox(height: 16),
          OutlinedButton(onPressed: () => _confirmCancel(context, order), child: Text(t('Отменить поиск'))),
        ]),
      );
}

class TripPanel extends StatefulWidget {
  final Order order;
  const TripPanel({super.key, required this.order});
  @override
  State<TripPanel> createState() => _TripPanelState();
}

class _TripPanelState extends State<TripPanel> {
  Timer? _tick;
  @override
  void initState() {
    super.initState();
    // таймер ожидания обновляется раз в секунду
    _tick = Timer.periodic(const Duration(seconds: 1), (_) {
      if (widget.order.status == OrderStatus.ARRIVED && mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  String _subtitle(ClientState s) {
    final o = widget.order;
    switch (o.status) {
      case OrderStatus.ASSIGNED:
        return s.driverEtaMin != null ? t('Будет через {p0} мин', {'p0': s.driverEtaMin}) : t('Водитель в пути');
      case OrderStatus.ARRIVED:
        final waited = DateTime.now().difference(o.arrivedAt ?? DateTime.now());
        final free = Duration(minutes: o.freeWaitMin) - waited;
        if (free.isNegative) return t('Платное ожидание: {p0}', {'p0': sum(((-free.inSeconds) / 60).ceil() * o.waitPerMin)});
        return t('Бесплатное ожидание ещё {p0}:{p1}', {'p0': free.inMinutes, 'p1': (free.inSeconds % 60).toString().padLeft(2, '0')});
      case OrderStatus.IN_PROGRESS:
        return o.toAddress != null ? t('Едем: {p0}', {'p0': o.toAddress}) : t('Поездка по счётчику');
      default:
        return '';
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<ClientState>();
    final o = widget.order;
    final d = o.driver;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(o.status.title, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
        const SizedBox(height: 2),
        Text(_subtitle(s), style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 14),
        if (d != null)
          Row(children: [
            CircleAvatar(radius: 26, backgroundColor: AppColors.surface,
                child: Text((d.name ?? t('В')).characters.first, style: const TextStyle(fontSize: 22))),
            const SizedBox(width: 12),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(d.car?.title ?? '', style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w500)),
                Text('${d.name ?? ''} · ★ ${d.rating.toStringAsFixed(1)}', style: const TextStyle(color: AppColors.muted)),
              ]),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(border: Border.all(color: AppColors.ink, width: 1.5), borderRadius: BorderRadius.circular(6)),
              child: Text(d.car?.plate ?? '', style: const TextStyle(fontWeight: FontWeight.w700, letterSpacing: 1)),
            ),
          ]),
        const SizedBox(height: 16),
        Row(children: [
          _Action(icon: Icons.call, label: t('Позвонить'),
              onTap: d?.phone == null ? null : () => launchUrl(Uri.parse('tel:${d!.phone}'))),
          _Action(icon: Icons.chat_bubble_outline, label: t('Написать'), onTap: () => Navigator.of(context).push(MaterialPageRoute(
            builder: (_) => ChatScreen(orderId: o.id, myUserId: s.me!['id'], title: d?.name ?? t('Водитель'),
                quickReplies: [t('Выхожу'), t('Буду через 5 минут'), t('Я у входа'), t('Подъедьте ближе')]),
          ))),
          _Action(icon: Icons.share_outlined, label: t('Поделиться'), onTap: () => launchUrl(Uri.parse(
              'sms:?body=${Uri.encodeComponent('Еду на такси ${d?.car?.title ?? ''} ${d?.car?.plate ?? ''}. Где я сейчас: ${s.shareUrl ?? ''}')}'))),
          _Action(icon: Icons.sos, label: 'SOS', danger: true, onTap: () => _sos(context)),
          if (o.status != OrderStatus.IN_PROGRESS)
            _Action(icon: Icons.close, label: t('Отменить'), onTap: () => _confirmCancel(context, o)),
        ]),
        const SizedBox(height: 12),
        Row(children: [
          Expanded(child: RouteLine(from: o.fromAddress, to: o.toAddress)),
          const SizedBox(width: 8),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            Text(sum((context.watch<ClientState>().priceNow ?? o.priceNow ?? o.estimatedPrice) - o.discount),
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 16)),
            Text(o.isCash ? t('наличными') : (o.paymentMethod == 'CARD' ? t('картой') : (o.paymentMethod == 'CLICK' ? 'Click' : 'Payme')),
                style: const TextStyle(color: AppColors.muted, fontSize: 12)),
          ]),
        ]),
      ]),
    );
  }
}

Future<void> _sos(BuildContext context) async {
  final s = context.read<ClientState>();
  await showModalBottomSheet(
    context: context,
    builder: (ctx) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Экстренная помощь'), style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Text(t('Диспетчер получит тревогу с местоположением машины и свяжется с вами.'), style: TextStyle(color: AppColors.muted)),
          const SizedBox(height: 14),
          AsyncButton(label: t('Сообщить диспетчеру'), color: AppColors.danger, onPressed: () async {
            await s.sos();
            if (ctx.mounted) {
              Navigator.pop(ctx);
              ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(t('Тревога отправлена диспетчеру'))));
            }
          }),
          const SizedBox(height: 8),
          OutlinedButton.icon(icon: const Icon(Icons.local_police), label: Text(t('Позвонить в полицию — 102')),
              onPressed: () { s.sos().catchError((_) {}); launchUrl(Uri.parse('tel:102')); }),
          const SizedBox(height: 8),
          OutlinedButton.icon(icon: const Icon(Icons.medical_services), label: Text(t('Скорая помощь — 103')),
              onPressed: () => launchUrl(Uri.parse('tel:103'))),
        ]),
      ),
    ),
  );
}

class _Action extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback? onTap;
  final bool danger;
  const _Action({required this.icon, required this.label, this.onTap, this.danger = false});
  @override
  Widget build(BuildContext context) => Expanded(
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Column(children: [
              CircleAvatar(backgroundColor: danger ? AppColors.danger : AppColors.surface, child: Icon(icon, color: danger ? Colors.white : AppColors.ink)),
              const SizedBox(height: 4),
              Text(label, style: const TextStyle(fontSize: 12)),
            ]),
          ),
        ),
      );
}

/// Итоги поездки: детализация суммы, оплата картой, оценка и чаевые.
class CompletedPanel extends StatefulWidget {
  final Order order;
  const CompletedPanel({super.key, required this.order});
  @override
  State<CompletedPanel> createState() => _CompletedPanelState();
}

class _CompletedPanelState extends State<CompletedPanel> {
  int _rating = 0;
  int _tips = 0;
  final _review = TextEditingController();

  Future<void> _pay(String provider) async {
    final url = await context.read<ClientState>().paymentUrl(provider);
    await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<ClientState>();
    final o = widget.order;
    final rated = o.clientRating != null;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(t('Вы приехали'), style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
        const SizedBox(height: 12),
        _line(t('Поездка'), sum(o.finalPrice ?? o.estimatedPrice)),
        if (o.waitPaidMin > 0) _line(t('в т. ч. ожидание {p0} мин', {'p0': o.waitPaidMin}), ''),
        if (o.discount > 0) _line(t('Промокод'), '−${sum(o.discount)}'),
        if (o.bonusUsed > 0) _line(t('Бонусы'), '−${sum(o.bonusUsed)}'),
        if (o.tips > 0) _line(t('Чаевые'), '+${sum(o.tips)}'),
        const Divider(),
        _line(o.isCash ? t('Оплатите водителю наличными') : t('К оплате'), sum(o.toPay ?? 0), bold: true),
        if (o.paymentStatus == 'PAID') Text(t('Оплачено'), style: TextStyle(color: AppColors.success)),
        if (o.needsPayment) ...[
          const SizedBox(height: 10),
          Row(children: [
            Expanded(child: AsyncButton(label: 'Click', onPressed: () => _pay('CLICK'))),
            const SizedBox(width: 8),
            Expanded(child: AsyncButton(label: 'Payme', onPressed: () => _pay('PAYME'))),
          ]),
          TextButton(onPressed: () => s.refreshActive(), child: Text(t('Я оплатил — обновить статус'))),
        ],
        const SizedBox(height: 12),
        if (!rated) ...[
          Text(t('Как прошла поездка?'), textAlign: TextAlign.center, style: TextStyle(fontWeight: FontWeight.w500)),
          Row(mainAxisAlignment: MainAxisAlignment.center, children: [
            for (var i = 1; i <= 5; i++)
              IconButton(
                iconSize: 38,
                icon: Icon(i <= _rating ? Icons.star_rounded : Icons.star_outline_rounded, color: AppColors.accentDark),
                onPressed: () => setState(() => _rating = i),
              ),
          ]),
          if (_rating > 0) ...[
            if (o.needsPayment)
              Wrap(spacing: 8, alignment: WrapAlignment.center, children: [
                for (final tip in [0, 2000, 5000, 10000])
                  ChoiceChip(label: Text(tip == 0 ? t('Без чаевых') : '+${sum(tip)}'), selected: _tips == tip,
                      onSelected: (_) => setState(() => _tips = tip)),
              ]),
            const SizedBox(height: 8),
            TextField(controller: _review, decoration: InputDecoration(
                hintText: _rating < 4 ? t('Что пошло не так?') : t('Комментарий (необязательно)'))),
            const SizedBox(height: 10),
            AsyncButton(label: t('Оценить'), onPressed: () => s.rate(_rating, _review.text.trim(), _tips)),
          ],
        ] else
          Text(t('Спасибо за оценку!'), textAlign: TextAlign.center),
        if (o.driver != null)
          Row(children: [
            Expanded(
              child: TextButton.icon(
                icon: Icon(s.favorites.contains(o.driver!.id) ? Icons.favorite : Icons.favorite_border, color: AppColors.danger),
                label: Text(s.favorites.contains(o.driver!.id) ? t('В избранном') : t('Водитель в избранное')),
                onPressed: () => s.toggleFavorite(o.driver!.id).catchError((e) => showError(context, e)),
              ),
            ),
            Expanded(
              child: TextButton.icon(
                icon: const Icon(Icons.report_outlined),
                label: Text(t('Сообщить о проблеме')),
                onPressed: () => Navigator.of(context).push(MaterialPageRoute(
                    builder: (_) => CreateTicketScreen(orderId: o.id, orderTitle: t('Заказ №{p0} · {p1}', {'p0': o.number, 'p1': o.fromAddress})))),
              ),
            ),
          ]),
        const SizedBox(height: 8),
        OutlinedButton(onPressed: s.dismissOrder, child: Text(t('Готово'))),
      ]),
    );
  }

  Widget _line(String a, String b, {bool bold = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(children: [
          Expanded(child: Text(a, style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w400))),
          Text(b, style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w500, fontSize: bold ? 18 : 15)),
        ]),
      );
}

/// Заказ отменён или машина не найдена.
class ClosedPanel extends StatelessWidget {
  final Order order;
  const ClosedPanel({super.key, required this.order});
  @override
  Widget build(BuildContext context) {
    final s = context.read<ClientState>();
    final noDrivers = order.status == OrderStatus.NO_DRIVERS;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(order.status.title, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
        const SizedBox(height: 4),
        Text(noDrivers ? t('Все машины рядом заняты. Попробуйте ещё раз или выберите другой тариф.')
            : (order.toPay != null && order.toPay! > 0 ? t('Платная отмена: {p0}', {'p0': sum(order.toPay!)}) : t('Заказ №{p0}', {'p0': order.number})),
            style: const TextStyle(color: AppColors.muted)),
        const SizedBox(height: 16),
        if (noDrivers) ...[
          AsyncButton(label: t('Искать ещё раз'), onPressed: s.retry),
          const SizedBox(height: 8),
        ],
        if (order.needsPayment) ...[
          AsyncButton(label: t('Оплатить отмену'), onPressed: () async {
            final url = await s.paymentUrl('PAYME');
            await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
          }),
          const SizedBox(height: 8),
        ],
        OutlinedButton(onPressed: s.dismissOrder, child: Text(t('Закрыть'))),
      ]),
    );
  }
}
