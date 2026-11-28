import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

/// «Эфир»: заказы рядом, которые водитель выбирает сам. Обновляется в реальном времени.
class AirScreen extends StatefulWidget {
  const AirScreen({super.key});
  @override
  State<AirScreen> createState() => _AirScreenState();
}

class _AirScreenState extends State<AirScreen> {
  Timer? _tick;
  @override
  void initState() {
    super.initState();
    context.read<DriverState>().refreshAir();
    _tick = Timer.periodic(const Duration(seconds: 1), (_) => setState(() {}));
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    return Scaffold(
      appBar: AppBar(title: Text('${t('Эфир')} · ${s.air.length}'), actions: [
        IconButton(icon: const Icon(Icons.refresh), onPressed: s.refreshAir),
      ]),
      body: s.airMode == 'AUTO'
          ? Center(child: Padding(padding: const EdgeInsets.all(24),
              child: Text(t('Сейчас заказы распределяет система — ожидайте предложение'), textAlign: TextAlign.center)))
          : RefreshIndicator(
              onRefresh: s.refreshAir,
              child: s.air.isEmpty
                  ? ListView(children: [const SizedBox(height: 140), Center(child: Text(t('Свободных заказов рядом нет')))])
                  : ListView.separated(
                      padding: const EdgeInsets.all(12),
                      itemCount: s.air.length,
                      separatorBuilder: (_, __) => const SizedBox(height: 10),
                      itemBuilder: (_, i) {
                        final a = s.air[i];
                        return Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(18)),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                            Row(children: [
                              Text(sum(a.price), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
                              if (a.surge > 1) Padding(padding: const EdgeInsets.only(left: 8),
                                  child: Text('×${a.surge.toStringAsFixed(1)}', style: const TextStyle(color: AppColors.danger, fontWeight: FontWeight.w700))),
                              const Spacer(),
                              Text('${t('ждёт')} ${(a.waitingSec + 0) ~/ 60}:${(a.waitingSec % 60).toString().padLeft(2, '0')}',
                                  style: const TextStyle(color: AppColors.muted)),
                            ]),
                            Text('${a.tariff} · ${a.paymentMethod == 'CASH' ? t('наличные') : t('карта')} · ${t('до клиента')} ${km(a.pickupDistanceM)}'
                                '${a.estDistanceM > 0 ? ' · ${t('поездка')} ${km(a.estDistanceM)}' : ''} · ★ ${a.clientRating.toStringAsFixed(1)}',
                                style: const TextStyle(color: AppColors.muted)),
                            const SizedBox(height: 10),
                            RouteLine(from: a.fromAddress, to: a.toAddress ?? t('По счётчику')),
                            if (a.comment != null && a.comment!.isNotEmpty)
                              Padding(padding: const EdgeInsets.only(top: 6), child: Text(a.comment!, style: const TextStyle(color: AppColors.muted))),
                            const SizedBox(height: 10),
                            AsyncButton(
                              label: t('Взять заказ'),
                              color: AppColors.success,
                              onPressed: s.order != null ? null : () async {
                                await s.takeAir(a.id);
                                if (context.mounted) Navigator.pop(context);
                              },
                            ),
                          ]),
                        );
                      },
                    ),
            ),
    );
  }
}
