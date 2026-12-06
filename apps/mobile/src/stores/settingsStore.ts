import { create } from 'zustand';

/** User-facing preferences. In-memory for Phase 1; persistence is added in a later phase. */
interface SettingsState {
  notificationsEnabled: boolean;
  /** Ask before attaching precise GPS location to a report (privacy by default). */
  confirmLocationSharing: boolean;
  setNotificationsEnabled: (value: boolean) => void;
  setConfirmLocationSharing: (value: boolean) => void;
}

export const useSettingsStore = create<SettingsState>()((set) => ({
  notificationsEnabled: true,
  confirmLocationSharing: true,
  setNotificationsEnabled: (notificationsEnabled) => set({ notificationsEnabled }),
  setConfirmLocationSharing: (confirmLocationSharing) => set({ confirmLocationSharing }),
}));
