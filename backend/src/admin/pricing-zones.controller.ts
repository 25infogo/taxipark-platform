// SuperTaxi 001 (FR-022, FR-028, FR-029): ценовые зоны, тарифы зон (с версиями), тариф «Вне ценовых зон»,
// зона обслуживания и проверка покрытия. Изменения — только ADMIN, просмотр — и диспетчеру.
// Каждое изменение попадает в журнал аудита автоматически (StaffAuditInterceptor).
import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, Patch, Post } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min,
} from 'class-validator';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { Auth, CurrentUser, JwtUser } from '../common/auth';
import { DB, InjectDb } from '../common/infra';
import { inPolygon } from '../common/geo';
import { PricingService } from '../billing/billing.module';
import {
  carClassEnum, pricingZones, serviceZones, surchargeTypes, tariffs, tariffSurcharges, zoneTariffs, zoneTariffSurcharges, CarClass,
} from '../db/schema';
import { SurchargesService } from '../orders/surcharges.service';

type Poly = [number, number][];

/** Полигон: 3–500 вершин, координаты в пределах Земли, без самопересечений (иначе «внутри/снаружи» неоднозначно). */
export function validatePolygon(poly: unknown): Poly {
  if (!Array.isArray(poly) || poly.length < 3 || poly.length > 500) throw new BadRequestException('Полигон: от 3 до 500 точек');
  const p = poly as Poly;
  for (const v of p) {
    if (!Array.isArray(v) || v.length !== 2 || !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || Math.abs(v[0]) > 90 || Math.abs(v[1]) > 180) {
      throw new BadRequestException('Полигон: каждая точка — [широта, долгота]');
    }
  }
  const cross = (a: number[], b: number[], c: number[], d: number[]) => {
    const o = (p1: number[], p2: number[], p3: number[]) => Math.sign((p2[1] - p1[1]) * (p3[0] - p1[0]) - (p2[0] - p1[0]) * (p3[1] - p1[1]));
    return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b) && o(a, b, c) !== 0 && o(c, d, a) !== 0;
  };
  const n = p.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // соседние через замыкание
      if (cross(p[i], p[(i + 1) % n], p[j], p[(j + 1) % n])) throw new BadRequestException('Граница зоны пересекает сама себя — нарисуйте заново');
    }
  }
  return p;
}

class PricingZoneDto {
  @IsOptional() @IsString() @MaxLength(80) nameRu?: string;
  @IsOptional() @IsString() @MaxLength(80) nameUz?: string;
  @IsOptional() @IsArray() polygon?: Poly;
  @IsOptional() @IsInt() @Min(0) @Max(10000) priority?: number;
  @IsOptional() @IsBoolean() active?: boolean;
}
class ServiceZoneDto {
  @IsOptional() @IsString() @MaxLength(80) name?: string;
  @IsOptional() @IsArray() polygon?: Poly;
  @IsOptional() @IsBoolean() active?: boolean;
}
class ZoneTariffDto {
  /** null — тариф «Вне ценовых зон» */
  @IsOptional() @IsString() pricingZoneId?: string | null;
  @IsIn(carClassEnum.enumValues) carClass: CarClass;
  @IsInt() @Min(1000) @Max(10_000_000) zoneFare: number;
  @IsInt() @Min(0) @Max(1_000_000) outsidePerKm: number;
  @IsOptional() @IsNumber() @Min(1) @Max(3) nightCoef?: number;
}
class PreviewDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(10) @Type(() => Object) points: { lat: number; lng: number }[];
  @IsIn(carClassEnum.enumValues) carClass: CarClass;
}

@Controller('admin')
export class PricingZonesController {
  constructor(@InjectDb() private db: DB, private pricing: PricingService) {}

  // ------------------------------------------------ ценовые зоны
  @Get('pricing-zones') @Auth('ADMIN', 'DISPATCHER')
  list() { return this.db.select().from(pricingZones).orderBy(asc(pricingZones.priority), asc(pricingZones.createdAt)); }

