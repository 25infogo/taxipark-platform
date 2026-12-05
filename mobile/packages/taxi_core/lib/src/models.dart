import 'i18n.dart';
// Модели данных, соответствующие ответам backend.

double _d(dynamic v) => v == null ? 0 : (v as num).toDouble();
int _i(dynamic v) => v == null ? 0 : (v as num).toInt();
DateTime? _dt(dynamic v) => v == null ? null : DateTime.parse(v as String).toLocal();

class GeoPoint {
  final String address;
  final double lat;
  final double lng;
  const GeoPoint(this.address, this.lat, this.lng);
  Map<String, dynamic> toJson() => {'address': address, 'lat': lat, 'lng': lng};
}

enum OrderStatus { SCHEDULED, SEARCHING, ASSIGNED, ARRIVED, IN_PROGRESS, COMPLETED, CANCELLED, NO_DRIVERS }

OrderStatus parseStatus(String s) => OrderStatus.values.firstWhere((e) => e.name == s, orElse: () => OrderStatus.CANCELLED);

extension OrderStatusX on OrderStatus {
  bool get isActive => const [OrderStatus.SEARCHING, OrderStatus.ASSIGNED, OrderStatus.ARRIVED, OrderStatus.IN_PROGRESS].contains(this);
  String get title => switch (this) {
        OrderStatus.SCHEDULED => t('Предзаказ'),
        OrderStatus.SEARCHING => t('Ищем машину'),
        OrderStatus.ASSIGNED => t('Водитель едет к вам'),
        OrderStatus.ARRIVED => t('Водитель на месте'),
        OrderStatus.IN_PROGRESS => t('В пути'),
        OrderStatus.COMPLETED => t('Поездка завершена'),
        OrderStatus.CANCELLED => t('Заказ отменён'),
        OrderStatus.NO_DRIVERS => t('Машина не найдена'),
      };
}

class Car {
  final String brand, model, color, plate;
  Car.fromJson(Map<String, dynamic> j)
      : brand = j['brand'] ?? '',
        model = j['model'] ?? '',
        color = j['color'] ?? '',
        plate = j['plate'] ?? '';
  String get title => '$color $brand $model';
}

class DriverInfo {
  final String id;
  final String? name, phone;
  final double rating;
  final double? lat, lng;
  final Car? car;
  DriverInfo.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        name = j['name'],
        phone = j['phone'],
        rating = _d(j['rating']),
        lat = j['lat'] == null ? null : _d(j['lat']),
        lng = j['lng'] == null ? null : _d(j['lng']),
        car = j['car'] == null || j['car']['plate'] == null ? null : Car.fromJson(j['car']);
}

class Order {
  final String id;
  final int number;
  final OrderStatus status;
  final String clientId;
  final String? driverId;
  final String fromAddress;
  final double fromLat, fromLng;
  final String? toAddress;
  final double? toLat, toLng;
  final String? comment, entrance;
  final int estDistanceM, estDurationS, estimatedPrice;
  final double surge;
  final int? finalPrice, toPay, commission;
  /// Цена с надбавками водителя (багаж и т. п.), пока поездка не завершена.
  final int? priceNow;
  final int discount, bonusUsed, waitPaidMin, tips;
  final String paymentMethod, paymentStatus;
  final String tariffName;
  final int freeWaitMin, waitPerMin;
  final DateTime? createdAt, scheduledAt, assignedAt, arrivedAt, startedAt, completedAt;
  final int? clientRating, driverRating;
  final String? clientName, clientPhone;
  final double clientRatingValue;
  final DriverInfo? driver;
  final String? shareToken, passengerName, passengerPhone;
  final bool chained;

