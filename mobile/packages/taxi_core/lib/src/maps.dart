// Слой карт приложений: Яндекс MapKit или Google Maps — по переключателю в админ-панели («Карты»).
//
// Экраны работают только с типами этого файла (MapPoint, MapItem, TaxiMap, TaxiMapController, MapService)
// и не знают, какой SDK под ними. Провайдер читается с сервера при запуске (/api/maps/config) и запоминается.
//
// Яндекс: карта, поиск, маршруты — напрямую через MapKit (ключ в MainApplication.kt / AppDelegate.swift).
// Google: карта — Maps SDK (ключ GOOGLE_MAPS_ANDROID_KEY / GOOGLE_MAPS_IOS_KEY при сборке), а поиск адресов,
// геокодер и маршруты — через сервер SuperTaxi (серверный ключ не хранится в приложении, расход учитывается).
// Приложение переключается на Google, только если собрано с --dart-define=GOOGLE_MAPS=1 (в сборке есть ключ SDK);
// иначе остаётся на Яндексе даже при включённом Google в панели.
// OpenStreetMap (по умолчанию, SuperTaxi — Принцип I): карта — свои векторные плитки Protomaps (flutter_map +
// flutter_map_vector_tiles, стиль MapLibre по языку и ночному режиму), адреса и маршруты — через сервер
// (свои Nominatim/OSRM). Ключи не нужны, платы за запросы нет.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart' as o;
import 'package:flutter_map_vector_tiles/flutter_map_vector_tiles.dart' as vt;
import 'package:google_maps_flutter/google_maps_flutter.dart' as g;
import 'package:latlong2/latlong.dart' as ll;
import 'package:shared_preferences/shared_preferences.dart';
import 'package:yandex_mapkit/yandex_mapkit.dart' as y;

import 'api.dart';
import 'config.dart';
import 'i18n.dart';
import 'models.dart';

enum MapProviderKind { yandex, google, osm }

/// Какие карты использовать. Загружается до runApp: MapProviderConfig.load(api).
class MapProviderConfig {
  static MapProviderKind current = MapProviderKind.osm;
  /// Стили своих векторных плиток: {light: {ru, uz}, dark: {ru, uz}} из /maps/config.
  static Map<String, dynamic>? styleUrls;
  /// Временная растровая подложка, пока свои карты не установлены на сервере ('' — без подложки).
  static String fallbackTilesUrl = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

  /// Стиль карты по ночному режиму и языку интерфейса (английский — русские подписи).
  static String? styleUrl({required bool dark}) {
    final byLang = styleUrls?[dark ? 'dark' : 'light'] as Map<String, dynamic>?;
    return (byLang?[Lang.code == 'uz' ? 'uz' : 'ru']) as String?;
  }
  static const googleBuilt = bool.fromEnvironment('GOOGLE_MAPS');
  static bool get isGoogle => current == MapProviderKind.google;
  static bool get isOsm => current == MapProviderKind.osm;

  static Future<void> load(Api api) async {
    final prefs = await SharedPreferences.getInstance();
    var name = prefs.getString('map_provider') ?? 'osm';
    final cachedStyles = prefs.getString('map_styles');
    if (cachedStyles != null) styleUrls = jsonDecode(cachedStyles) as Map<String, dynamic>;
    fallbackTilesUrl = prefs.getString('map_fallback') ?? fallbackTilesUrl;
    try {
      final r = await api.get('/maps/config').timeout(const Duration(seconds: 4));
      name = r['provider'] ?? 'osm';
      await prefs.setString('map_provider', name);
      if (r['fallbackTilesUrl'] is String) {
        fallbackTilesUrl = r['fallbackTilesUrl'] as String;
        await prefs.setString('map_fallback', fallbackTilesUrl);
      }
      if (r['styleUrls'] is Map) {
        styleUrls = Map<String, dynamic>.from(r['styleUrls'] as Map);
        await prefs.setString('map_styles', jsonEncode(styleUrls));
      }
    } catch (_) {/* нет сети — последний известный выбор */}
    current = name == 'osm'
        ? MapProviderKind.osm
        : name == 'google' && googleBuilt ? MapProviderKind.google : MapProviderKind.yandex;
    MapService.api = api;
  }
}