  @Post('pricing-zones') @Auth('ADMIN')
  async create(@Body() dto: PricingZoneDto) {
    if (!dto.nameRu?.trim() || !dto.nameUz?.trim()) throw new BadRequestException('Укажите название зоны на русском и узбекском');
    const [z] = await this.db.insert(pricingZones).values({
      nameRu: dto.nameRu.trim(), nameUz: dto.nameUz.trim(), polygon: validatePolygon(dto.polygon), priority: dto.priority ?? 100,
    }).returning();
    this.pricing.invalidatePricingZones();
    return z;
  }

  @Patch('pricing-zones/:id') @Auth('ADMIN')
  async update(@Param('id') id: string, @Body() dto: PricingZoneDto) {
    const patch: Partial<typeof pricingZones.$inferInsert> = {};
    if (dto.nameRu !== undefined) patch.nameRu = dto.nameRu.trim();
    if (dto.nameUz !== undefined) patch.nameUz = dto.nameUz.trim();
    if (dto.polygon !== undefined) patch.polygon = validatePolygon(dto.polygon);
    if (dto.priority !== undefined) patch.priority = dto.priority;
    if (dto.active !== undefined) patch.active = dto.active;
    const [z] = await this.db.update(pricingZones).set(patch).where(eq(pricingZones.id, id)).returning();
    if (!z) throw new NotFoundException('Зона не найдена');
    this.pricing.invalidatePricingZones();
    return z;
  }

  @Delete('pricing-zones/:id') @Auth('ADMIN')
  async remove(@Param('id') id: string) {
    // заказы хранят id зоны и тарифа — удаление зоны выключает её, история цен не теряется
    await this.db.update(pricingZones).set({ active: false }).where(eq(pricingZones.id, id));
    this.pricing.invalidatePricingZones();
    return { ok: true };
  }

  // ------------------------------------------------ тарифы зон (версии: новая запись закрывает прежнюю)
  @Get('zone-tariffs') @Auth('ADMIN', 'DISPATCHER')
  async tariffs() {
    const rows = await this.db.select().from(zoneTariffs).where(isNull(zoneTariffs.activeTo));
    const sur = await this.db.select().from(zoneTariffSurcharges);
    return rows.map((r) => ({ ...r, surcharges: sur.filter((x) => x.zoneTariffId === r.id) }));
  }

  @Post('zone-tariffs') @Auth('ADMIN')
  async setTariff(@CurrentUser() u: JwtUser, @Body() dto: ZoneTariffDto) {
    const zoneId = dto.pricingZoneId || null;
    if (zoneId) {
      const [z] = await this.db.select({ id: pricingZones.id }).from(pricingZones).where(eq(pricingZones.id, zoneId));
      if (!z) throw new NotFoundException('Зона не найдена');
    }
    return this.db.transaction(async (tx) => {
      const where = and(zoneId ? eq(zoneTariffs.pricingZoneId, zoneId) : isNull(zoneTariffs.pricingZoneId),
        eq(zoneTariffs.carClass, dto.carClass), isNull(zoneTariffs.activeTo));
      const [prev] = await tx.select().from(zoneTariffs).where(where);
      if (prev) await tx.update(zoneTariffs).set({ activeTo: new Date() }).where(eq(zoneTariffs.id, prev.id));
      const [next] = await tx.insert(zoneTariffs).values({
        pricingZoneId: zoneId, carClass: dto.carClass, zoneFare: dto.zoneFare, outsidePerKm: dto.outsidePerKm,
        nightCoef: dto.nightCoef ?? 1, createdById: u.sub,
      }).returning();
      // доплаты (багаж и др.) переходят в новую версию тарифа
      if (prev) {
        const sur = await tx.select().from(zoneTariffSurcharges).where(eq(zoneTariffSurcharges.zoneTariffId, prev.id));
        if (sur.length) await tx.insert(zoneTariffSurcharges).values(sur.map((x) => ({ ...x, zoneTariffId: next.id })));
      }
      return next;
    });
  }

  // ------------------------------------------------ зона обслуживания
  @Get('service-zones') @Auth('ADMIN', 'DISPATCHER')
  serviceList() { return this.db.select().from(serviceZones).orderBy(asc(serviceZones.createdAt)); }

  @Post('service-zones') @Auth('ADMIN')
  async serviceCreate(@Body() dto: ServiceZoneDto) {
    if (!dto.name?.trim()) throw new BadRequestException('Укажите название');
    const [z] = await this.db.insert(serviceZones).values({ name: dto.name.trim(), polygon: validatePolygon(dto.polygon) }).returning();
    this.pricing.invalidatePricingZones();
    return z;
  }

