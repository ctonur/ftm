import type { Ionicons } from '@expo/vector-icons';
import type { ReportStatus, ViolationCategoryCode } from '@trafik-gozu/shared-types';
import { VIOLATION_CATEGORY_CODES } from '@trafik-gozu/shared-types';

export interface CategoryMeta {
  code: ViolationCategoryCode;
  label: string;
  description: string;
  icon: keyof typeof Ionicons.glyphMap;
}

const META: Record<ViolationCategoryCode, Omit<CategoryMeta, 'code'>> = {
  red_light: { label: 'Kırmızı ışık ihlali', description: 'Kırmızı ışıkta geçiş', icon: 'stop-circle' },
  wrong_way: { label: 'Ters yön', description: 'Trafiğe kapalı yönde ilerleme', icon: 'swap-horizontal' },
  illegal_parking: { label: 'Hatalı park', description: 'Yasak alanda park etme', icon: 'car' },
  disabled_parking: { label: 'Engelli park yeri ihlali', description: 'Engelli park alanının işgali', icon: 'accessibility' },
  emergency_lane: { label: 'Emniyet şeridi ihlali', description: 'Emniyet şeridinin kullanılması', icon: 'medkit' },
  mobile_phone: { label: 'Seyir halinde telefon', description: 'Araç kullanırken telefon kullanımı', icon: 'phone-portrait' },
  seat_belt: { label: 'Emniyet kemeri', description: 'Emniyet kemeri takmama', icon: 'shield-checkmark' },
  dangerous_overtaking: { label: 'Tehlikeli sollama', description: 'Yasak veya tehlikeli sollama', icon: 'warning' },
  pedestrian_right_of_way: { label: 'Yaya önceliği ihlali', description: 'Yayaya yol vermeme', icon: 'walk' },
  other: { label: 'Diğer', description: 'Listede olmayan ihlaller', icon: 'ellipsis-horizontal-circle' },
};

export const VIOLATION_CATEGORIES: readonly CategoryMeta[] = VIOLATION_CATEGORY_CODES.map((code) => ({
  code,
  ...META[code],
}));

/**
 * Citizen-facing status labels. Wording rule (Phase 4): nothing may suggest that the police/EGM or
 * any authority has accepted the report or that a fine was issued.
 */
export const REPORT_STATUS_LABELS: Record<ReportStatus, string> = {
  draft: 'Taslak',
  submitted: 'Gönderildi',
  processing: 'İşleniyor',
  under_review: 'İnceleniyor',
  approved_for_review: 'Ön incelemeyi geçti',
  rejected: 'Reddedildi',
  closed: 'Kapatıldı',
};

/** One-sentence explanations shown on the report detail / tracking screens. */
export const REPORT_STATUS_DESCRIPTIONS: Record<ReportStatus, string> = {
  draft: 'Bildirim henüz gönderilmedi; yalnızca bu cihazda duruyor.',
  submitted: 'Bildiriminiz alındı ve sıraya alındı.',
  processing: 'Kanıtlar otomatik olarak hazırlanıyor.',
  under_review: 'Bildiriminiz bir inceleme görevlisi tarafından değerlendiriliyor.',
  approved_for_review:
    'Ön incelemeyi geçti ve yetkili birimin değerlendirmesine sunulabilir. Bu, resmî bir kabul veya işlem başlatıldığı anlamına gelmez.',
  rejected: 'Bildirim ön incelemede uygun bulunmadı.',
  closed: 'Bildirim süreci tamamlandı.',
};