class MapPoint {
  final double lat, lng;
  const MapPoint(this.lat, this.lng);
}

MapPoint toPoint(double lat, double lng) => MapPoint(lat, lng);

class RouteInfo {
  final List<MapPoint> points;
  final int distanceM;
  final int durationS;
  /// Манёвры для водителя (только OSM и только по запросу steps: true).
  final List<RouteStep> steps;
  const RouteInfo(this.points, this.distanceM, this.durationS, [this.steps = const []]);
}

/// Манёвр OSRM: тип (turn, roundabout, arrive…), направление (left, right…), улица, длина участка.
class RouteStep {
  final String type;
  final String? modifier;
  final int? exit;
  final String? name;
  final int distanceM;
  final MapPoint at;
  const RouteStep(this.type, this.modifier, this.exit, this.name, this.distanceM, this.at);

  factory RouteStep.fromJson(Map<String, dynamic> j) => RouteStep(
        j['type'] as String? ?? 'continue',
        j['modifier'] as String?,
        (j['exit'] as num?)?.toInt(),
        j['name'] as String?,
        (j['distanceM'] as num?)?.round() ?? 0,
        MapPoint((j['lat'] as num?)?.toDouble() ?? 0, (j['lng'] as num?)?.toDouble() ?? 0),
      );

  /// Подпись манёвра на языке интерфейса: «Направо на Мустакиллик», «Круговое движение, 2-й съезд».
  String get label {
    final dir = switch (modifier) {
      'left' => t('Налево'), 'right' => t('Направо'),
      'slight left' => t('Плавно налево'), 'slight right' => t('Плавно направо'),
      'sharp left' => t('Резко налево'), 'sharp right' => t('Резко направо'),
      'uturn' => t('Разворот'), _ => t('Прямо'),
    };
    final base = switch (type) {
      'arrive' => t('Вы на месте'),
      'roundabout' || 'rotary' => exit != null ? t('Круговое движение, {n}-й съезд', {'n': exit}) : t('Круговое движение'),
      'depart' => t('Начните движение'),
      _ => dir,
    };
    return name != null && name!.isNotEmpty && type != 'arrive' ? '$base — $name' : base;
  }

  IconData get icon => switch (modifier) {
        'left' || 'sharp left' => Icons.turn_left,
        'right' || 'sharp right' => Icons.turn_right,
        'slight left' => Icons.turn_slight_left,
        'slight right' => Icons.turn_slight_right,
        'uturn' => Icons.u_turn_left,
        _ => type == 'roundabout' || type == 'rotary' ? Icons.roundabout_left : type == 'arrive' ? Icons.flag : Icons.straight,
      };
}

class AddressSuggestion {
  final String title;
  final String? subtitle;
  final String searchText;
  final MapPoint? center;
  final String? placeId; // Google: координаты запрашиваются при выборе
  const AddressSuggestion(this.title, this.subtitle, this.searchText, this.center, {this.placeId});
}

// ---------------------------------------------------------------- объекты карты
sealed class MapItem {
  final String id;
  const MapItem(this.id);
}

class MapPin extends MapItem {
  final double lat, lng, scale;
  final String asset;
  const MapPin(super.id, this.lat, this.lng, this.asset, {this.scale = 0.6});
}

class MapCar extends MapItem {
  final double lat, lng, heading;
  final String asset;
  const MapCar(super.id, this.lat, this.lng, this.heading, this.asset);
}

class MapLine extends MapItem {
  final List<MapPoint> points;
  final Color color;
  const MapLine(super.id, this.points, {this.color = const Color(0xFF21201F)});
}

/// Фабрика объектов карты (имена сохранены — экраны не менялись).
class MapObjects {
  static MapItem pin(String id, double lat, double lng, String asset, {double scale = 0.6}) => MapPin(id, lat, lng, asset, scale: scale);
  static MapItem car(String id, double lat, double lng, double heading, String asset) => MapCar(id, lat, lng, heading, asset);
  static MapItem route(String id, List<MapPoint> points, {Color color = const Color(0xFF21201F)}) => MapLine(id, points, color: color);
}

