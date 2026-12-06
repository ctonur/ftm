import { create } from 'zustand';
import * as Crypto from 'expo-crypto';
import type { CategoryRules } from '@trafik-gozu/validation';
import type { DraftStorage } from './draftStorage';
import { fileExtensionFor } from './media';
import { canEditEvidence } from './submission';
import type { DraftLocation, PickedMedia, ReportDraft, SubmissionState } from './types';

/**
 * Local report drafts. Every mutation is persisted immediately (draft saving is automatic), so a
 * crash, an OS kill or a restart never loses work. Drafts are scoped to their owner (Keycloak sub).
 */
interface DraftState {
  drafts: Record<string, ReportDraft>;
  hydrated: boolean;
  attach(storage: DraftStorage): void;
  hydrate(): Promise<void>;
  createDraft(input: { ownerSub: string; category: string; categoryLabel: string; rules: CategoryRules }): Promise<ReportDraft>;
  addEvidence(draftId: string, items: PickedMedia[]): Promise<{ added: number; skipped: number }>;
  removeEvidence(draftId: string, evidenceId: string): Promise<void>;
  setDescription(draftId: string, description: string): Promise<void>;
  setLocation(draftId: string, location: DraftLocation | null): Promise<void>;
  setSubmission(draftId: string, submission: SubmissionState | null, evidence?: ReportDraft['evidence']): Promise<ReportDraft>;
  /** Cancel: deletes the draft and its media copies from the device. */
  discard(draftId: string): Promise<void>;
}

let storage: DraftStorage | null = null;
const now = () => new Date().toISOString();

function requireStorage(): DraftStorage {
  if (!storage) throw new Error('Draft storage not attached');
  return storage;
}

/** Removes evidence that did not come from the in-app camera (legacy gallery drafts). Drafts mid-submission are left untouched. */
async function purgeNonCameraEvidence(draft: ReportDraft): Promise<ReportDraft> {
  if (draft.submission) return draft;
  // Persisted data is untrusted: older versions wrote `source: 'gallery'`.
  const legacy = draft.evidence.filter((e) => (e.source as string) !== 'camera');
  if (legacy.length === 0) return draft;
  const cleaned = { ...draft, evidence: draft.evidence.filter((e) => (e.source as string) === 'camera'), updatedAt: now() };
  await requireStorage().save(cleaned);
  for (const e of legacy) await requireStorage().removeMedia(e.uri);
  return cleaned;
}

export const useDraftStore = create<DraftState>()((set, get) => {
  async function persist(draft: ReportDraft): Promise<ReportDraft> {
    const updated = { ...draft, updatedAt: now() };
    set((s) => ({ drafts: { ...s.drafts, [updated.id]: updated } }));
    await requireStorage().save(updated);
    return updated;
  }

  function current(id: string): ReportDraft {
    const d = get().drafts[id];
    if (!d) throw new Error(`Draft ${id} not found`);
    return d;
  }

  return {
    drafts: {},
    hydrated: false,

    attach(s) {
      storage = s;
    },

    async hydrate() {
      const all = await requireStorage().loadAll();
      // Gallery import was closed (ADR-013, TG-0025). Drafts saved by an older version may still hold
      // gallery evidence: drop it (and its on-device copy) from every draft that is not being submitted.
      const drafts: ReportDraft[] = [];
      for (const d of all) drafts.push(await purgeNonCameraEvidence(d));
      set({ drafts: Object.fromEntries(drafts.map((d) => [d.id, d])), hydrated: true });
    },

    async createDraft({ ownerSub, category, categoryLabel, rules }) {
      const ts = now();
      const draft: ReportDraft = {
        id: Crypto.randomUUID(),
        ownerSub,
        category,
        categoryLabel,
        rules,
        description: '',
        evidence: [],
        location: null,
        createdAt: ts,
        updatedAt: ts,
        submission: null,
      };
      return persist(draft);
    },

    async addEvidence(draftId, items) {
      const d = current(draftId);
      if (!canEditEvidence(d)) throw new Error('Draft is being submitted');
      const space = Math.max(0, d.rules.maxEvidence - d.evidence.length);
      const known = new Set(d.evidence.map((e) => e.sha256));
      const fresh: ReportDraft['evidence'] = [];
      // One by one: a duplicate (same bytes, already in the draft or earlier in this batch)
      // is dropped and does not use up a slot of the category maximum.
      for (const item of items) {
        if (fresh.length >= space) break;
        const id = Crypto.randomUUID();
        const copy = await requireStorage().importMedia(draftId, item.uri, fileExtensionFor(item.mimeType, item.uri), id);
        if (known.has(copy.sha256)) {
          await requireStorage().removeMedia(copy.uri);
          continue;
        }
        known.add(copy.sha256);
        const { uri: _tmp, ...rest } = item;
        fresh.push({ ...rest, id, uri: copy.uri, sizeBytes: copy.sizeBytes, sha256: copy.sha256 });
      }
      // Re-read: the draft may have changed while files were copied.
      const latest = current(draftId);
      await persist({ ...latest, evidence: [...latest.evidence, ...fresh] });
      return { added: fresh.length, skipped: items.length - fresh.length };
    },

    async removeEvidence(draftId, evidenceId) {
      const d = current(draftId);
      if (!canEditEvidence(d)) throw new Error('Draft is being submitted');
      const ev = d.evidence.find((e) => e.id === evidenceId);
      await persist({ ...d, evidence: d.evidence.filter((e) => e.id !== evidenceId) });
      if (ev) await requireStorage().removeMedia(ev.uri);
    },

    async setDescription(draftId, description) {
      const d = current(draftId);
      if (d.submission) return;
      await persist({ ...d, description });
    },

    async setLocation(draftId, location) {
      const d = current(draftId);
      if (d.submission) return;
      await persist({ ...d, location });
    },

    async setSubmission(draftId, submission, evidence) {
      const d = current(draftId);
      return persist({ ...d, submission, ...(evidence ? { evidence } : {}) });
    },

    async discard(draftId) {
      await requireStorage().remove(draftId);
      set((s) => {
        const { [draftId]: _removed, ...rest } = s.drafts;
        return { drafts: rest };
      });
    },
  };
});

/** Drafts of the signed-in user, newest first. */
export function selectDraftsOf(drafts: Record<string, ReportDraft>, ownerSub: string | undefined): ReportDraft[] {
  if (!ownerSub) return [];
  return Object.values(drafts)
    .filter((d) => d.ownerSub === ownerSub)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
