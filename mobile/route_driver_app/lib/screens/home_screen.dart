import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

import '../route_state.dart';
import 'intercity_screen.dart';
import 'line_screen.dart';
import 'wallet_screen.dart';

/// Главный экран: вкладки по подключённым услугам (Межгород / Линия) и «Баланс».
class RouteHomeScreen extends StatefulWidget {
  const RouteHomeScreen({super.key});
  @override
  State<RouteHomeScreen> createState() => _RouteHomeScreenState();
}

class _RouteHomeScreenState extends State<RouteHomeScreen> {
  int _tab = 0;

  @override
  Widget build(BuildContext context) {
    final s = context.watch<RouteState>();
    // уведомление о новой брони / заявке — короткой плашкой поверх экрана
    if (s.lastEvent != null) {
      final text = s.lastEvent!;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text), behavior: SnackBarBehavior.floating));
        s.clearEvent();
      });
    }
    if (s.profileError != null) return _Blocked(message: s.profileError!);
    if (s.profile == null) return const Scaffold(body: Center(child: CircularProgressIndicator()));

    final tabs = <({String label, IconData icon, Widget body})>[
      if (s.intercity) (label: t('Межгород'), icon: Icons.alt_route, body: const IntercityScreen()),
      if (s.lineWork) (label: t('Линия'), icon: Icons.directions_bus, body: const LineScreen()),
      (label: t('Баланс'), icon: Icons.account_balance_wallet_outlined, body: const WalletScreen()),
    ];
    final i = _tab.clamp(0, tabs.length - 1);
    return Scaffold(
      body: SafeArea(child: tabs[i].body),
      bottomNavigationBar: NavigationBar(
        selectedIndex: i,
        onDestinationSelected: (v) => setState(() => _tab = v),
        destinations: [for (final x in tabs) NavigationDestination(icon: Icon(x.icon), label: x.label)],
      ),
    );
  }
}

/// Сервер не пускает к работе: услуга не подключена, лицензия не подтверждена и т.п.
class _Blocked extends StatelessWidget {
  final String message;
  const _Blocked({required this.message});
  @override
  Widget build(BuildContext context) {
    final s = context.read<RouteState>();
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Spacer(),
            const Icon(Icons.info_outline, size: 64, color: AppColors.accentDark),
            const SizedBox(height: 16),
            Text(message, textAlign: TextAlign.center, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w600)),
            const SizedBox(height: 8),
            Text(t('Оператор включает межгород и линию в карточке водителя. После этого нажмите «Проверить».'),
                textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
            const Spacer(),
            AsyncButton(label: t('Проверить'), onPressed: s.init),
            TextButton(onPressed: s.logout, child: Text(t('Выйти'))),
          ]),
        ),
      ),
    );
  }
}