// ---------------------------------------------------------------- управление камерой
abstract class TaxiMapController {
  Future<void> moveTo(double lat, double lng, {double zoom = 16, bool animate = true});
  Future<void> fit(List<MapPoint> pts);
}

({double minLat, double maxLat, double minLng, double maxLng}) _bounds(List<MapPoint> pts) {
  double minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
  for (final p in pts) {
    minLat = min(minLat, p.lat); maxLat = max(maxLat, p.lat);
    minLng = min(minLng, p.lng); maxLng = max(maxLng, p.lng);
  }
  return (minLat: minLat, maxLat: maxLat, minLng: minLng, maxLng: maxLng);
}

class _YandexCtl implements TaxiMapController {
  final y.YandexMapController c;
  _YandexCtl(this.c);
  @override
  Future<void> moveTo(double lat, double lng, {double zoom = 16, bool animate = true}) => c.moveCamera(
        y.CameraUpdate.newCameraPosition(y.CameraPosition(target: y.Point(latitude: lat, longitude: lng), zoom: zoom)),
        animation: animate ? const y.MapAnimation(type: y.MapAnimationType.smooth, duration: 0.4) : null,
      );
  @override
  Future<void> fit(List<MapPoint> pts) async {
    if (pts.isEmpty) return;
    if (pts.length == 1) return moveTo(pts.first.lat, pts.first.lng);
    final b = _bounds(pts);
    const pad = 0.004;
    await c.moveCamera(
      y.CameraUpdate.newGeometry(y.Geometry.fromBoundingBox(y.BoundingBox(
        southWest: y.Point(latitude: b.minLat - pad, longitude: b.minLng - pad),
        northEast: y.Point(latitude: b.maxLat + pad, longitude: b.maxLng + pad),
      ))),
      animation: const y.MapAnimation(type: y.MapAnimationType.smooth, duration: 0.5),
    );
  }
}

class _GoogleCtl implements TaxiMapController {
  final g.GoogleMapController c;
  final void Function() onProgrammatic; // движение камеры не от пальца пользователя
  _GoogleCtl(this.c, this.onProgrammatic);
  @override
  Future<void> moveTo(double lat, double lng, {double zoom = 16, bool animate = true}) {
    onProgrammatic();
    final u = g.CameraUpdate.newCameraPosition(g.CameraPosition(target: g.LatLng(lat, lng), zoom: zoom));
    return animate ? c.animateCamera(u) : c.moveCamera(u);
  }
  @override
  Future<void> fit(List<MapPoint> pts) async {
    if (pts.isEmpty) return;
    if (pts.length == 1) return moveTo(pts.first.lat, pts.first.lng);
    final b = _bounds(pts);
    onProgrammatic();
    await c.animateCamera(g.CameraUpdate.newLatLngBounds(
      g.LatLngBounds(southwest: g.LatLng(b.minLat, b.minLng), northeast: g.LatLng(b.maxLat, b.maxLng)), 70));
  }
}

// ---------------------------------------------------------------- виджет карты
typedef CameraChanged = void Function(double lat, double lng, bool finished, bool byUser);

class TaxiMap extends StatelessWidget {
  final List<MapItem> items;
  final void Function(TaxiMapController c) onCreated;
  final CameraChanged? onCameraChanged;
  final bool nightMode;
  const TaxiMap({super.key, required this.items, required this.onCreated, this.onCameraChanged, this.nightMode = false});

  /// Только для тестов-скриншотов: подменяет карту статичным фоном (в тестах нет сети и платформенных видов).
  @visibleForTesting
  static Widget Function(bool nightMode)? debugBackground;

