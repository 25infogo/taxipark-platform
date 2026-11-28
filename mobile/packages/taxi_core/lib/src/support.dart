// Поддержка: обращения и жалобы (клиент и водитель), чат водителя с диспетчерской.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import 'api.dart';
import 'i18n.dart';
import 'models.dart';
import 'theme.dart';

String ticketKindTitle(String k) => switch (k) {
      'COMPLAINT' => t('Жалоба'),
      'QUESTION' => t('Вопрос'),
      'LOST_ITEM' => t('Забытая вещь'),
      'PAYMENT' => t('Оплата'),
      _ => t('Чат с диспетчерской'),
    };

String ticketStatusTitle(String s) => switch (s) {
      'OPEN' => t('Открыто'),
      'IN_PROGRESS' => t('В работе'),
      _ => t('Закрыто'),
    };

class SupportListScreen extends StatefulWidget {
  const SupportListScreen({super.key});
  @override
  State<SupportListScreen> createState() => _SupportListScreenState();
}

class _SupportListScreenState extends State<SupportListScreen> {
  late Future<List<Ticket>> _f = _load();
  Future<List<Ticket>> _load() async =>
      ((await context.read<Api>().get('/support/tickets')) as List).map((e) => Ticket.fromJson(Map<String, dynamic>.from(e))).toList();

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Поддержка'))),
        floatingActionButton: FloatingActionButton.extended(
          backgroundColor: AppColors.accent,
          onPressed: () async {
            await Navigator.of(context).push(MaterialPageRoute(builder: (_) => const CreateTicketScreen()));
            setState(() => _f = _load());
          },
          label: Text(t('Новое обращение')),
          icon: const Icon(Icons.add),
        ),
        body: FutureBuilder(
          future: _f,
          builder: (ctx, snap) {
            if (!snap.hasData) return const Center(child: CircularProgressIndicator());
            final list = snap.data!;
            if (list.isEmpty) return Center(child: Text(t('Обращений пока нет')));
            return ListView(children: [
              for (final x in list)
                ListTile(
                  leading: x.unreadUser ? const Icon(Icons.mark_chat_unread, color: AppColors.danger) : const Icon(Icons.chat_outlined),
                  title: Text('№${x.number} · ${x.subject}'),
                  subtitle: Text('${ticketKindTitle(x.kind)} · ${ticketStatusTitle(x.status)} · ${dateTime(x.updatedAt)}'),
                  onTap: () async {
                    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => TicketScreen(ticketId: x.id)));
                    setState(() => _f = _load());
                  },
                ),
            ]);
          },
        ),
      );
}

class CreateTicketScreen extends StatefulWidget {
  final String? orderId;
  final String? initialKind;
  final String? orderTitle;
  const CreateTicketScreen({super.key, this.orderId, this.initialKind, this.orderTitle});
  @override
  State<CreateTicketScreen> createState() => _CreateTicketScreenState();
}

class _CreateTicketScreenState extends State<CreateTicketScreen> {
  late String _kind = widget.initialKind ?? (widget.orderId != null ? 'COMPLAINT' : 'QUESTION');
  final _subject = TextEditingController();
  final _text = TextEditingController();

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(t('Новое обращение'))),
        body: ListView(padding: const EdgeInsets.all(16), children: [
          if (widget.orderTitle != null)
            Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(widget.orderTitle!, style: const TextStyle(color: AppColors.muted))),
          Wrap(spacing: 8, children: [
            for (final k in ['COMPLAINT', 'LOST_ITEM', 'PAYMENT', 'QUESTION'])
              ChoiceChip(label: Text(ticketKindTitle(k)), selected: _kind == k, onSelected: (_) => setState(() => _kind = k)),
          ]),
          const SizedBox(height: 12),
          TextField(controller: _subject, decoration: InputDecoration(hintText: t('Тема'))),
          const SizedBox(height: 8),
          TextField(controller: _text, maxLines: 6, decoration: InputDecoration(hintText: t('Опишите ситуацию подробно'))),
          const SizedBox(height: 16),
          AsyncButton(
            label: t('Отправить'),
            onPressed: () async {
              if (_subject.text.trim().isEmpty || _text.text.trim().isEmpty) throw ApiException(400, t('Заполните тему и описание'));
              final r = await context.read<Api>().post('/support/tickets', {
                'kind': _kind, 'subject': _subject.text.trim(), 'text': _text.text.trim(),
                if (widget.orderId != null) 'orderId': widget.orderId,
              });
              if (!context.mounted) return;
              Navigator.of(context).pushReplacement(MaterialPageRoute(builder: (_) => TicketScreen(ticketId: r['id'])));
            },
          ),
        ]),
      );
}