  Order.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        number = _i(j['number']),
        status = parseStatus(j['status']),
        clientId = j['clientId'],
        driverId = j['driverId'],
        fromAddress = j['fromAddress'] ?? '',
        fromLat = _d(j['fromLat']),
        fromLng = _d(j['fromLng']),
        toAddress = j['toAddress'],
        toLat = j['toLat'] == null ? null : _d(j['toLat']),
        toLng = j['toLng'] == null ? null : _d(j['toLng']),
        comment = j['comment'],
        entrance = j['entrance'],
        estDistanceM = _i(j['estDistanceM']),
        estDurationS = _i(j['estDurationS']),
        estimatedPrice = _i(j['estimatedPrice']),
        surge = _d(j['surge'] ?? 1),
        finalPrice = j['finalPrice'] == null ? null : _i(j['finalPrice']),
        priceNow = j['priceNow'] == null ? null : _i(j['priceNow']),
        toPay = j['toPay'] == null ? null : _i(j['toPay']),
        commission = j['commission'] == null ? null : _i(j['commission']),
        discount = _i(j['discount']),
        bonusUsed = _i(j['bonusUsed']),
        waitPaidMin = _i(j['waitPaidMin']),
        tips = _i(j['tips']),
        paymentMethod = j['paymentMethod'] ?? 'CASH',
        paymentStatus = j['paymentStatus'] ?? 'NOT_REQUIRED',
        tariffName = (j['tariff'] is Map) ? j['tariff']['name'] ?? '' : (j['tariff'] ?? ''),
        freeWaitMin = (j['tariff'] is Map) ? _i(j['tariff']['freeWaitMin']) : 3,
        waitPerMin = (j['tariff'] is Map) ? _i(j['tariff']['waitPerMin']) : 0,
        createdAt = _dt(j['createdAt']),
        scheduledAt = _dt(j['scheduledAt']),
        assignedAt = _dt(j['assignedAt']),
        arrivedAt = _dt(j['arrivedAt']),
        startedAt = _dt(j['startedAt']),
        completedAt = _dt(j['completedAt']),
        clientRating = j['clientRating'],
        driverRating = j['driverRating'],
        clientName = j['client']?['name'],
        clientPhone = j['client']?['phone'],
        clientRatingValue = _d(j['client']?['rating'] ?? 5),
        driver = j['driver'] == null ? null : DriverInfo.fromJson(j['driver']),
        shareToken = j['shareToken'],
        passengerName = j['passengerName'],
        passengerPhone = j['passengerPhone'],
        chained = j['chained'] == true;

  int get displayPrice => toPay ?? finalPrice ?? estimatedPrice;
  bool get isCash => paymentMethod == 'CASH';
  bool get needsPayment => !isCash && paymentStatus == 'PENDING' && (toPay ?? 0) > 0;
}

/// Тариф с рассчитанной ценой для экрана заказа.
class TariffQuote {
  final String tariffId, carClass, name;
  final String? description;
  final int price, priceWithDiscount, discount;
  final int? etaMin;
  final bool byMeter;
  /// SuperTaxi: разбивка цены (режим ценовых зон): цена зоны + км за пределами зоны.
  final PriceBreakdown? breakdown;
  TariffQuote.fromJson(Map<String, dynamic> j)
      : tariffId = j['tariffId'],
        carClass = j['carClass'],
        name = j['name'],
        description = j['description'],
        price = _i(j['price']),
        priceWithDiscount = _i(j['priceWithDiscount']),
        discount = _i(j['discount']),
        etaMin = j['etaMin'] == null ? null : _i(j['etaMin']),
        byMeter = j['byMeter'] == true,
        breakdown = j['breakdown'] is Map ? PriceBreakdown.fromJson(Map<String, dynamic>.from(j['breakdown'])) : null;
}

/// Разбивка цены (SuperTaxi 001): mode ZONE — фиксированная цена зоны + доплата за км вне зоны.
class PriceBreakdown {
  final String mode;
  final String? zoneName;
  final int zoneFare, outsideAmount;
  final double outsideKm, nightCoef;
  PriceBreakdown.fromJson(Map<String, dynamic> j)
      : mode = j['mode'] ?? 'METER',
        zoneName = j['zoneName'],
        zoneFare = _i(j['zoneFare'] ?? 0),
        outsideAmount = _i(j['outsideAmount'] ?? 0),
        outsideKm = _d(j['outsideKm'] ?? 0),
        nightCoef = _d(j['nightCoef'] ?? 1);
  bool get isZone => mode == 'ZONE';
}

class Estimate {
  final int distanceM, durationS;
  final double surge;
  final List<TariffQuote> tariffs;
  Estimate.fromJson(Map<String, dynamic> j)
      : distanceM = _i(j['distanceM']),
        durationS = _i(j['durationS']),
        surge = _d(j['surge']),
        tariffs = (j['tariffs'] as List).map((e) => TariffQuote.fromJson(e)).toList();
}