  @override
  Widget build(BuildContext context) => debugBackground != null
      ? debugBackground!(nightMode)
      : MapProviderConfig.isOsm
      ? _OsmTaxiMap(items: items, onCreated: onCreated, onCameraChanged: onCameraChanged, nightMode: nightMode)
      : MapProviderConfig.isGoogle
          ? _GoogleTaxiMap(items: items, onCreated: onCreated, onCameraChanged: onCameraChanged, nightMode: nightMode)
          : _yandex();

  Widget _yandex() => y.YandexMap(
        nightModeEnabled: nightMode,
        onMapCreated: (c) => onCreated(_YandexCtl(c)),
        mapObjects: items.map(_toYandex).toList(),
        onCameraPositionChanged: onCameraChanged == null
            ? null
            : (pos, reason, finished) =>
                onCameraChanged!(pos.target.latitude, pos.target.longitude, finished, reason == y.CameraUpdateReason.gestures),
      );

  static y.MapObject _toYandex(MapItem i) => (switch (i) {
        MapPin p => y.PlacemarkMapObject(
            mapId: y.MapObjectId(p.id),
            point: y.Point(latitude: p.lat, longitude: p.lng),
            opacity: 1,
            icon: y.PlacemarkIcon.single(y.PlacemarkIconStyle(
              image: y.BitmapDescriptor.fromAssetImage(p.asset), scale: p.scale, anchor: const Offset(0.5, 1))),
          ),
        MapCar c => y.PlacemarkMapObject(
            mapId: y.MapObjectId(c.id),
            point: y.Point(latitude: c.lat, longitude: c.lng),
            opacity: 1,
            direction: c.heading,
            icon: y.PlacemarkIcon.single(y.PlacemarkIconStyle(
              image: y.BitmapDescriptor.fromAssetImage(c.asset), scale: 0.5, rotationType: y.RotationType.rotate)),
          ),
        MapLine l => y.PolylineMapObject(
            mapId: y.MapObjectId(l.id),
            polyline: y.Polyline(points: l.points.map((p) => y.Point(latitude: p.lat, longitude: p.lng)).toList()),
            strokeColor: l.color,
            strokeWidth: 4.5,
            outlineColor: Colors.white,
            outlineWidth: 1.5,
          ),
      }) as y.MapObject; // ветки — разные MapObject<T>, общий тип Dart выводит как Object
}

// ---------------------------------------------------------------- OpenStreetMap (flutter_map)
class _OsmCtl implements TaxiMapController {
  final o.MapController c;
  _OsmCtl(this.c);
  @override
  Future<void> moveTo(double lat, double lng, {double zoom = 16, bool animate = true}) async => c.move(ll.LatLng(lat, lng), zoom);
  @override
  Future<void> fit(List<MapPoint> pts) async {
    if (pts.isEmpty) return;
    if (pts.length == 1) return moveTo(pts.first.lat, pts.first.lng);
    final b = _bounds(pts);
    c.fitCamera(o.CameraFit.bounds(
      bounds: o.LatLngBounds(ll.LatLng(b.minLat, b.minLng), ll.LatLng(b.maxLat, b.maxLng)),
      padding: const EdgeInsets.fromLTRB(60, 80, 60, 300), // снизу — шторка с формой заказа
    ));
  }
}

class _OsmTaxiMap extends StatefulWidget {
  final List<MapItem> items;
  final void Function(TaxiMapController c) onCreated;
  final CameraChanged? onCameraChanged;
  final bool nightMode;
  const _OsmTaxiMap({required this.items, required this.onCreated, this.onCameraChanged, this.nightMode = false});
  @override
  State<_OsmTaxiMap> createState() => _OsmTaxiMapState();
}

class _OsmTaxiMapState extends State<_OsmTaxiMap> {
  final _c = o.MapController();
  vt.Style? _style;
  String? _styleUrl;
  bool _fallback = false; // своих карт на сервере нет — временная растровая подложка

  @override
  void initState() {
    super.initState();
    _loadStyle();
  }

  @override
  void didUpdateWidget(covariant _OsmTaxiMap old) {
    super.didUpdateWidget(old);
    if (old.nightMode != widget.nightMode) _loadStyle();
  }