/// Переписка по обращению. dispatcher=true — чат водителя с диспетчерской.
class TicketScreen extends StatefulWidget {
  final String? ticketId;
  final bool dispatcher;
  const TicketScreen({super.key, this.ticketId, this.dispatcher = false});
  @override
  State<TicketScreen> createState() => _TicketScreenState();
}

class _TicketScreenState extends State<TicketScreen> {
  Ticket? _t;
  final _ctrl = TextEditingController();
  final _scroll = ScrollController();
  StreamSubscription? _sub;

  @override
  void initState() {
    super.initState();
    _load();
    _sub = context.read<Realtime>().on('support:message').listen((d) {
      if (d['ticketId'] == _t?.id) _load();
    });
  }

  Future<void> _load() async {
    final api = context.read<Api>();
    final r = widget.dispatcher ? await api.get('/support/dispatcher') : await api.get('/support/tickets/${widget.ticketId}');
    if (!mounted) return;
    setState(() => _t = Ticket.fromJson(Map<String, dynamic>.from(r)));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.jumpTo(_scroll.position.maxScrollExtent);
    });
  }

  Future<void> _send() async {
    final text = _ctrl.text.trim();
    if (text.isEmpty || _t == null) return;
    _ctrl.clear();
    try {
      await context.read<Api>().post('/support/tickets/${_t!.id}/messages', {'text': text});
      await _load();
    } catch (e) {
      if (mounted) showError(context, e);
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final tk = _t;
    return Scaffold(
      appBar: AppBar(title: Text(widget.dispatcher ? t('Диспетчерская') : (tk == null ? '' : '№${tk.number} · ${tk.subject}'))),
      body: tk == null
          ? const Center(child: CircularProgressIndicator())
          : Column(children: [
              if (!widget.dispatcher)
                Container(
                  width: double.infinity,
                  color: AppColors.surface,
                  padding: const EdgeInsets.all(10),
                  child: Text('${ticketKindTitle(tk.kind)} · ${ticketStatusTitle(tk.status)}', style: const TextStyle(color: AppColors.muted)),
                ),
              Expanded(
                child: ListView(controller: _scroll, padding: const EdgeInsets.all(12), children: [
                  if (tk.messages.isEmpty) Center(child: Text(t('Напишите диспетчеру — ответ придёт сюда и push-уведомлением'))),
                  for (final m in tk.messages)
                    Align(
                      alignment: m.fromStaff ? Alignment.centerLeft : Alignment.centerRight,
                      child: Container(
                        margin: const EdgeInsets.symmetric(vertical: 3),
                        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.78),
                        decoration: BoxDecoration(
                          color: m.fromStaff ? AppColors.surface : AppColors.accent,
                          borderRadius: BorderRadius.circular(16),
                        ),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          if (m.fromStaff) Text(t('Поддержка'), style: const TextStyle(fontSize: 11, color: AppColors.muted)),
                          Text(m.text),
                          Text(dateTime(m.createdAt), style: const TextStyle(fontSize: 11, color: AppColors.muted)),
                        ]),
                      ),
                    ),
                ]),
              ),
              SafeArea(
                top: false,
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 6, 6, 8),
                  child: Row(children: [
                    Expanded(child: TextField(controller: _ctrl, decoration: InputDecoration(hintText: t('Сообщение')), onSubmitted: (_) => _send())),
                    IconButton(icon: const Icon(Icons.send), onPressed: _send),
                  ]),
                ),
              ),
            ]),
    );
  }
}
