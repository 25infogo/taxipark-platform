import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'package:provider/provider.dart';
import 'api.dart';
import 'i18n.dart';
import 'server.dart';

/// Фирменный стиль SUPERTAXI QOROVULBOZOR: жёлтый — бренд и главная кнопка клиента, зелёный — действия водителя,
/// синий — «вы здесь» и маршрут клиента. Приложение водителя — тёмное (buildDriverTheme).
class AppColors {
  static const accent = Color(0xFFFFC400);
  static const accentDark = Color(0xFFE6A800);
  static const ink = Color(0xFF16181D);
  static const muted = Color(0xFF8A8F98);
  static const surface = Color(0xFFF3F4F6);
  static const success = Color(0xFF22C55E);
  static const danger = Color(0xFFE5402F);
  static const route = Color(0xFF1E6BFF);
  // тёмная тема водителя
  static const night = Color(0xFF0E1116);
  static const nightCard = Color(0xFF1A1F27);
  static const nightLine = Color(0xFF2A313C);
}

/// Логотип: такси + «SUPERTAXI» + жёлтая плашка «QOROVULBOZOR». [dark] — для тёмного фона.
class BrandLogo extends StatelessWidget {
  final bool dark;
  final double scale;
  const BrandLogo({super.key, this.dark = false, this.scale = 1});
  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.local_taxi, color: AppColors.accent, size: 34 * scale),
        SizedBox(width: 6 * scale),
        Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('SUPERTAXI', style: TextStyle(fontSize: 22 * scale, height: 1, fontWeight: FontWeight.w900, fontStyle: FontStyle.italic,
              letterSpacing: .5, color: dark ? Colors.white : AppColors.ink)),
          SizedBox(height: 3 * scale),
          Container(
            padding: EdgeInsets.symmetric(horizontal: 6 * scale, vertical: 2 * scale),
            decoration: BoxDecoration(color: AppColors.accent, borderRadius: BorderRadius.circular(6 * scale)),
            child: Text('QOROVULBOZOR', style: TextStyle(fontSize: 10.5 * scale, height: 1.1, fontWeight: FontWeight.w900,
                fontStyle: FontStyle.italic, letterSpacing: .4, color: AppColors.ink)),
          ),
        ]),
      ]);
}

/// Тёмная тема приложения водителя (макет SUPERTAXI): тёмные карточки, зелёные кнопки действий.
ThemeData buildDriverTheme() {
  final base = ThemeData(
    useMaterial3: true,
    brightness: Brightness.dark,
    colorScheme: ColorScheme.fromSeed(seedColor: AppColors.success, brightness: Brightness.dark,
        primary: AppColors.success, secondary: AppColors.accent, surface: AppColors.nightCard),
    scaffoldBackgroundColor: AppColors.night,
    cardColor: AppColors.nightCard,
    canvasColor: AppColors.nightCard,
  );
  return base.copyWith(
    appBarTheme: const AppBarTheme(backgroundColor: AppColors.night, foregroundColor: Colors.white, elevation: 0, centerTitle: false),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: AppColors.nightCard,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: ElevatedButton.styleFrom(
        backgroundColor: AppColors.success,
        foregroundColor: Colors.white,
        minimumSize: const Size.fromHeight(58),
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        textStyle: const TextStyle(fontSize: 19, fontWeight: FontWeight.w800),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: Colors.white,
        minimumSize: const Size.fromHeight(52),
        side: const BorderSide(color: AppColors.nightLine),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      ),
    ),
    bottomSheetTheme: const BottomSheetThemeData(backgroundColor: AppColors.nightCard),
    dialogTheme: const DialogThemeData(backgroundColor: AppColors.nightCard),
  );
}

ThemeData buildTheme() {
  final base = ThemeData(
    useMaterial3: true,
    colorScheme: ColorScheme.fromSeed(seedColor: AppColors.accent, primary: AppColors.ink, secondary: AppColors.accent),
    scaffoldBackgroundColor: Colors.white,
    cardColor: Colors.white,
  );
  return base.copyWith(
    appBarTheme: const AppBarTheme(backgroundColor: Colors.white, foregroundColor: AppColors.ink, elevation: 0, centerTitle: false),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: AppColors.surface,
      border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
    ),
    elevatedButtonTheme: ElevatedButtonThemeData(
      style: ElevatedButton.styleFrom(
        backgroundColor: AppColors.accent,
        foregroundColor: AppColors.ink,
        minimumSize: const Size.fromHeight(58),
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
        textStyle: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        foregroundColor: AppColors.ink,
        minimumSize: const Size.fromHeight(52),
        side: const BorderSide(color: Color(0xFFE0E0E0)),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
      ),
    ),
  );
}

