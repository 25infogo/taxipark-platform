// Основной экран оператора: вкладки «Главная / Карта / Заказы / Рация / Ещё» и полоса «Нет машины» сверху.
import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';
import 'dashboard_tab.dart';
import 'map_tab.dart';
import 'new_order_screen.dart';
import 'more_tab.dart';
import 'order_sheet.dart';
import 'orders_tab.dart';
import 'radio_tab.dart';

class Shell extends StatefulWidget {
  final int initialTab;
  const Shell({super.key, this.initialTab = 0});
  @override
  State<Shell> createState() => _ShellState();
}

class _ShellState extends State<Shell> {
  late int _tab = widget.initialTab;
  Timer? _tick;

  @override
  void initState() {
    super.initState();
    unawaited(context.read<UpdateService>().start().catchError((_) {})); // нет связи — проверим обновление позже
    // обратный отсчёт до автоотмены в полосе «Нет машины»
    _tick = Timer.periodic(const Duration(seconds: 1), (_) { if (mounted && context.read<OpState>().waiting.isNotEmpty) setState(() {}); });
  }

  @override
  void dispose() {
    _tick?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final n = s.takeNotice();
    if (n != null) {
      WidgetsBinding.instance.addPostFrameCallback((_) => ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(n), behavior: SnackBarBehavior.floating, duration: const Duration(seconds: 5))));
    }
    final newOrders = s.orders.where((o) => ['SEARCHING', 'NO_DRIVERS'].contains(o['status'])).length;
    final tabs = [const DashboardTab(), const MapTab(), const OrdersTab(), const RadioTab(), const MoreTab()];
    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: Column(children: [
          for (final w in s.waiting.take(3)) _WaitingBar(w: w),
          if (s.error != null && s.dash == null)
            Expanded(child: _ErrorView(error: s.error!, onRetry: s.refreshAll))
          else
            Expanded(child: IndexedStack(index: _tab, children: tabs)),
        ]),
      ),
      // заказ по телефону — с главной и из «Заказов»
      floatingActionButton: _tab == 0 || _tab == 2
          ? FloatingActionButton.extended(
              backgroundColor: AppColors.success,
              foregroundColor: Colors.white,
              onPressed: () => openNewOrder(context),
              icon: const Icon(Icons.add_call),
              label: Text(t('Новый заказ')),
            )
          : null,
      bottomNavigationBar: NavigationBar(
        height: 66,
        backgroundColor: AppColors.night,
        indicatorColor: const Color(0x3322C55E),
        selectedIndex: _tab,
        labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
        onDestinationSelected: (i) {
          if (i == 3) s.radioUnread = 0;
          setState(() => _tab = i);
        },
        destinations: [
          NavigationDestination(icon: const Icon(Icons.space_dashboard_outlined), label: t('Главная')),
          NavigationDestination(icon: const Icon(Icons.map_outlined), label: t('Карта')),
          NavigationDestination(
              icon: Badge(isLabelVisible: newOrders > 0, label: Text('$newOrders'), child: const Icon(Icons.receipt_long_outlined)),
              label: t('Заказы')),
          NavigationDestination(
              icon: Badge(isLabelVisible: s.radioUnread > 0, label: Text('${s.radioUnread}'), child: const Icon(Icons.settings_voice_outlined)),
              label: t('Рация')),
          NavigationDestination(icon: const Icon(Icons.menu), label: t('Ещё')),
        ],
      ),
    );
  }
}

/// Полоса «Нет машины»: номер, адрес, сколько ждёт и сколько до автоотмены; нажатие — назначить водителя.
class _WaitingBar extends StatelessWidget {
  final Map<String, dynamic> w;
  const _WaitingBar({required this.w});
  @override
  Widget build(BuildContext context) {
    final s = context.read<OpState>();
    final waited = ((w['waitingSec'] ?? 0) as num).toInt() + (DateTime.now().millisecondsSinceEpoch - ((w['_at'] ?? 0) as num).toInt()) ~/ 1000;
    String? left;
    final at = DateTime.tryParse('${w['autoCancelAt']}');
    if (at != null) {
      final sec = max(0, at.difference(DateTime.now()).inSeconds);
      left = '${sec ~/ 60}:${(sec % 60).toString().padLeft(2, '0')}';
    }
    return Material(
      color: const Color(0xFF92400E),
      child: InkWell(
        onTap: () {
          final o = s.orders.where((x) => x['id'] == w['orderId']).firstOrNull;
          if (o != null) showOrderSheet(context, o);
        },
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 10, 10, 10),
          child: Row(children: [
            const Icon(Icons.warning_amber_rounded, color: Colors.white),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(t('Нет машины · №{p0} · {p1} мин', {'p0': w['number'], 'p1': max(1, waited ~/ 60)}),
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w800)),
                Text('${w['fromAddress'] ?? ''}${left != null ? ' · ${t('автоотмена через {p0}', {'p0': left})}' : ''}',
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white70, fontSize: 12.5)),
              ]),
            ),
            Text(t('Назначить'), style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700)),
            const Icon(Icons.chevron_right, color: Colors.white),
          ]),
        ),
      ),
    );
  }
}

class _ErrorView extends StatelessWidget {
  final String error;
  final Future<void> Function() onRetry;
  const _ErrorView({required this.error, required this.onRetry});
  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.cloud_off, size: 48, color: AppColors.muted),
            const SizedBox(height: 12),
            Text(error, textAlign: TextAlign.center),
            const SizedBox(height: 6),
            Text(t('Сервер: {p0}', {'p0': AppConfig.apiUrl}), style: const TextStyle(color: AppColors.muted)),
            const SizedBox(height: 16),
            OutlinedButton(onPressed: onRetry, child: Text(t('Повторить'))),
          ]),
        ),
      );
}