  /// Стиль своих векторных плиток (светлый/тёмный, подписи RU/UZ). Пока он грузится, карта пустая, но
  /// маркеры и маршрут уже видны; публичные плитки OSM не используются (правила OSMF и Принцип I).
  Future<void> _loadStyle() async {
    final url = MapProviderConfig.styleUrl(dark: widget.nightMode);
    if (url == null) {
      // вызывается и из initState — поэтому состояние меняем после кадра
      if (!_fallback) WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) setState(() => _fallback = true); });
      return;
    }
    if (url == _styleUrl) return;
    _styleUrl = url;
    try {
      final style = await vt.StyleReader(uri: url).read();
      if (!mounted || _styleUrl != url) return style.dispose();
      final old = _style;
      setState(() { _style = style; _fallback = false; });
      old?.dispose();
    } catch (e) {
      debugPrint('Стиль карты не загрузился: $e');
      _styleUrl = null; // повторная попытка при следующем изменении
      if (mounted) setState(() => _fallback = true);
    }
  }

  @override
  void dispose() {
    _style?.dispose();
    super.dispose();
  }

  static bool _byUser(o.MapEvent e) =>
      e.source != o.MapEventSource.mapController && e.source != o.MapEventSource.fitCamera && e.source != o.MapEventSource.nonRotatedSizeChange;

  void _onEvent(o.MapEvent e) {
    final cb = widget.onCameraChanged;
    if (cb == null) return;
    final t = e.camera.center;
    final finished = e is o.MapEventMoveEnd || e is o.MapEventFlingAnimationEnd || e is o.MapEventFlingAnimationNotStarted ||
        e is o.MapEventDoubleTapZoomEnd || e is o.MapEventRotateEnd || e is o.MapEventScrollWheelZoom ||
        (e is o.MapEventMove && !_byUser(e)); // программный сдвиг камеры — мгновенный
    cb(t.latitude, t.longitude, finished, _byUser(e));
  }

  o.Marker _marker(MapItem i) => switch (i) {
        MapPin p => o.Marker(
            point: ll.LatLng(p.lat, p.lng),
            width: 56 * p.scale, height: 75 * p.scale,
            alignment: Alignment.topCenter, // низ значка — в точке
            child: Image.asset(p.asset, fit: BoxFit.contain),
          ),
        MapCar c => o.Marker(
            point: ll.LatLng(c.lat, c.lng),
            width: 22, height: 40,
            child: Transform.rotate(angle: c.heading * pi / 180, child: Image.asset(c.asset, fit: BoxFit.contain)),
          ),
        MapLine _ => throw StateError('линия — не маркер'),
      };

  @override
  Widget build(BuildContext context) {
    final lines = widget.items.whereType<MapLine>().toList();
    final marks = widget.items.where((i) => i is! MapLine).map(_marker).toList();
    return o.FlutterMap(
      mapController: _c,
      options: o.MapOptions(
        initialCenter: ll.LatLng(AppConfig.defaultLat, AppConfig.defaultLng),
        initialZoom: 13,
        minZoom: 4, maxZoom: 19,
        interactionOptions: const o.InteractionOptions(flags: o.InteractiveFlag.all & ~o.InteractiveFlag.rotate),
        onMapReady: () => widget.onCreated(_OsmCtl(_c)),
        onMapEvent: _onEvent,
      ),
      children: [
        if (_style == null && _fallback && MapProviderConfig.fallbackTilesUrl.isNotEmpty)
          o.TileLayer(
            urlTemplate: MapProviderConfig.fallbackTilesUrl,
            userAgentPackageName: 'uz.taxipark.supertaxi',
            maxZoom: 19,
            tileBuilder: widget.nightMode ? o.darkModeTileBuilder : null,
          ),
        if (_style != null)
          vt.VectorTileLayer(
            theme: _style!.theme,
            tileProviders: _style!.providers,
            rasterSources: _style!.rasterSources,
            sprites: _style!.sprites,
            glyphs: _style!.glyphs,
          ),
        if (lines.isNotEmpty)
          o.PolylineLayer(polylines: [
            for (final l in lines)
              o.Polyline(
                points: l.points.map((p) => ll.LatLng(p.lat, p.lng)).toList(),
                color: l.color, strokeWidth: 4.5, borderColor: Colors.white, borderStrokeWidth: 1.5,
              ),
          ]),
        o.MarkerLayer(markers: marks),
        o.SimpleAttributionWidget(source: Text(_style == null && _fallback ? '© OpenStreetMap' : 'Protomaps · © OpenStreetMap')),
      ],
    );
  }
}

