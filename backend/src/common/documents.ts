// Фото документов водителя, без которых при включённой настройке requireDocs нельзя выйти на линию.
// Лицензия на такси проверяется отдельно (раздел «Лицензии», настройка requireTaxiLicense).
export const REQUIRED_DOCS = ['LICENSE_FRONT', 'LICENSE_BACK', 'TECH_PASSPORT_FRONT', 'CAR_FRONT', 'CAR_BACK', 'CAR_LEFT', 'CAR_RIGHT', 'SELFIE'] as const;

export const DOC_NAMES: Record<string, string> = {
  LICENSE_FRONT: 'права — лицевая', LICENSE_BACK: 'права — оборот', TECH_PASSPORT_FRONT: 'техпаспорт — лицевая',
  TECH_PASSPORT_BACK: 'техпаспорт — оборот', CAR_FRONT: 'авто спереди', CAR_BACK: 'авто сзади', CAR_LEFT: 'авто слева',
  CAR_RIGHT: 'авто справа', CAR_INTERIOR: 'салон', SELFIE: 'селфи', TAXI_LICENSE: 'лицензия на такси',
};

/** Сводный статус документов только по обязательным фото: отказ в необязательном фото или лицензии его не портит. */
export function docsSummary(docs: { type: string; status: string }[]): 'APPROVED' | 'REJECTED' | 'PENDING' | null {
  const req = REQUIRED_DOCS.map((t) => docs.find((d) => d.type === t));
  if (req.some((d) => d?.status === 'REJECTED')) return 'REJECTED';
  if (req.every((d) => d?.status === 'APPROVED')) return 'APPROVED';
  if (req.every((d) => d)) return 'PENDING';
  return null; // загружены не все
}
