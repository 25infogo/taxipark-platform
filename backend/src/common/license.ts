// Правила допуска по лицензии на такси — общие для выхода на линию (core) и модуля лицензий (service).
export type LicenseStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';

/** Номер лицензии: верхний регистр, без лишних пробелов. */
export const normalizeLicense = (n: string) => n.trim().toUpperCase().replace(/\s+/g, ' ');

/** Сообщение водителю, почему нельзя выйти на линию; null — лицензия в порядке. */
export function licenseBlockReason(d: { taxiLicenseStatus: LicenseStatus | null; taxiLicenseExpiresAt: Date | null; taxiLicenseComment: string | null }): string | null {
  const expired = d.taxiLicenseExpiresAt && d.taxiLicenseExpiresAt.getTime() < Date.now();
  if (d.taxiLicenseStatus === 'APPROVED' && !expired) return null;
  if (d.taxiLicenseStatus === 'EXPIRED' || (d.taxiLicenseStatus === 'APPROVED' && expired))
    return 'Срок лицензии на такси истёк — загрузите новую в разделе «Документы»';
  if (d.taxiLicenseStatus === 'PENDING') return 'Лицензия на такси на проверке у оператора';
  if (d.taxiLicenseStatus === 'REJECTED')
    return `Лицензия на такси отклонена${d.taxiLicenseComment ? `: ${d.taxiLicenseComment}` : ''}. Загрузите её заново`;
  return 'Загрузите лицензию на такси в разделе «Документы»';
}