class _GoogleTaxiMap extends StatefulWidget {
  final List<MapItem> items;
  final void Function(TaxiMapController c) onCreated;
  final CameraChanged? onCameraChanged;
  final bool nightMode;
  const _GoogleTaxiMap({required this.items, required this.onCreated, this.onCameraChanged, required this.nightMode});
  @override
  State<_GoogleTaxiMap> createState() => _GoogleTaxiMapState();
}

class _GoogleTaxiMapState extends State<_GoogleTaxiMap> {
  static final Map<String, g.BitmapDescriptor> _icons = {};
  g.CameraPosition? _last;
  DateTime _programmaticUntil = DateTime(2000);

  Future<g.BitmapDescriptor> _icon(String asset, double width) async {
    final k = '$asset@$width';
    return _icons[k] ??= await g.BitmapDescriptor.asset(const ImageConfiguration(), asset, width: width);
  }

  @override
  void initState() {
    super.initState();
    _preload();
  }

  @override
  void didUpdateWidget(covariant _GoogleTaxiMap old) {
    super.didUpdateWidget(old);
    _preload();
  }

  /// Иконки грузятся асинхронно; до загрузки — стандартный маркер, затем перерисовка.
  void _preload() {
    for (final i in widget.items) {
      final (asset, w) = switch (i) { MapPin p => (p.asset, 60 * p.scale), MapCar c => (c.asset, 40.0), _ => ('', 0.0) };
      if (asset.isEmpty || _icons.containsKey('$asset@$w')) continue;
      _icon(asset, w).then((_) { if (mounted) setState(() {}); }).catchError((_) {/* нет картинки — стандартный маркер */});
    }
  }

  @override
  Widget build(BuildContext context) {
    final markers = <g.Marker>{};
    final lines = <g.Polyline>{};
    for (final i in widget.items) {
      switch (i) {
        case MapPin p:
          markers.add(g.Marker(markerId: g.MarkerId(p.id), position: g.LatLng(p.lat, p.lng), anchor: const Offset(0.5, 1),
              icon: _icons['${p.asset}@${60 * p.scale}'] ?? g.BitmapDescriptor.defaultMarker));
        case MapCar c:
          markers.add(g.Marker(markerId: g.MarkerId(c.id), position: g.LatLng(c.lat, c.lng), anchor: const Offset(0.5, 0.5),
              rotation: c.heading, flat: true, zIndex: 2, icon: _icons['${c.asset}@40.0'] ?? g.BitmapDescriptor.defaultMarker));
        case MapLine l:
          lines.add(g.Polyline(polylineId: g.PolylineId(l.id), points: l.points.map((p) => g.LatLng(p.lat, p.lng)).toList(),
              color: l.color, width: 5, jointType: g.JointType.round, startCap: g.Cap.roundCap, endCap: g.Cap.roundCap));
      }
    }
    return g.GoogleMap(
      initialCameraPosition: const g.CameraPosition(target: g.LatLng(AppConfig.defaultLat, AppConfig.defaultLng), zoom: 14),
      markers: markers,
      polylines: lines,
      style: widget.nightMode ? _nightStyle : null,
      myLocationButtonEnabled: false,
      zoomControlsEnabled: false,
      compassEnabled: false,
      mapToolbarEnabled: false,
      trafficEnabled: true,
      buildingsEnabled: true,
      onMapCreated: (c) => widget.onCreated(_GoogleCtl(c, () => _programmaticUntil = DateTime.now().add(const Duration(milliseconds: 1200)))),
      onCameraMoveStarted: () {
        final p = _last;
        if (p != null) widget.onCameraChanged?.call(p.target.latitude, p.target.longitude, false, DateTime.now().isAfter(_programmaticUntil));
      },
      onCameraMove: (p) => _last = p,
      onCameraIdle: () {
        final p = _last;
        if (p != null) widget.onCameraChanged?.call(p.target.latitude, p.target.longitude, true, DateTime.now().isAfter(_programmaticUntil));
      },
    );
  }
}

