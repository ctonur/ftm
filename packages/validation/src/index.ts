/**
 * Trafik Gözü – shared Zod validation schemas.
 * Used by the mobile app (React Hook Form) and, later, the API for identical rules.
 * Error messages are Turkish because they are shown to end users.
 */
import { z } from 'zod';
import { VIOLATION_CATEGORY_CODES } from '@trafik-gozu/shared-types';

export const emailSchema = z
  .string()
  .trim()
  .min(1, 'E-posta adresi zorunludur.')
  .email('Geçerli bir e-posta adresi giriniz.');

export const passwordSchema = z
  .string()
  .min(8, 'Şifre en az 8 karakter olmalıdır.')
  .max(128, 'Şifre en fazla 128 karakter olabilir.');

export const loginSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type LoginInput = z.infer<typeof loginSchema>;

export const geoPointSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().nonnegative().optional(),
});

export const violationCategorySchema = z.enum(VIOLATION_CATEGORY_CODES);

/** Incident time must not be in the future (small clock-skew tolerance). */
const CLOCK_SKEW_MS = 5 * 60 * 1000;

export const incidentAtSchema = z.iso
  .datetime({ offset: true })
  .refine((value) => new Date(value).getTime() <= Date.now() + CLOCK_SKEW_MS, {
    message: 'Olay zamanı gelecekte olamaz.',
  });

// ----------------------------------------------------------------------------- report drafts

/** Evidence rules of a category (from GET /api/v1/categories). */
export interface CategoryRules {
  code: string;
  minEvidence: number;
  maxEvidence: number;
  allowedMediaKinds: ('photo' | 'video')[];
  maxVideoSeconds: number | null;
}

export const MAX_DESCRIPTION_LENGTH = 2000;
export const MAX_EVIDENCE_BYTES = 500 * 1024 * 1024;

export const descriptionSchema = z
  .string()
  .trim()
  .max(MAX_DESCRIPTION_LENGTH, `Açıklama en fazla ${MAX_DESCRIPTION_LENGTH} karakter olabilir.`)
  .optional();

/**
 * "Ready to submit" rules for a local draft – the same limits the API enforces, so users see
 * problems before anything is uploaded. Messages are Turkish (shown to citizens).
 */
export function reportDraftSchema(rules: CategoryRules) {
  const evidence = z.object({
    kind: z.enum(['photo', 'video']),
    sizeBytes: z.number().int().positive().max(MAX_EVIDENCE_BYTES, 'Dosya 500 MB sınırını aşıyor.'),
    sha256: z.string().regex(/^[0-9a-f]{64}$/, 'Dosya doğrulanamadı.'),
    durationSeconds: z.number().nonnegative().optional(),
  });
  return z
    .object({
      category: z.literal(rules.code),
      description: descriptionSchema,
      location: geoPointSchema.nullable().refine((v) => v !== null, { message: 'Konum bilgisi gerekli.' }),
      evidence: z
        .array(evidence)
        .min(rules.minEvidence, rules.minEvidence === 1 ? 'En az bir fotoğraf veya video ekleyin.' : `En az ${rules.minEvidence} kanıt ekleyin.`)
        .max(rules.maxEvidence, `En fazla ${rules.maxEvidence} kanıt ekleyebilirsiniz.`),
    })
    .superRefine((draft, ctx) => {
      draft.evidence.forEach((e, i) => {
        if (!rules.allowedMediaKinds.includes(e.kind)) {
          ctx.addIssue({ code: 'custom', path: ['evidence', i], message: e.kind === 'video' ? 'Bu kategori için video kabul edilmiyor.' : 'Bu kategori için fotoğraf kabul edilmiyor.' });
        }
        if (e.kind === 'video' && rules.maxVideoSeconds !== null && (e.durationSeconds ?? 0) > rules.maxVideoSeconds) {
          ctx.addIssue({ code: 'custom', path: ['evidence', i], message: `Video en fazla ${rules.maxVideoSeconds} saniye olabilir.` });
        }
      });
    });
}
