import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

/// Полноэкранное предложение заказа с круговым таймером (как в водительских приложениях агрегаторов).
class OfferOverlay extends StatefulWidget {
  final Offer offer;
  const OfferOverlay({super.key, required this.offer});
  @override
  State<OfferOverlay> createState() => _OfferOverlayState();
}

class _OfferOverlayState extends State<OfferOverlay> {
  Timer? _t;
  double _left = 1;

  @override
  void initState() {
    super.initState();
    _t = Timer.periodic(const Duration(milliseconds: 100), (_) {
      final ms = widget.offer.expiresAt.difference(DateTime.now()).inMilliseconds;
      if (ms <= 0) {
        _t?.cancel();
        context.read<DriverState>().offerTimedOut();
        return;
      }
      setState(() => _left = ms / (widget.offer.timeoutSec * 1000));
    });
  }

  @override
  void dispose() {
    _t?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final o = widget.offer;
    final s = context.read<DriverState>();
    final secs = (o.expiresAt.difference(DateTime.now()).inMilliseconds / 1000).ceil().clamp(0, 99);
    return Material(
      color: Colors.black54,
      child: SafeArea(
        child: Align(
          alignment: Alignment.bottomCenter,
          child: Container(
            margin: const EdgeInsets.all(12),
            padding: const EdgeInsets.all(18),
            decoration: BoxDecoration(color: AppColors.nightCard, borderRadius: BorderRadius.circular(24),
                border: Border.all(color: AppColors.nightLine)),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Container(width: 10, height: 10, decoration: const BoxDecoration(color: AppColors.success, shape: BoxShape.circle)),
                const SizedBox(width: 8),
                Text(t('Новый заказ'), style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800)),
              ]),
              const SizedBox(height: 10),
              Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(sum(o.price), style: const TextStyle(fontSize: 34, fontWeight: FontWeight.w800, color: AppColors.success)),
                    Row(children: [
                      Text('${o.tariff} · ${o.paymentMethod == 'CASH' ? t('наличные') : t('карта')}',
                          style: const TextStyle(color: AppColors.muted)),
                      if (o.surge > 1) ...[
                        const SizedBox(width: 8),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                          decoration: BoxDecoration(color: AppColors.danger, borderRadius: BorderRadius.circular(6)),
                          child: Text('×${o.surge.toStringAsFixed(1)}', style: const TextStyle(color: Colors.white, fontSize: 12)),
                        ),
                      ],
                    ]),
                  ]),
                ),
                SizedBox(
                  width: 64,
                  height: 64,
                  child: Stack(alignment: Alignment.center, children: [
                    SizedBox.expand(child: CircularProgressIndicator(value: _left, strokeWidth: 5,
                        color: _left < 0.3 ? AppColors.danger : AppColors.success, backgroundColor: AppColors.nightLine)),
                    Text('$secs', style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w700)),
                  ]),
                ),
              ]),
              const SizedBox(height: 14),
              if (o.chain)
                Container(
                  margin: const EdgeInsets.only(bottom: 10),
                  padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                  decoration: BoxDecoration(color: const Color(0x26FFC400), borderRadius: BorderRadius.circular(10)),
                  child: Text(t('Следующий заказ — рядом с точкой высадки текущего'), style: const TextStyle(color: AppColors.accent)),
                ),
              Wrap(runSpacing: 6, children: [
                _Fact(icon: Icons.near_me, text: t('до клиента {p0}', {'p0': km(o.pickupDistanceM)})),
                if (o.estDistanceM > 0) _Fact(icon: Icons.route, text: t('поездка {p0}', {'p0': km(o.estDistanceM)})),
                _Fact(icon: Icons.star_rounded, text: o.clientRating.toStringAsFixed(1)),
              ]),
              const SizedBox(height: 12),
              RouteLine(from: o.fromAddress, to: o.toAddress ?? t('По счётчику')),
              if (o.comment != null && o.comment!.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(o.comment!, style: const TextStyle(color: AppColors.muted)),
              ],
              const SizedBox(height: 16),
              Row(children: [
                Expanded(
                  flex: 2,
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(foregroundColor: AppColors.danger, minimumSize: const Size.fromHeight(58),
                        side: const BorderSide(color: AppColors.danger)),
                    onPressed: s.declineOffer,
                    child: Text(t('Отменить ({p0} сек)', {'p0': secs}), textAlign: TextAlign.center),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(flex: 3, child: AsyncButton(label: t('Принять заказ'), color: AppColors.success, textColor: Colors.white, onPressed: s.acceptOffer)),
              ]),
            ]),
          ),
        ),
      ),
    );
  }
}

class _Fact extends StatelessWidget {
  final IconData icon;
  final String text;
  const _Fact({required this.icon, required this.text});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(right: 14),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 16, color: AppColors.muted),
          const SizedBox(width: 4),
          Text(text, style: const TextStyle(fontSize: 13)),
        ]),
      );
}