const _nightStyle = '[{"elementType":"geometry","stylers":[{"color":"#242f3e"}]},'
    '{"elementType":"labels.text.fill","stylers":[{"color":"#a0a8b4"}]},'
    '{"elementType":"labels.text.stroke","stylers":[{"color":"#242f3e"}]},'
    '{"featureType":"road","elementType":"geometry","stylers":[{"color":"#38414e"}]},'
    '{"featureType":"road.highway","elementType":"geometry","stylers":[{"color":"#746855"}]},'
    '{"featureType":"water","elementType":"geometry","stylers":[{"color":"#17263c"}]},'
    '{"featureType":"poi","stylers":[{"visibility":"off"}]}]';

// ---------------------------------------------------------------- поиск, геокодер, маршруты
class MapService {
  static Api? api;
  static String? _session; // Google: одна сессия подсказок = одна оплачиваемая сессия до выбора адреса

  static final _box = y.BoundingBox(
    southWest: y.Point(latitude: AppConfig.searchBoxSw[0], longitude: AppConfig.searchBoxSw[1]),
    northEast: y.Point(latitude: AppConfig.searchBoxNe[0], longitude: AppConfig.searchBoxNe[1]),
  );

  static String _newSession() {
    final r = Random.secure();
    return List.generate(24, (_) => r.nextInt(16).toRadixString(16)).join();
  }

  /// Обратное геокодирование: адрес по точке центра карты.
  static Future<String?> addressAt(double lat, double lng) async {
    if (MapProviderConfig.isOsm) {
      try {
        return (await api!.get('/geo/osm/reverse', {'lat': lat, 'lng': lng}))['address'];
      } catch (_) {
        return null;
      }
    }
    if (MapProviderConfig.isGoogle) {
      try {
        return (await api!.get('/geo/reverse', {'lat': lat, 'lng': lng}))['address'];
      } catch (_) {
        return null;
      }
    }
    try {
      final (_, future) = await y.YandexSearch.searchByPoint(
        point: y.Point(latitude: lat, longitude: lng),
        zoom: 17,
        searchOptions: const y.SearchOptions(searchType: y.SearchType.geo, resultPageSize: 1),
      );
      final res = await future;
      return res.items?.firstOrNull?.name; // «улица Бахоуддина Накшбанда, 25»
    } catch (_) {
      return null;
    }
  }

  /// Подсказки при вводе адреса (в пределах области).
  static Future<List<AddressSuggestion>> suggest(String text, {MapPoint? user}) async {
    if (text.trim().length < 2) return [];
    if (MapProviderConfig.isOsm) {
      try {
        final r = await api!.get('/geo/osm/suggest', {'q': text});
        return (r as List)
            .map((i) => AddressSuggestion(i['title'] ?? '', i['subtitle'], i['title'] ?? '',
                MapPoint((i['lat'] as num).toDouble(), (i['lng'] as num).toDouble())))
            .toList();
      } catch (_) {
        return [];
      }
    }
    if (MapProviderConfig.isGoogle) {
      try {
        _session ??= _newSession();
        final r = await api!.get('/geo/suggest', {
          'q': text, 'session': _session,
          if (user != null) 'lat': user.lat,
          if (user != null) 'lng': user.lng,
        });
        return (r as List)
            .map((i) => AddressSuggestion(i['title'] ?? '', i['subtitle'], i['title'] ?? '', null, placeId: i['placeId']))
            .toList();
      } catch (_) {
        return [];
      }
    }
    try {
      final (_, future) = await y.YandexSuggest.getSuggestions(
        text: text,
        boundingBox: _box,
        suggestOptions: y.SuggestOptions(
          suggestType: y.SuggestType.geo, suggestWords: true,
          userPosition: user == null ? null : y.Point(latitude: user.lat, longitude: user.lng)),
      );
      final res = await future;
      return (res.items ?? [])
          .map((i) => AddressSuggestion(i.title, i.subtitle, i.searchText,
              i.center == null ? null : MapPoint(i.center!.latitude, i.center!.longitude)))
          .toList();
    } catch (_) {
      return [];
    }
  }

