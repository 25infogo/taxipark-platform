// «Рация» (003-driver-radio): голосовые сообщения диспетчеру и общий эфир парка.
// Большая кнопка внизу: удерживайте — идёт запись, отпустите — сообщение отправлено.
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:provider/provider.dart';
import 'package:record/record.dart';
import 'package:taxi_core/taxi_core.dart';

import '../driver_state.dart';

class RadioScreen extends StatefulWidget {
  const RadioScreen({super.key});
  @override
  State<RadioScreen> createState() => _RadioScreenState();
}

class _RadioScreenState extends State<RadioScreen> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 2, vsync: this);
  final _rec = AudioRecorder();
  final Map<String, List<Map<String, dynamic>>> _feed = {'DRIVER': [], 'ALL': []};
  bool _loading = true;
  DateTime? _recStart;
  Timer? _recTimer, _limit;
  int _seen = 0; // сколько входящих из DriverState уже добавлено в ленту

  String get _channel => _tabs.index == 0 ? 'DRIVER' : 'ALL';

  @override
  void initState() {
    super.initState();
    _tabs.addListener(() => setState(() {}));
    final s = context.read<DriverState>();
    _seen = s.radioIncoming.length;
    WidgetsBinding.instance.addPostFrameCallback((_) { s.radioUnread = 0; _load(); });
  }

  Future<void> _load() async {
    final s = context.read<DriverState>();
    try {
      final r = await Future.wait([s.radioHistory('DRIVER'), s.radioHistory('ALL')]);
      if (!mounted) return;
      setState(() { _feed['DRIVER'] = r[0]; _feed['ALL'] = r[1]; _loading = false; });
    } catch (e) {
      if (mounted) { setState(() => _loading = false); showError(context, e); }
    }
  }

  void _merge(DriverState s) {
    if (s.radioIncoming.length <= _seen) return;
    for (final m in s.radioIncoming.sublist(_seen)) {
      final list = _feed[m['channel'] == 'ALL' ? 'ALL' : 'DRIVER']!;
      if (!list.any((x) => x['id'] == m['id'])) list.add(m);
    }
    _seen = s.radioIncoming.length;
    s.radioUnread = 0;
  }

  Future<void> _start() async {
    if (_recStart != null) return;
    if (!await _rec.hasPermission()) {
      if (mounted) showError(context, t('Разрешите приложению доступ к микрофону в настройках телефона'));
      return;
    }
    final dir = await getTemporaryDirectory();
    final path = '${dir.path}/radio_${DateTime.now().millisecondsSinceEpoch}.m4a';
    await context.read<DriverState>().stopRadio();
    await _rec.start(const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 48000, sampleRate: 22050, numChannels: 1), path: path);
    HapticFeedback.mediumImpact();
    setState(() => _recStart = DateTime.now());
    _recTimer = Timer.periodic(const Duration(milliseconds: 250), (_) { if (mounted) setState(() {}); });
    _limit = Timer(const Duration(seconds: 60), _stop); // лимит длины сообщения
  }

  Future<void> _stop() async {
    final started = _recStart;
    if (started == null) return;
    _recTimer?.cancel();
    _limit?.cancel();
    setState(() => _recStart = null);
    final path = await _rec.stop();
    final ms = DateTime.now().difference(started).inMilliseconds;
    if (path == null) return;
    if (ms < 500) { File(path).delete().ignore(); return; } // случайное касание
    HapticFeedback.lightImpact();
    final s = context.read<DriverState>();
    try {
      final m = await s.sendRadio(_channel, path, ms);
      if (mounted) setState(() { if (!_feed[_channel]!.any((x) => x['id'] == m['id'])) _feed[_channel]!.add(m); });
    } catch (e) {
      if (mounted) showError(context, e);
    } finally {
      File(path).delete().ignore();
    }
  }

  @override
  void dispose() {
    _recTimer?.cancel();
    _limit?.cancel();
    _rec.dispose();
    _tabs.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    _merge(s);
    final list = _feed[_channel]!;
    final rec = _recStart != null;
    final recSec = rec ? DateTime.now().difference(_recStart!).inSeconds : 0;
    return Scaffold(
      appBar: AppBar(
        title: Text(t('Рация')),
        actions: [
          IconButton(
            tooltip: s.radioAuto ? t('Входящие проигрываются сразу') : t('Автовоспроизведение выключено'),
            icon: Icon(s.radioAuto ? Icons.volume_up : Icons.volume_off, color: s.radioAuto ? AppColors.success : AppColors.muted),
            onPressed: () => s.setRadioAuto(!s.radioAuto),
          ),
          IconButton(
            tooltip: t('Текстовый чат с диспетчерской'),
            icon: const Icon(Icons.chat_outlined),
            onPressed: () { s.unreadDispatcher = 0; Navigator.of(context).push(MaterialPageRoute(builder: (_) => const TicketScreen(dispatcher: true))); },
          ),
        ],
        bottom: TabBar(
          controller: _tabs,
          indicatorColor: AppColors.success,
          labelColor: Colors.white,
          unselectedLabelColor: AppColors.muted,
          tabs: [Tab(text: t('Диспетчер')), Tab(text: t('Общий эфир'))],
        ),
      ),
      body: Column(children: [
        Expanded(
          child: _loading
              ? const Center(child: CircularProgressIndicator())
              : list.isEmpty
                  ? Center(child: Padding(
                      padding: const EdgeInsets.all(32),
                      child: Text(_channel == 'DRIVER'
                          ? t('Сообщений пока нет. Удерживайте кнопку внизу и скажите диспетчеру.')
                          : t('Здесь сообщения диспетчера для всех водителей.'),
                          textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
                    ))
                  : ListView.builder(
                      reverse: true,
                      padding: const EdgeInsets.fromLTRB(12, 12, 12, 12),
                      itemCount: list.length,
                      itemBuilder: (_, i) => _Bubble(m: list[list.length - 1 - i], mine: list[list.length - 1 - i]['fromUserId'] == s.me?['id']),
                    ),
        ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
            child: Listener(
              onPointerDown: (_) => _start(),
              onPointerUp: (_) => _stop(),
              onPointerCancel: (_) => _stop(),
              child: AnimatedContainer(
                duration: const Duration(milliseconds: 150),
                height: 84,
                decoration: BoxDecoration(
                  color: rec ? AppColors.danger : AppColors.success,
                  borderRadius: BorderRadius.circular(24),
                  boxShadow: [BoxShadow(color: (rec ? AppColors.danger : AppColors.success).withAlpha(90), blurRadius: rec ? 24 : 10)],
                ),
                child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                  Icon(rec ? Icons.mic : Icons.mic_none, color: Colors.white, size: 34),
                  const SizedBox(width: 12),
                  Flexible(
                    child: Text(
                      rec ? t('Говорите… {p0} с — отпустите, чтобы отправить', {'p0': recSec})
                          : (_channel == 'DRIVER' ? t('Удерживайте, чтобы сказать диспетчеру') : t('Удерживайте, чтобы сказать всем')),
                      textAlign: TextAlign.center,
                      style: const TextStyle(color: Colors.white, fontSize: 17, fontWeight: FontWeight.w800),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      ]),
    );
  }
}

class _Bubble extends StatelessWidget {
  final Map<String, dynamic> m;
  final bool mine;
  const _Bubble({required this.m, required this.mine});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<DriverState>();
    final playing = s.radioPlaying == m['id'];
    final staff = m['fromStaff'] == true;
    final who = mine ? t('Вы') : staff ? t('Диспетчер') : '${m['fromCallsign'] ?? ''} ${m['fromName'] ?? ''}'.trim();
    final secs = (((m['durationMs'] ?? 0) as num) / 1000).round().clamp(1, 999);
    final at = DateTime.tryParse('${m['createdAt']}')?.toLocal();
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.fromLTRB(6, 6, 14, 6),
        constraints: const BoxConstraints(maxWidth: 320),
        decoration: BoxDecoration(
          color: mine ? const Color(0x3322C55E) : staff ? const Color(0x26FFC400) : AppColors.nightCard,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: mine ? AppColors.success : staff ? AppColors.accent : AppColors.nightLine),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Material(
            color: playing ? AppColors.accent : AppColors.nightLine,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: () => playing ? s.stopRadio() : s.playRadio(m['id']),
              child: Padding(padding: const EdgeInsets.all(9),
                  child: Icon(playing ? Icons.pause : Icons.play_arrow, color: playing ? AppColors.ink : Colors.white)),
            ),
          ),
          const SizedBox(width: 10),
          Flexible(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
              Text(who, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
              Text('$secs ${t('с')}${at != null ? ' · ${hhmm(at)}' : ''}', style: const TextStyle(color: AppColors.muted, fontSize: 12)),
            ]),
          ),
        ]),
      ),
    );
  }
}
