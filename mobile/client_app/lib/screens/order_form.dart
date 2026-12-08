import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../client_state.dart';
import 'address_search.dart';
import 'cards_screen.dart';

/// Шторка оформления заказа: адреса, тарифы, оплата, опции.
class OrderForm extends StatelessWidget {
  const OrderForm({super.key});

  Future<void> _pick(BuildContext context, {required bool isPickup, bool isStop = false}) async {
    final s = context.read<ClientState>();
    final p = await Navigator.of(context).push<GeoPoint>(MaterialPageRoute(
      builder: (_) => AddressSearchScreen(title: isPickup ? t('Откуда') : (isStop ? t('Остановка') : t('Куда')),
          near: s.pickup),
    ));
    if (p == null) return;
    if (isPickup) {
      s.setPickup(p);
    } else if (isStop) {
      s.addStop(p);
    } else {
      s.setDestination(p);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<ClientState>();
    final quote = s.selectedQuote;
    return BottomPanel(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(18)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _AddressTile(
          caption: t('Точка отправления'),
          dot: AppColors.route,
          text: s.pickupLoading ? t('Определяем адрес…') : (s.pickup?.address ?? t('Откуда')),
          onTap: () => _pick(context, isPickup: true),
          trailing: s.entrance?.isNotEmpty == true ? Text(t('подъезд {p0}', {'p0': s.entrance}), style: const TextStyle(color: AppColors.muted)) : null,
        ),
        for (var i = 0; i < s.stops.length; i++)
          _AddressTile(dot: AppColors.muted, text: s.stops[i].address, onTap: () {},
              trailing: IconButton(icon: const Icon(Icons.close, size: 18), onPressed: () => s.removeStop(i))),
        const Divider(height: 1, indent: 26, color: Color(0xFFE2E4E8)),
        _AddressTile(
          caption: t('Пункт назначения'),
          dot: AppColors.danger,
          text: s.destination?.address ?? t('Куда едем?'),
          muted: s.destination == null,
          onTap: () => _pick(context, isPickup: false),
          trailing: s.destination != null && s.stops.length < 3
              ? IconButton(icon: const Icon(Icons.add), tooltip: t('Добавить остановку'),
                  onPressed: () => _pick(context, isPickup: false, isStop: true))
              : null,
        ),
          ]),
        ),
        const SizedBox(height: 12),
        Text(t('Выберите тариф'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        if (s.estimate != null) ...[
          if (s.estimate!.surge > 1)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Row(children: [
                const Icon(Icons.bolt, color: AppColors.danger, size: 18),
                const SizedBox(width: 4),
                Text(t('Высокий спрос · ×{p0}', {'p0': s.estimate!.surge.toStringAsFixed(1)}),
                    style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w500)),
              ]),
            ),
          SizedBox(
            height: 112,
            child: ListView(scrollDirection: Axis.horizontal, children: [
              for (final q in s.estimate!.tariffs)
                _TariffCard(quote: q, selected: q.tariffId == s.selectedTariffId, onTap: () => s.selectTariff(q.tariffId)),
            ]),
          ),
        ] else
          const SizedBox(height: 112, child: Center(child: CircularProgressIndicator())),
        const SizedBox(height: 10),
        Row(children: [
          _Chip(icon: _payIcon(s.paymentMethod), label: _payLabel(s.paymentMethod, s), onTap: () => _choosePayment(context)),
          const SizedBox(width: 8),
          _Chip(icon: s.passengerPhone != null ? Icons.person_outline : Icons.tune,
              label: s.scheduledAt != null ? dateTime(s.scheduledAt!) : (s.passengerName ?? t('Пожелания')),
              onTap: () => _options(context),
              highlighted: s.scheduledAt != null || (s.comment?.isNotEmpty ?? false) || s.passengerPhone != null),
          const SizedBox(width: 8),
          _Chip(icon: Icons.local_offer_outlined, label: s.promoCode ?? t('Промокод'), onTap: () => _promo(context),
              highlighted: s.promoCode != null),
        ]),
        if (s.estimateError != null)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(s.estimateError!, style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w600)),
          )
        else if (quote?.breakdown?.isZone == true)
          Padding(padding: const EdgeInsets.only(top: 10), child: _ZoneBreakdown(b: quote!.breakdown!)),
        const SizedBox(height: 12),
        if (quote != null && s.estimate != null && s.estimate!.distanceM > 0)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Text(
              '≈ ${quote.byMeter ? t('от ') : ''}${sum(quote.priceWithDiscount)} • ${km(s.estimate!.distanceM)} • '
              '${t('{p0} мин', {'p0': (s.estimate!.durationS / 60).ceil()})}',
              textAlign: TextAlign.center,
              style: const TextStyle(color: AppColors.muted, fontWeight: FontWeight.w600),
            ),
          ),
        AsyncButton(
          color: AppColors.accent,
          textColor: AppColors.ink,
          label: quote == null
              ? t('Заказать')
              : '${s.scheduledAt != null ? t('Заказать на {p0}', {'p0': hhmm(s.scheduledAt!)}) : t('Заказать')} · '
                  '${quote.byMeter ? t('от ') : ''}${sum(quote.priceWithDiscount)}',
          onPressed: s.pickup == null || quote == null || s.estimating
              ? null
              : () async {
                  final wasScheduled = s.scheduledAt != null;
                  await s.createOrder();
                  if (wasScheduled && context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(content: Text(t('Предзаказ оформлен. Он появится в «Мои поездки».'))));
                  }
                },
        ),
      ]),
    );
  }

  IconData _payIcon(String m) => m == 'CASH' ? Icons.payments_outlined : Icons.credit_card;
  String _payLabel(String m, [ClientState? s]) => switch (m) {
        'CLICK' => 'Click',
        'PAYME' => 'Payme',
        'CARD' => s != null && s.cards.isNotEmpty ? '•• ${s.cards.first.masked.substring(s.cards.first.masked.length - 4)}' : t('Карта'),
        _ => t('Наличные'),
      };

  void _choosePayment(BuildContext context) {
    final s = context.read<ClientState>();
    showModalBottomSheet(
      context: context,
      builder: (_) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          if (s.cards.isNotEmpty)
            ListTile(
              leading: const Icon(Icons.credit_card),
              title: Text(s.cards.first.masked),
              subtitle: Text(t('Автоматическое списание после поездки')),
              trailing: s.paymentMethod == 'CARD' ? const Icon(Icons.check, color: AppColors.success) : null,
              onTap: () {
                s.setPayment('CARD');
                Navigator.pop(context);
              },
            )
          else
            ListTile(
              leading: const Icon(Icons.add_card),
              title: Text(t('Привязать карту')),
              subtitle: Text(t('Оплата без наличных и без перехода на страницу оплаты')),
              onTap: () async {
                Navigator.pop(context);
                await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const CardsScreen()));
                await s.loadCards();
              },
            ),
          for (final m in ['CASH', 'CLICK', 'PAYME'])
            ListTile(
              leading: Icon(_payIcon(m)),
              title: Text(_payLabel(m)),
              subtitle: m == 'CASH' ? null : Text(t('Оплата по ссылке после поездки')),
              trailing: s.paymentMethod == m ? const Icon(Icons.check, color: AppColors.success) : null,
              onTap: () {
                s.setPayment(m);
                Navigator.pop(context);
              },
            ),
          SwitchListTile(
            title: Text(t('Списать бонусы')),
            subtitle: Text(t('Доступно: {p0}', {'p0': s.me?['bonusBalance'] ?? 0})),
            value: s.useBonus,
            onChanged: (v) {
              s.setOptions(useBonus: v);
              Navigator.pop(context);
            },
          ),
        ]),
      ),
    );
  }

  void _promo(BuildContext context) {
    final s = context.read<ClientState>();
    final ctrl = TextEditingController(text: s.promoCode);
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Промокод'), style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
          const SizedBox(height: 12),
          TextField(controller: ctrl, autofocus: true, textCapitalization: TextCapitalization.characters,
              decoration: InputDecoration(hintText: t('Например, WELCOME'))),
          const SizedBox(height: 12),
          AsyncButton(label: t('Применить'), onPressed: () async {
            await s.applyPromo(ctrl.text.trim());
            if (ctx.mounted) Navigator.pop(ctx);
          }),
          if (s.promoCode != null)
            TextButton(onPressed: () {
              s.applyPromo(null);
              Navigator.pop(ctx);
            }, child: Text(t('Убрать промокод'))),
        ]),
      ),
    );
  }

  void _options(BuildContext context) {
    final s = context.read<ClientState>();
    final comment = TextEditingController(text: s.comment);
    final entrance = TextEditingController(text: s.entrance);
    final pName = TextEditingController(text: s.passengerName);
    final pPhone = TextEditingController(text: s.passengerPhone?.replaceFirst('+998', ''));
    var forOther = s.passengerPhone != null;
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => StatefulBuilder(builder: (ctx, setSheet) => Padding(
        padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.of(ctx).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(t('Пожелания'), style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('Заказ для другого человека')),
            subtitle: Text(t('Водитель позвонит пассажиру, ему придёт SMS с машиной')),
            value: forOther,
            onChanged: (v) => setSheet(() => forOther = v),
          ),
          if (forOther) ...[
            TextField(controller: pName, textCapitalization: TextCapitalization.words, decoration: InputDecoration(hintText: t('Имя пассажира'))),
            const SizedBox(height: 8),
            TextField(controller: pPhone, keyboardType: TextInputType.phone, maxLength: 9,
                decoration: const InputDecoration(prefixText: '+998 ', hintText: '901234567', counterText: '')),
            const SizedBox(height: 8),
          ],
          const SizedBox(height: 12),
          TextField(controller: entrance, keyboardType: TextInputType.number, decoration: InputDecoration(hintText: t('Подъезд'))),
          const SizedBox(height: 8),
          TextField(controller: comment, maxLines: 2,
              decoration: InputDecoration(hintText: t('Комментарий водителю: детское кресло, багаж…'))),
          const SizedBox(height: 8),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.schedule),
            title: Text(s.scheduledAt == null ? t('Заказать на другое время') : t('Подача: {p0}', {'p0': dateTime(s.scheduledAt!)})),
            trailing: s.scheduledAt == null ? null
                : IconButton(icon: const Icon(Icons.close), onPressed: () => s.setOptions(clearSchedule: true)),
            onTap: () async {
              final now = DateTime.now();
              final date = await showDatePicker(context: ctx, firstDate: now, lastDate: now.add(const Duration(days: 7)), initialDate: now);
              if (date == null || !ctx.mounted) return;
              final time = await showTimePicker(context: ctx, initialTime: TimeOfDay.fromDateTime(now.add(const Duration(hours: 1))));
              if (time == null) return;
              final at = DateTime(date.year, date.month, date.day, time.hour, time.minute);
              if (at.difference(now).inMinutes < 30) {
                if (ctx.mounted) showError(ctx, t('Предзаказ — не ранее чем через 30 минут'));
                return;
              }
              s.setOptions(scheduledAt: at);
            },
          ),
          const SizedBox(height: 8),
          ElevatedButton(onPressed: () {
            s.setOptions(comment: comment.text.trim(), entrance: entrance.text.trim());
            final digits = pPhone.text.replaceAll(RegExp(r'\D'), '');
            if (forOther && digits.length != 9) {
              showError(ctx, t('Введите 9 цифр номера пассажира'));
              return;
            }
            s.setPassenger(forOther ? pName.text.trim() : null, forOther ? '+998$digits' : null);
            Navigator.pop(ctx);
          }, child: Text(t('Готово'))),
        ]),
      )),
    );
  }
}

