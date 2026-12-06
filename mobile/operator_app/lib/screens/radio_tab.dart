// «Рация»: общий эфир для всех водителей и личный канал с выбранным водителем.
// Удерживайте кнопку — идёт запись, отпустите — сообщение отправлено (на телефоне микрофон работает и по http).
import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:path_provider/path_provider.dart';
import 'package:provider/provider.dart';
import 'package:record/record.dart';
import 'package:taxi_core/taxi_core.dart';

import '../op_state.dart';

class RadioTab extends StatefulWidget {
  const RadioTab({super.key});
  @override
  State<RadioTab> createState() => _RadioTabState();
}

class _RadioTabState extends State<RadioTab> {
  final _rec = AudioRecorder();
  String? _driverId; // null — общий эфир
  List<Map<String, dynamic>> _feed = [];
  bool _loading = true;
  int _seen = 0;
  DateTime? _recStart;
  Timer? _recTimer, _limit;

  String get _channel => _driverId == null ? 'ALL' : 'DRIVER';
  String get _key => _driverId == null ? 'ALL' : 'D:$_driverId';

  @override
  void initState() {
    super.initState();
    _seen = context.read<OpState>().radioIncoming.length;
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final f = await context.read<OpState>().radioHistory(_channel, driverId: _driverId);
      if (mounted) setState(() { _feed = f; _loading = false; });
    } catch (e) {
      if (mounted) { setState(() => _loading = false); showError(context, e); }
    }
  }

  void _merge(OpState s) {
    if (s.radioIncoming.length <= _seen) return;
    for (final m in s.radioIncoming.sublist(_seen)) {
      final k = m['channel'] == 'ALL' ? 'ALL' : 'D:${m['driverId']}';
      if (k == _key && !_feed.any((x) => x['id'] == m['id'])) _feed.add(m);
    }
    _seen = s.radioIncoming.length;
  }

  Future<void> _start() async {
    if (_recStart != null) return;
    if (!await _rec.hasPermission()) {
      if (mounted) showError(context, t('Разрешите приложению доступ к микрофону в настройках телефона'));
      return;
    }
    final dir = await getTemporaryDirectory();
    if (!mounted) return;
    await context.read<OpState>().stopRadio();
    await _rec.start(const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 48000, sampleRate: 22050, numChannels: 1),
        path: '${dir.path}/radio_${DateTime.now().millisecondsSinceEpoch}.m4a');
    HapticFeedback.mediumImpact();
    setState(() => _recStart = DateTime.now());
    _recTimer = Timer.periodic(const Duration(milliseconds: 250), (_) { if (mounted) setState(() {}); });
    _limit = Timer(const Duration(seconds: 60), _stop);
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
    if (ms < 500) { File(path).delete().ignore(); return; }
    HapticFeedback.lightImpact();
    if (!mounted) return;
    final s = context.read<OpState>();
    try {
      final m = await s.sendRadio(_channel, path, ms, driverId: _driverId);
      if (mounted) setState(() { if (!_feed.any((x) => x['id'] == m['id'])) _feed.add(m); });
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
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    _merge(s);
    final rec = _recStart != null;
    final recSec = rec ? DateTime.now().difference(_recStart!).inSeconds : 0;
    // каналы: общий эфир, затем водители на линии
    final onlineIds = s.online.keys.toList()..sort((a, b) => s.driverName(a).compareTo(s.driverName(b)));
    return Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 0),
        child: Row(children: [
          Text(t('Рация'), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800)),
          const Spacer(),
          IconButton(
            tooltip: s.radioAuto ? t('Входящие проигрываются сразу') : t('Автовоспроизведение выключено'),
            icon: Icon(s.radioAuto ? Icons.volume_up : Icons.volume_off, color: s.radioAuto ? AppColors.success : AppColors.muted),
            onPressed: () => s.setRadioAuto(!s.radioAuto),
          ),
        ]),
      ),
      SizedBox(
        height: 52,
        child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8), children: [
          _ChanChip(label: t('Общий эфир · {p0}', {'p0': s.online.length}), selected: _driverId == null, icon: Icons.campaign_outlined,
              onTap: () { setState(() => _driverId = null); _load(); }),
          for (final id in onlineIds)
            _ChanChip(label: s.driverName(id), selected: _driverId == id, icon: Icons.person_outline,
                onTap: () { setState(() => _driverId = id); _load(); }),
        ]),
      ),
      Expanded(
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : _feed.isEmpty
                ? Center(child: Padding(
                    padding: const EdgeInsets.all(32),
                    child: Text(_driverId == null ? t('Сообщений в общем эфире пока нет.') : t('С этим водителем сообщений пока нет.'),
                        textAlign: TextAlign.center, style: const TextStyle(color: AppColors.muted)),
                  ))
                : ListView.builder(
                    reverse: true,
                    padding: const EdgeInsets.all(12),
                    itemCount: _feed.length,
                    itemBuilder: (_, i) => _Bubble(m: _feed[_feed.length - 1 - i]),
                  ),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
        child: Listener(
          onPointerDown: (_) => _start(),
          onPointerUp: (_) => _stop(),
          onPointerCancel: (_) => _stop(),
          child: AnimatedContainer(
            duration: const Duration(milliseconds: 150),
            height: 76,
            decoration: BoxDecoration(color: rec ? AppColors.danger : AppColors.success, borderRadius: BorderRadius.circular(22)),
            child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
              Icon(rec ? Icons.mic : Icons.mic_none, color: Colors.white, size: 30),
              const SizedBox(width: 10),
              Flexible(
                child: Text(
                  rec
                      ? t('Говорите… {p0} с — отпустите, чтобы отправить', {'p0': recSec})
                      : _driverId == null ? t('Удерживайте, чтобы сказать всем') : t('Удерживайте, чтобы сказать: {p0}', {'p0': s.driverName(_driverId)}),
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.white, fontSize: 16, fontWeight: FontWeight.w800),
                ),
              ),
            ]),
          ),
        ),
      ),
    ]);
  }
}

