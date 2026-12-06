import { Directory, File, Paths } from 'expo-file-system';
import type { ReportDraft } from './types';

/**
 * Persistence for local drafts. Production: expo-file-system in the app's document directory
 * (survives restarts, not visible to other apps). Tests: in-memory fake via the jest setup.
 */
export interface DraftStorage {
  loadAll(): Promise<ReportDraft[]>;
  save(draft: ReportDraft): Promise<void>;
  /** Deletes the draft record AND its media copies. */
  remove(draftId: string): Promise<void>;
  /**
   * Copies an original file into the draft folder WITHOUT modification and returns the copy's
   * size and SHA-256 (computed natively on the copy, i.e. exactly the bytes that will be uploaded).
   */
  importMedia(draftId: string, sourceUri: string, extension: string, newId: string): Promise<{ uri: string; sizeBytes: number; sha256: string }>;
  removeMedia(uri: string): Promise<void>;
  exists(uri: string): boolean;
}

const ROOT = 'report-drafts';
const DRAFT_FILE = 'draft.json';

function root(): Directory {
  const dir = new Directory(Paths.document, ROOT);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

function draftDir(draftId: string): Directory {
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) throw new Error('Invalid draft id');
  const dir = new Directory(root(), draftId);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

export const fileDraftStorage: DraftStorage = {
  async loadAll() {
    const drafts: ReportDraft[] = [];
    for (const entry of root().list()) {
      if (!(entry instanceof Directory)) continue;
      const file = new File(entry, DRAFT_FILE);
      if (!file.exists) continue;
      try {
        drafts.push(JSON.parse(await file.text()) as ReportDraft);
      } catch {
        // A corrupt record must not break the app; it stays on disk for diagnosis.
      }
    }
    return drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },

  async save(draft) {
    const file = new File(draftDir(draft.id), DRAFT_FILE);
    if (!file.exists) file.create();
    await file.write(JSON.stringify(draft));
  },

  async remove(draftId) {
    const dir = new Directory(root(), draftId);
    if (dir.exists) dir.delete();
  },

  async importMedia(draftId, sourceUri, extension, newId) {
    const ext = extension.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    const dest = new File(draftDir(draftId), `${newId}.${ext}`);
    await new File(sourceUri).copy(dest); // plain byte copy – no re-encoding, EXIF preserved
    const sha256 = (await dest.digest('SHA-256')).toLowerCase();
    return { uri: dest.uri, sizeBytes: dest.size, sha256 };
  },

  async removeMedia(uri) {
    const f = new File(uri);
    if (f.exists) f.delete();
  },

  exists(uri) {
    return new File(uri).exists;
  },
};