class _AddressTile extends StatelessWidget {
  final Color dot;
  final String text;
  final bool muted;
  final VoidCallback onTap;
  final Widget? trailing;
  final String? caption;
  const _AddressTile({required this.dot, required this.text, required this.onTap, this.muted = false, this.trailing, this.caption});
  @override
  Widget build(BuildContext context) => InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(children: [
            Container(width: 12, height: 12, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)),
            const SizedBox(width: 14),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                if (caption != null) Text(caption!, style: const TextStyle(fontSize: 12, color: AppColors.muted)),
                Text(text, maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 16.5, fontWeight: muted ? FontWeight.w400 : FontWeight.w600,
                        color: muted ? AppColors.muted : AppColors.ink)),
              ]),
            ),
            if (trailing != null) trailing!,
          ]),
        ),
      );
}

class _TariffCard extends StatelessWidget {
  final TariffQuote quote;
  final bool selected;
  final VoidCallback onTap;
  const _TariffCard({required this.quote, required this.selected, required this.onTap});

  IconData get _icon => switch (quote.carClass) {
        'BUSINESS' => Icons.local_taxi,
        'MINIVAN' => Icons.airport_shuttle,
        'DELIVERY' => Icons.inventory_2_outlined,
        _ => Icons.directions_car,
      };