  /// Координаты выбранной подсказки.
  static Future<GeoPoint?> resolve(AddressSuggestion s) async {
    if (s.center != null) return GeoPoint(s.title, s.center!.lat, s.center!.lng);
    if (MapProviderConfig.isGoogle && s.placeId != null) {
      try {
        final r = await api!.get('/geo/place/${s.placeId}', {if (_session != null) 'session': _session});
        _session = null; // сессия завершена выбором адреса
        return GeoPoint(s.title, (r['lat'] as num).toDouble(), (r['lng'] as num).toDouble());
      } catch (_) {
        return null;
      }
    }
    try {
      final (_, future) = await y.YandexSearch.searchByText(
        searchText: s.searchText,
        geometry: y.Geometry.fromBoundingBox(_box),
        searchOptions: const y.SearchOptions(searchType: y.SearchType.geo, resultPageSize: 1),
      );
      final res = await future;
      final p = res.items?.firstOrNull?.geometry.firstOrNull?.point;
      if (p == null) return null;
      return GeoPoint(s.title, p.latitude, p.longitude);
    } catch (_) {
      return null;
    }
  }

  /// Автомобильный маршрут: геометрия, длина, время.
  /// [steps] — пошаговые подсказки манёвров (только OSM; экран заказа водителя).
  static Future<RouteInfo?> drivingRoute(List<MapPoint> waypoints, {bool steps = false}) async {
    if (waypoints.length < 2) return null;
    if (MapProviderConfig.isGoogle || MapProviderConfig.isOsm) {
      try {
        final r = await api!.post(MapProviderConfig.isOsm ? '/geo/osm/route' : '/geo/route', {
          'points': waypoints.map((p) => {'lat': p.lat, 'lng': p.lng}).toList(),
          if (steps && MapProviderConfig.isOsm) 'steps': true,
        });
        if (r == null) return null;
        return RouteInfo(
          (r['points'] as List).map((p) => MapPoint((p['lat'] as num).toDouble(), (p['lng'] as num).toDouble())).toList(),
          (r['distanceM'] as num).round(),
          (r['durationS'] as num).round(),
          [for (final st in (r['steps'] as List? ?? const [])) RouteStep.fromJson(Map<String, dynamic>.from(st as Map))],
        );
      } catch (_) {
        return null;
      }
    }
    try {
      final (_, future) = await y.YandexDriving.requestRoutes(
        points: [
          for (var i = 0; i < waypoints.length; i++)
            y.RequestPoint(
              point: y.Point(latitude: waypoints[i].lat, longitude: waypoints[i].lng),
              requestPointType: i == 0 || i == waypoints.length - 1 ? y.RequestPointType.wayPoint : y.RequestPointType.viaPoint,
            ),
        ],
        drivingOptions: const y.DrivingOptions(initialAzimuth: 0, routesCount: 1),
      );
      final res = await future;
      final route = res.routes?.firstOrNull;
      if (route == null) return null;
      return RouteInfo(
        route.geometry.points.map((p) => MapPoint(p.latitude, p.longitude)).toList(),
        route.metadata.weight.distance.value?.round() ?? 0,
        route.metadata.weight.timeWithTraffic.value?.round() ?? 0,
      );
    } catch (_) {
      return null;
    }
  }

  static Future<void> moveTo(TaxiMapController c, double lat, double lng, {double zoom = 16, bool animate = true}) =>
      c.moveTo(lat, lng, zoom: zoom, animate: animate);

  /// Показать на экране все точки (A, B, машину) с отступами.
  static Future<void> fit(TaxiMapController c, List<MapPoint> pts) => c.fit(pts);
}
