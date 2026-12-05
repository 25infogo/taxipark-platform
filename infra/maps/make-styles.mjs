// Стили MapLibre (light/dark × ru/uz) для своих плиток Protomaps. Используются приложениями (flutter_map_vector_tiles).
// Запуск: PUBLIC_URL=https://ваш-домен node make-styles.mjs [папка-вывода]
// Плитки: {PUBLIC_URL}/tiles/{z}/{x}/{y}.mvt; шрифты и значки — {PUBLIC_URL}/tiles/assets/ (basemaps-assets, свой сервер).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layers, namedFlavor } from '@protomaps/basemaps';

const origin = (process.env.PUBLIC_URL ?? '').replace(/\/+$/, '');
if (!origin) { console.error('Задайте PUBLIC_URL (например, https://taxi.example.uz)'); process.exit(1); }
const out = process.argv[2] ?? 'data/www/styles';
mkdirSync(out, { recursive: true });

const ATTRIBUTION = '<a href="https://github.com/protomaps/basemaps">Protomaps</a> © <a href="https://openstreetmap.org/copyright">OpenStreetMap contributors</a>';
for (const flavor of ['light', 'dark']) {
  for (const lang of ['ru', 'uz']) {
    const style = {
      version: 8,
      name: `SuperTaxi ${flavor} ${lang}`,
      center: [64.4286, 39.7747], // Бухара
      zoom: 12,
      glyphs: `${origin}/tiles/assets/fonts/{fontstack}/{range}.pbf`,
      sprite: `${origin}/tiles/assets/sprites/v4/${flavor}`,
      sources: {
        protomaps: {
          type: 'vector',
          tiles: [`${origin}/tiles/{z}/{x}/{y}.mvt`],
          minzoom: 0,
          maxzoom: 15,
          attribution: ATTRIBUTION,
        },
      },
      layers: layers('protomaps', namedFlavor(flavor), { lang }),
    };
    writeFileSync(join(out, `${flavor}-${lang}.json`), JSON.stringify(style));
    console.log(`  ${flavor}-${lang}.json`);
  }
}
