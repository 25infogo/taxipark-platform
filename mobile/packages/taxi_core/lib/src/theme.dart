import 'package:flutter/material.dart';
import 'package:intl/intl.dart';
import 'i18n.dart';

/// Фирменный стиль: жёлтый акцент и тёмный текст — привычная для такси схема.
class AppColors {
  static const accent = Color(0xFFFFD400);
  static const accentDark = Color(0xFFE6BF00);
  static const ink = Color(0xFF21201F);
  static const muted = Color(0xFF8C8C8C);
  static const surface = Color(0xFFF5F4F2);
  static const success = Color(0xFF2E9E44);
  static const danger = Color(0xFFE5402F);
}

ThemeData buildTheme() {
  final base = ThemeData(
    useMaterial3: true,
    colorScheme: ColorScheme.fromSeed(seedColor: AppColors.accent, primary: AppColors.ink, secondary: AppColors.accent),
    scaffoldBackgroundColor: Colors.white,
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
        minimumSize: const Size.fromHeight(56),
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
        textStyle: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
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
  ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()), behavior: SnackBarBehavior.floating));
}

/// Карточка-«шторка» снизу экрана.
class BottomPanel extends StatelessWidget {
  final Widget child;
  const BottomPanel({super.key, required this.child});
  @override
  Widget build(BuildContext context) => Container(
        decoration: const BoxDecoration(
          color: Colors.white,
          borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
          boxShadow: [BoxShadow(color: Color(0x22000000), blurRadius: 16, offset: Offset(0, -2))],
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
          Padding(padding: const EdgeInsets.only(left: 5), child: Container(width: 2, height: 14, color: const Color(0xFFDDDDDD))),
          _row(AppColors.ink, to!),
        ],
      ]);
  Widget _row(Color c, String text) => Row(children: [
        Container(width: 12, height: 12, decoration: BoxDecoration(color: c, shape: BoxShape.circle)),
        const SizedBox(width: 12),
        Expanded(child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15))),
      ]);
}