  @override
  Widget build(BuildContext context) => GestureDetector(
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 150),
          width: 112,
          margin: const EdgeInsets.only(right: 8),
          padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(
            color: selected ? const Color(0xFFFFF8D6) : AppColors.surface,
            borderRadius: BorderRadius.circular(16),
            border: Border.all(color: selected ? AppColors.accent : Colors.transparent, width: 2),
          ),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(_icon, size: 26),
              const Spacer(),
              if (selected)
                const CircleAvatar(radius: 10, backgroundColor: AppColors.accent, child: Icon(Icons.check, size: 14, color: AppColors.ink))
              else if (quote.etaMin != null)
                Text(t('{p0} мин', {'p0': quote.etaMin}), style: const TextStyle(fontSize: 12, color: AppColors.muted)),
            ]),
            const Spacer(),
            Text(quote.name, style: const TextStyle(fontWeight: FontWeight.w500)),
            if (quote.discount > 0)
              Text(sum(quote.price), style: const TextStyle(fontSize: 11, color: AppColors.muted, decoration: TextDecoration.lineThrough)),
            Text('${quote.byMeter ? t('от ') : ''}${sum(quote.priceWithDiscount)}',
                style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
          ]),
        ),
      );
}

class _Chip extends StatelessWidget {
  final IconData icon;
  final String label;
  final VoidCallback onTap;
  final bool highlighted;
  const _Chip({required this.icon, required this.label, required this.onTap, this.highlighted = false});
  @override
  Widget build(BuildContext context) => Expanded(
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(12),
          child: Container(
            padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 8),
            decoration: BoxDecoration(
              color: highlighted ? const Color(0xFFFFF8D6) : AppColors.surface,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(icon, size: 18),
              const SizedBox(width: 6),
              Flexible(child: Text(label, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13))),
            ]),
          ),
        ),
      );
}

/// «г. Бухара: 15 000 сум · за пределами зоны 2,6 км: +5 200 сум» (SuperTaxi, FR-029).
class _ZoneBreakdown extends StatelessWidget {
  final PriceBreakdown b;
  const _ZoneBreakdown({required this.b});

  @override
  Widget build(BuildContext context) {
    final parts = <String>[
      '${b.zoneName ?? t('Вне ценовых зон')}: ${sum(b.zoneFare)}',
      if (b.outsideKm > 0)
        t('за пределами зоны {km} км: +{sum}', {'km': b.outsideKm.toStringAsFixed(1), 'sum': sum(b.outsideAmount)}),
      if (b.nightCoef > 1) t('ночной тариф ×{k}', {'k': b.nightCoef}),
    ];
    return Text(parts.join(' · '), style: const TextStyle(color: AppColors.muted, fontSize: 13));
  }
}