  @Patch('service-zones/:id') @Auth('ADMIN')
  async serviceUpdate(@Param('id') id: string, @Body() dto: ServiceZoneDto) {
    const patch: Partial<typeof serviceZones.$inferInsert> = {};
    if (dto.name !== undefined) patch.name = dto.name.trim();
    if (dto.polygon !== undefined) patch.polygon = validatePolygon(dto.polygon);
    if (dto.active !== undefined) patch.active = dto.active;
    const [z] = await this.db.update(serviceZones).set(patch).where(eq(serviceZones.id, id)).returning();
    if (!z) throw new NotFoundException('Зона не найдена');
    this.pricing.invalidatePricingZones();
    return z;
  }

  @Delete('service-zones/:id') @Auth('ADMIN')
  async serviceRemove(@Param('id') id: string) {
    await this.db.delete(serviceZones).where(eq(serviceZones.id, id));
    this.pricing.invalidatePricingZones();
    return { ok: true };
  }

  /**
   * Покрытие: точки зоны обслуживания (сетка ~300 м), не попавшие ни в одну ценовую зону,
   * и классы, для которых нет тарифа «Вне ценовых зон» — там заказ не создастся (NO_TARIFF).
   */
  @Get('pricing-zones/coverage') @Auth('ADMIN', 'DISPATCHER')
  async coverage() {
    const svc = await this.db.select().from(serviceZones).where(eq(serviceZones.active, true));
    const pz = await this.db.select().from(pricingZones).where(eq(pricingZones.active, true));
    const uncovered: { lat: number; lng: number }[] = [];
    let total = 0;
    for (const z of svc) {
      const lats = z.polygon.map((p) => p[0]), lngs = z.polygon.map((p) => p[1]);
      const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
      const step = 0.003; // ~300 м
      for (let lat = minLat; lat <= maxLat && total < 200_000; lat += step) {
        for (let lng = minLng; lng <= maxLng; lng += step) {
          const p = { lat, lng };
          if (!inPolygon(p, z.polygon)) continue;
          total++;
          if (!pz.some((x) => inPolygon(p, x.polygon))) uncovered.push(p);
        }
      }
    }
    const classes = (await this.db.select({ c: tariffs.carClass }).from(tariffs).where(eq(tariffs.active, true))).map((r) => r.c);
    const fallback = (await this.db.select({ c: zoneTariffs.carClass }).from(zoneTariffs)
      .where(and(isNull(zoneTariffs.pricingZoneId), isNull(zoneTariffs.activeTo)))).map((r) => r.c);
    const missingFallback = uncovered.length ? classes.filter((c) => !fallback.includes(c)) : [];
    return {
      serviceZones: svc.length, pricingZones: pz.length,
      uncoveredPercent: total ? Math.round((uncovered.length / total) * 1000) / 10 : 0,
      uncoveredSample: uncovered.filter((_, i) => i % Math.max(1, Math.floor(uncovered.length / 30)) === 0).slice(0, 30),
      missingFallback,
      ok: missingFallback.length === 0,
    };
  }

  /** Предпросмотр цены на тестовом маршруте (панель «Ценовые зоны»). */
  @Post('pricing-zones/preview') @Auth('ADMIN', 'DISPATCHER')
  async preview(@Body() dto: PreviewDto) {
    const [t] = await this.db.select().from(tariffs).where(eq(tariffs.carClass, dto.carClass));
    if (!t) throw new NotFoundException('Нет тарифа класса');
    const pts = dto.points.map((p) => ({ address: '', lat: Number(p.lat), lng: Number(p.lng) }));
    const route = await this.pricing.route({ from: pts[0], to: pts[pts.length - 1], stops: pts.slice(1, -1) });
    const zone = await this.pricing.zoneEffect(pts[0], pts[pts.length - 1]);
    const q = await this.pricing.zoneQuote(t, pts[0], route, true, 1, zone.extra);
    return { route: { distanceM: route.distanceM, source: route.source, line: route.line }, quote: q };
  }
}

