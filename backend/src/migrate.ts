// Применение миграций при старте контейнера без drizzle-kit (он нужен только разработчику).
// Таблица учёта та же, что у drizzle-kit (drizzle.__drizzle_migrations), поэтому базы,
// созданные раньше через `drizzle-kit migrate`, продолжают обновляться без повторов.
import 'dotenv/config';
import { join } from 'path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

async function main() {
  const url = process.env.DATABASE_URL ?? 'postgresql://taxi:taxi@localhost:5432/taxipark';
  const pool = new Pool({ connectionString: url });
  // база может ещё подниматься: до 30 попыток с паузой 2 с
  for (let i = 1; ; i++) {
    try { await pool.query('select 1'); break; } catch (e) {
      if (i >= 30) throw e;
      console.log(`[migrate] база недоступна, повтор ${i}/30...`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  const folder = join(__dirname, '..', 'drizzle');
  console.log(`[migrate] применяю миграции из ${folder}`);
  await migrate(drizzle(pool), { migrationsFolder: folder });
  console.log('[migrate] база актуальна');
  await pool.end();
}

main().catch((e) => {
  console.error('[migrate] ОШИБКА:', e?.message ?? e);
  process.exit(1);
});
