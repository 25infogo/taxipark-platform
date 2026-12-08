// Начальные данные: тарифы, администратор, тестовый промокод.
// Запуск: npm run seed   (ADMIN_PHONE / ADMIN_PASSWORD можно задать в .env)
import 'dotenv/config';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as bcrypt from 'bcryptjs';
import * as schema from './db/schema';
import { eq } from 'drizzle-orm';

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const db = drizzle(pool, { schema });
  // Цены — ориентир для областного центра Узбекистана, корректируются в админке
  const tariffs: (typeof schema.tariffs.$inferInsert)[] = [
    { carClass: 'ECONOMY', name: 'Эконом', description: 'Cobalt, Nexia, Lacetti', baseFare: 5000, perKm: 1800, perMin: 250, minFare: 9000, cancelFee: 5000, commissionPercent: 12, sortOrder: 1 },
    { carClass: 'COMFORT', name: 'Комфорт', description: 'Gentra, Malibu, Tracker', baseFare: 7000, perKm: 2300, perMin: 350, minFare: 12000, cancelFee: 7000, commissionPercent: 13, sortOrder: 2 },
    { carClass: 'BUSINESS', name: 'Бизнес', description: 'Malibu 2, Camry, Sonata', baseFare: 12000, perKm: 3500, perMin: 600, minFare: 25000, cancelFee: 12000, commissionPercent: 15, sortOrder: 3 },
    { carClass: 'MINIVAN', name: 'Минивэн', description: 'До 6 пассажиров', baseFare: 10000, perKm: 3000, perMin: 450, minFare: 20000, cancelFee: 10000, commissionPercent: 13, sortOrder: 4 },
    { carClass: 'DELIVERY', name: 'Доставка', description: 'Посылки до 20 кг', baseFare: 6000, perKm: 1800, perMin: 200, minFare: 10000, cancelFee: 5000, commissionPercent: 12, sortOrder: 5 },
  ];
  for (const t of tariffs) await db.insert(schema.tariffs).values(t).onConflictDoNothing();
  // SuperTaxi: вид доплаты «Багаж» (сумму задаёт администратор в тарифах)
  await db.insert(schema.surchargeTypes).values({ code: 'luggage', nameRu: 'Багаж', nameUz: 'Yuk', sort: 1 }).onConflictDoNothing();
  const phone = process.env.ADMIN_PHONE ?? '+998900000000';
  const passwordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD ?? 'admin12345', 10);
  // Заводской администратор создаётся только если в базе ещё нет ни одного администратора:
  // seed запускается при каждом старте (start-windows.bat) и не должен сбрасывать сменённые логин и пароль.
  const [anyAdmin] = await db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.role, 'ADMIN')).limit(1);
  if (!anyAdmin) {
    await db.insert(schema.users).values({ phone, name: 'Администратор', role: 'ADMIN', passwordHash })
      .onConflictDoUpdate({ target: schema.users.phone, set: { role: 'ADMIN', passwordHash } });
  }
  await db.insert(schema.promoCodes).values({ code: 'WELCOME', type: 'PERCENT', value: 30, maxDiscount: 15000, onlyNewUsers: true })
    .onConflictDoNothing();
  // межгород: Ташкент ↔ Бухара (цены — пример, меняются в панели «Межгород и линии»)
  const [anyDir] = await db.select().from(schema.directions).limit(1);
  if (!anyDir) {
    const tb = { fromCity: 'Ташкент', toCity: 'Бухара', fromLat: 41.2995, fromLng: 69.2401, toLat: 39.7747, toLng: 64.4286,
      distanceKm: 570, durationMin: 390, seatPrice: 180000, carPrice: 650000, frontSeatExtra: 20000, commissionPercent: 10 };
    await db.insert(schema.directions).values([
      { ...tb, sort: 1 },
      { ...tb, fromCity: 'Бухара', toCity: 'Ташкент', fromLat: tb.toLat, fromLng: tb.toLng, toLat: tb.fromLat, toLng: tb.fromLng, sort: 2 },
    ]);
  }
  console.log(anyAdmin ? 'Seed готов. Администратор уже есть — логин и пароль не менялись' : `Seed готов. Админ: ${phone}`);
  await pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
