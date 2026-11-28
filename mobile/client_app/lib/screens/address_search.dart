import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:taxi_core/taxi_core.dart';

/// Поиск адреса: подсказки Yandex Suggest + сохранённые адреса («Дом», «Работа»).
class AddressSearchScreen extends StatefulWidget {
  final String title;
  final GeoPoint? near;
  const AddressSearchScreen({super.key, required this.title, this.near});
  @override
  State<AddressSearchScreen> createState() => _AddressSearchScreenState();
}

class _AddressSearchScreenState extends State<AddressSearchScreen> {
  final _ctrl = TextEditingController();
  Timer? _debounce;
  List<AddressSuggestion> _items = [];
  List<SavedAddress> _saved = [];
  bool _loading = false;

  @override
  void initState() {
    super.initState();
    context.read<Api>().get('/me/addresses').then((list) {
      if (mounted) setState(() => _saved = (list as List).map((e) => SavedAddress.fromJson(Map<String, dynamic>.from(e))).toList());
    });
  }

  void _onChanged(String v) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () async {
      setState(() => _loading = true);
      final near = widget.near == null ? null : toPoint(widget.near!.lat, widget.near!.lng);
      final r = await MapService.suggest(v, user: near);
      if (mounted) setState(() {
        _items = r;
        _loading = false;
      });
    });
  }

  Future<void> _choose(AddressSuggestion s) async {
    final p = await MapService.resolve(s);
    if (!mounted) return;
    if (p == null) return showError(context, t('Не удалось определить координаты адреса'));
    Navigator.pop(context, p);
  }

  Future<void> _saveCurrent(GeoPoint p) async {
    final title = await showDialog<String>(context: context, builder: (ctx) {
      final c = TextEditingController();
      return AlertDialog(
        title: Text(t('Сохранить адрес')),
        content: TextField(controller: c, autofocus: true, decoration: InputDecoration(hintText: t('Дом, Работа…'))),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx, c.text.trim()), child: Text(t('Сохранить')))],
      );
    });
    if (title == null || title.isEmpty || !mounted) return;
    await context.read<Api>().post('/me/addresses', {...p.toJson(), 'title': title});
  }

  @override
  Widget build(BuildContext context) {
    final showSaved = _ctrl.text.isEmpty;
    return Scaffold(
      appBar: AppBar(
        title: TextField(
          controller: _ctrl,
          autofocus: true,
          onChanged: _onChanged,
          decoration: InputDecoration(hintText: widget.title, filled: false, border: InputBorder.none),
        ),
        bottom: _loading ? const PreferredSize(preferredSize: Size.fromHeight(2), child: LinearProgressIndicator(minHeight: 2)) : null,
      ),
      body: ListView(children: [
        if (showSaved) ...[
          for (final a in _saved)
            ListTile(
              leading: Icon(a.title.toLowerCase().contains(t('дом')) ? Icons.home_outlined : Icons.bookmark_outline),
              title: Text(a.title),
              subtitle: Text(a.address),
              onTap: () => Navigator.pop(context, a.point),
            ),
          if (widget.near != null)
            ListTile(
              leading: const Icon(Icons.bookmark_add_outlined),
              title: Text(t('Сохранить текущую точку подачи')),
              subtitle: Text(widget.near!.address),
              onTap: () => _saveCurrent(widget.near!),
            ),
        ] else
          for (final s in _items)
            ListTile(
              leading: const Icon(Icons.place_outlined),
              title: Text(s.title),
              subtitle: s.subtitle == null ? null : Text(s.subtitle!),
              onTap: () => _choose(s),
            ),
      ]),
    );
  }
}