class _ChanChip extends StatelessWidget {
  final String label;
  final bool selected;
  final IconData icon;
  final VoidCallback onTap;
  const _ChanChip({required this.label, required this.selected, required this.icon, required this.onTap});
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(right: 8),
        child: ChoiceChip(
          avatar: Icon(icon, size: 18, color: selected ? Colors.white : AppColors.muted),
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          selectedColor: AppColors.success,
          backgroundColor: AppColors.nightCard,
          side: BorderSide(color: selected ? AppColors.success : AppColors.nightLine),
          onSelected: (_) => onTap(),
        ),
      );
}

class _Bubble extends StatelessWidget {
  final Map<String, dynamic> m;
  const _Bubble({required this.m});
  @override
  Widget build(BuildContext context) {
    final s = context.watch<OpState>();
    final mine = m['fromUserId'] == s.me?['id'];
    final staff = m['fromStaff'] == true;
    final playing = s.radioPlaying == m['id'];
    final who = mine ? t('Вы') : staff ? t('Диспетчер') : '${m['fromCallsign'] ?? ''} ${m['fromName'] ?? ''}'.trim();
    final secs = (((m['durationMs'] ?? 0) as num) / 1000).round().clamp(1, 999);
    final at = DateTime.tryParse('${m['createdAt']}')?.toLocal();
    return Align(
      alignment: staff ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.only(bottom: 8),
        padding: const EdgeInsets.fromLTRB(6, 6, 14, 6),
        constraints: const BoxConstraints(maxWidth: 300),
        decoration: BoxDecoration(
          color: staff ? const Color(0x3322C55E) : AppColors.nightCard,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: staff ? AppColors.success : AppColors.nightLine),
        ),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Material(
            color: playing ? AppColors.accent : AppColors.nightLine,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: () => playing ? s.stopRadio() : s.playRadio(m['id'] as String),
              child: Padding(padding: const EdgeInsets.all(9), child: Icon(playing ? Icons.pause : Icons.play_arrow, color: playing ? AppColors.ink : Colors.white)),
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