/// Предложение заказа водителю.
class Offer {
  final String offerId;
  final DateTime expiresAt;
  final int timeoutSec;
  final String orderId, fromAddress, tariff, paymentMethod;
  final String? toAddress, comment;
  final double fromLat, fromLng;
  final double? toLat, toLng;
  final int price, pickupDistanceM, estDistanceM;
  final double surge, clientRating;
  final bool chain;
  Offer.fromJson(Map<String, dynamic> j)
      : offerId = j['offerId'],
        expiresAt = DateTime.parse(j['expiresAt']).toLocal(),
        timeoutSec = _i(j['timeoutSec'] ?? 15),
        orderId = j['order']['id'],
        fromAddress = j['order']['fromAddress'],
        toAddress = j['order']['toAddress'],
        comment = j['order']['comment'],
        tariff = j['order']['tariff'] ?? '',
        paymentMethod = j['order']['paymentMethod'] ?? 'CASH',
        fromLat = _d(j['order']['fromLat']),
        fromLng = _d(j['order']['fromLng']),
        toLat = j['order']['toLat'] == null ? null : _d(j['order']['toLat']),
        toLng = j['order']['toLng'] == null ? null : _d(j['order']['toLng']),
        price = _i(j['order']['price']),
        pickupDistanceM = _i(j['order']['pickupDistanceM']),
        estDistanceM = _i(j['order']['estDistanceM']),
        surge = _d(j['order']['surge'] ?? 1),
        clientRating = _d(j['order']['clientRating'] ?? 5),
        chain = j['chain'] == true;
}

class ChatMessage {
  final String id, orderId, senderId, text;
  final DateTime createdAt;
  ChatMessage.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        orderId = j['orderId'],
        senderId = j['senderId'],
        text = j['text'],
        createdAt = DateTime.parse(j['createdAt']).toLocal();
}

class SavedAddress {
  final String id, title, address;
  final double lat, lng;
  SavedAddress.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        title = j['title'],
        address = j['address'],
        lat = _d(j['lat']),
        lng = _d(j['lng']);
  GeoPoint get point => GeoPoint(address, lat, lng);
}

/// Заказ в эфире (водитель выбирает сам).
class AirOrder {
  final String id, fromAddress, tariff, paymentMethod;
  final String? toAddress, comment;
  final int price, pickupDistanceM, estDistanceM, waitingSec;
  final double surge, clientRating;
  AirOrder.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        fromAddress = j['fromAddress'] ?? '',
        toAddress = j['toAddress'],
        comment = j['comment'],
        tariff = j['tariff'] ?? '',
        paymentMethod = j['paymentMethod'] ?? 'CASH',
        price = _i(j['price']),
        pickupDistanceM = _i(j['pickupDistanceM']),
        estDistanceM = _i(j['estDistanceM']),
        waitingSec = _i(j['waitingSec']),
        surge = _d(j['surge'] ?? 1),
        clientRating = _d(j['clientRating'] ?? 5);
}

class PaymentCard {
  final String id, masked;
  final String? expire;
  final bool isDefault;
  PaymentCard.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        masked = j['masked'],
        expire = j['expire'],
        isDefault = j['isDefault'] == true;
}

class Ticket {
  final String id, kind, status, subject;
  final int number;
  final String? orderId;
  final bool unreadUser;
  final DateTime updatedAt;
  final List<TicketMessage> messages;
  Ticket.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        number = _i(j['number']),
        kind = j['kind'],
        status = j['status'],
        subject = j['subject'],
        orderId = j['orderId'],
        unreadUser = j['unreadUser'] == true,
        updatedAt = DateTime.parse(j['updatedAt']).toLocal(),
        messages = ((j['messages'] as List?) ?? []).map((m) => TicketMessage.fromJson(Map<String, dynamic>.from(m))).toList();
}

class TicketMessage {
  final String id, text;
  final bool fromStaff;
  final DateTime createdAt;
  TicketMessage.fromJson(Map<String, dynamic> j)
      : id = j['id'],
        text = j['text'],
        fromStaff = j['fromStaff'] == true,
        createdAt = DateTime.parse(j['createdAt']).toLocal();
}