// ================================================ SuperTaxi 001 (FR-030–FR-032): виды доплат и их суммы
class SurchargeTypeDto {
  @IsOptional() @IsString() @MaxLength(40) code?: string;
  @IsOptional() @IsString() @MaxLength(60) nameRu?: string;
  @IsOptional() @IsString() @MaxLength(60) nameUz?: string;
  @IsOptional() @IsBoolean() active?: boolean;
  @IsOptional() @IsInt() sort?: number;
}
class SurchargeAmountDto {
  /** тариф класса (режим счётчика) или тариф зоны (режим ценовых зон) — одно из двух */
  @IsOptional() @IsString() tariffId?: string;
  @IsOptional() @IsString() zoneTariffId?: string;
  @IsString() surchargeTypeId: string;
  /** null — доплата для этого тарифа не действует */
  @IsOptional() @IsInt() @Min(0) @Max(1_000_000) amount?: number | null;
}
class RemoveSurchargeDto { @IsString() @MaxLength(300) reason: string; }

@Controller('admin')
export class SurchargesAdminController {
  constructor(@InjectDb() private db: DB, private surcharges: SurchargesService) {}

  @Get('surcharge-types') @Auth('ADMIN', 'DISPATCHER')
  async types() {
    const types = await this.db.select().from(surchargeTypes).orderBy(asc(surchargeTypes.sort));
    const meter = await this.db.select().from(tariffSurcharges);
    const zone = await this.db.select().from(zoneTariffSurcharges);
    return { types, meter, zone };
  }

  @Post('surcharge-types') @Auth('ADMIN')
  async addType(@Body() dto: SurchargeTypeDto) {
    if (!dto.code || !/^[a-z_]{2,40}$/.test(dto.code) || !dto.nameRu || !dto.nameUz) {
      throw new BadRequestException('Код (латиница, например child_seat) и названия на русском и узбекском обязательны');
    }
    const [t] = await this.db.insert(surchargeTypes).values({ code: dto.code, nameRu: dto.nameRu, nameUz: dto.nameUz, sort: dto.sort ?? 10 }).returning();
    return t;
  }

  @Patch('surcharge-types/:id') @Auth('ADMIN')
  async patchType(@Param('id') id: string, @Body() dto: SurchargeTypeDto) {
    const { code: _code, ...rest } = dto;
    const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined));
    const [t] = await this.db.update(surchargeTypes).set(patch).where(eq(surchargeTypes.id, id)).returning();
    if (!t) throw new NotFoundException('Вид доплаты не найден');
    return t;
  }

  /** Сумма доплаты в тарифе. Для тарифа зоны действует на текущую версию и переходит в следующие. */
  @Post('surcharge-amounts') @Auth('ADMIN')
  async setAmount(@Body() dto: SurchargeAmountDto) {
    if (!!dto.tariffId === !!dto.zoneTariffId) throw new BadRequestException('Укажите tariffId или zoneTariffId');
    if (dto.tariffId) {
      await this.db.delete(tariffSurcharges).where(and(eq(tariffSurcharges.tariffId, dto.tariffId), eq(tariffSurcharges.surchargeTypeId, dto.surchargeTypeId)));
      if (dto.amount !== null && dto.amount !== undefined) await this.db.insert(tariffSurcharges).values({ tariffId: dto.tariffId, surchargeTypeId: dto.surchargeTypeId, amount: dto.amount });
    } else {
      await this.db.delete(zoneTariffSurcharges).where(and(eq(zoneTariffSurcharges.zoneTariffId, dto.zoneTariffId!), eq(zoneTariffSurcharges.surchargeTypeId, dto.surchargeTypeId)));
      if (dto.amount !== null && dto.amount !== undefined) await this.db.insert(zoneTariffSurcharges).values({ zoneTariffId: dto.zoneTariffId!, surchargeTypeId: dto.surchargeTypeId, amount: dto.amount });
    }
    return { ok: true };
  }

  @Delete('orders/:id/surcharges/:sid') @Auth('ADMIN', 'DISPATCHER')
  remove(@CurrentUser() u: JwtUser, @Param('id') id: string, @Param('sid') sid: string, @Body() dto: RemoveSurchargeDto) {
    if (!dto.reason || dto.reason.trim().length < 3) throw new BadRequestException('Укажите причину снятия доплаты');
    return this.surcharges.adminRemove(id, sid, u.sub, dto.reason.trim());
  }
}
