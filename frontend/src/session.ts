import { findProfile, profilesForRole } from "./profiles";
import type { DemoProfile, Role } from "./types";

const SESSION_KEY = "last-thali:tab-profile";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadTabProfile(storage: StorageLike = window.sessionStorage): DemoProfile {
  try {
    const savedId = storage.getItem(SESSION_KEY);
    return findProfile(savedId);
  } catch {
    return findProfile(null);
  }
}

export function saveTabProfile(
  profileId: string,
  storage: StorageLike = window.sessionStorage
): DemoProfile {
  const profile = findProfile(profileId);
  try {
    storage.setItem(SESSION_KEY, profile.id);
  } catch {
    // Private browsing or blocked storage keeps the selection in memory for this render.
  }
  return profile;
}

export function defaultProfileForRole(role: Role): DemoProfile {
  return profilesForRole(role)[0];
}