final _money = NumberFormat.decimalPattern('ru');
String sum(int v) => t('{p0} сум', {'p0': _money.format(v)});
String km(int meters) => meters < 1000 ? t('{p0} м', {'p0': meters}) : t('{p0} км', {'p0': (meters / 1000).toStringAsFixed(1)});
String minutes(int seconds) => t('{p0} мин', {'p0': (seconds / 60).ceil()});
String hhmm(DateTime d) => DateFormat('HH:mm').format(d);
String dateTime(DateTime d) => DateFormat('dd.MM HH:mm').format(d);

void showError(BuildContext context, Object e) {
  // нет ответа сервера — сразу предлагаем сменить или найти адрес
  SnackBarAction? action;
  if (Api.isNetworkError(e)) {
    Api? api;
    Future<void> Function(String)? onSave;
    try { api = context.read<Api>(); } catch (_) {}
    try { onSave = context.read<Future<void> Function(String)>(); } catch (_) {}
    action = SnackBarAction(label: t('Сервер'), onPressed: () => showServerDialog(context, api: api, onSave: onSave));
  }
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(e.toString()), behavior: SnackBarBehavior.floating, action: action,
      duration: action != null ? const Duration(seconds: 8) : const Duration(seconds: 4)));
}

/// Карточка-«шторка» снизу экрана.
class BottomPanel extends StatelessWidget {
  final Widget child;
  const BottomPanel({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Container(
        decoration: BoxDecoration(
          color: Theme.of(context).cardColor,
          borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
          boxShadow: const [BoxShadow(color: Color(0x22000000), blurRadius: 16, offset: Offset(0, -2))],
        ),
        padding: EdgeInsets.fromLTRB(16, 10, 16, 16 + MediaQuery.of(context).padding.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Center(
            child: Container(width: 40, height: 4, margin: const EdgeInsets.only(bottom: 12),
                decoration: BoxDecoration(color: const Color(0xFFDDDDDD), borderRadius: BorderRadius.circular(2))),
          ),
          child,
        ]),
      );
}

/// Кнопка с индикатором загрузки — защищает от двойных нажатий.
class AsyncButton extends StatefulWidget {
  final String label;
  final Future<void> Function()? onPressed;
  final Color? color;
  final Color? textColor;
  const AsyncButton({super.key, required this.label, required this.onPressed, this.color, this.textColor});
  @override
  State<AsyncButton> createState() => _AsyncButtonState();
}

class _AsyncButtonState extends State<AsyncButton> {
  bool _busy = false;
  @override
  Widget build(BuildContext context) => ElevatedButton(
        style: widget.color == null
            ? null
            : ElevatedButton.styleFrom(backgroundColor: widget.color, foregroundColor: widget.textColor ?? Colors.white),
        onPressed: widget.onPressed == null || _busy
            ? null
            : () async {
                setState(() => _busy = true);
                try {
                  await widget.onPressed!();
                } catch (e) {
                  if (mounted) showError(context, e);
                } finally {
                  if (mounted) setState(() => _busy = false);
                }
              },
        child: _busy
            ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5))
            : Text(widget.label),
      );
}

class RouteLine extends StatelessWidget {
  final String from;
  final String? to;
  const RouteLine({super.key, required this.from, this.to});
  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        _row(AppColors.accent, from),
        if (to != null) ...[
          Padding(padding: const EdgeInsets.only(left: 5), child: Container(width: 2, height: 14, color: Theme.of(context).dividerColor)),
          _row(Theme.of(context).brightness == Brightness.dark ? AppColors.success : AppColors.ink, to!),
        ],
      ]);
  Widget _row(Color c, String text) => Row(children: [
        Container(width: 12, height: 12, decoration: BoxDecoration(color: c, shape: BoxShape.circle)),
        const SizedBox(width: 12),
        Expanded(child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15))),
      ]);
}
