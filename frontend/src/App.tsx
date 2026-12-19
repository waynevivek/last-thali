import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createApiClient } from "./api/client";
import { CatererView } from "./components/CatererView";
import { ImpactStrip } from "./components/ImpactStrip";
import { ShelterFeed } from "./components/ShelterFeed";
import { VolunteerView } from "./components/VolunteerView";
import { profilesForRole } from "./profiles";
import {
  defaultProfileForRole,
  loadTabProfile,
  saveTabProfile,
} from "./session";
import type { DemoProfile, ImpactStats, Listing, Role } from "./types";

const ROLES: { id: Role; label: string }[] = [
  { id: "caterer", label: "Caterer" },
  { id: "shelter", label: "Shelter" },
  { id: "volunteer", label: "Volunteer" },
];

export function App() {
  const api = useMemo(() => createApiClient(), []);
  const [profile, setProfile] = useState<DemoProfile>(() => loadTabProfile());
  const [listings, setListings] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [impact, setImpact] = useState<ImpactStats | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const feedInFlightRef = useRef(false);

  const refreshFeed = useCallback(async () => {
    if (feedInFlightRef.current) return;
    feedInFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const items = await api.listListings({
        status: "open",
        lat: profile.lat,
        lng: profile.lng,
      });
      setListings(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load listings.");
    } finally {
      setLoading(false);
      feedInFlightRef.current = false;
    }
  }, [api, profile.lat, profile.lng]);

  const refreshImpact = useCallback(async () => {
    try {
      setImpact(await api.getImpact());
      setImpactError(null);
    } catch (err) {
      setImpactError(err instanceof Error ? err.message : "Could not load impact.");
    }
  }, [api]);

  useEffect(() => {
    void refreshFeed();
  }, [refreshFeed]);

  useEffect(() => {
    if (api.mode !== "live") return;
    let inFlight = false;
    const refreshLiveFeed = async () => {
      if (inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        await refreshFeed();
      } finally {
        inFlight = false;
      }
    };
    const interval = window.setInterval(() => void refreshLiveFeed(), 5000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshLiveFeed();
    };
    window.addEventListener("focus", refreshLiveFeed);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refreshLiveFeed);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [api.mode, refreshFeed]);

  useEffect(() => {
    void refreshImpact();
    const interval = window.setInterval(() => void refreshImpact(), 5000);
    const onStorage = (e: StorageEvent) => {
      if (e.key === "last-thali:mock-pickups" || e.key === "last-thali:mock-events") {
        void refreshImpact();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("storage", onStorage);
    };
  }, [refreshImpact]);

  // Sync mock-mode listings posted in another tab on the same laptop.
  useEffect(() => {
    if (api.mode !== "mock") return;
    const onStorage = (e: StorageEvent) => {
      if (e.key === "last-thali:mock-listings") {
        void refreshFeed();
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [api.mode, refreshFeed]);

  function switchRole(role: Role) {
    const next = defaultProfileForRole(role);
    setProfile(saveTabProfile(next.id));
  }

  function switchProfile(profileId: string) {
    setProfile(saveTabProfile(profileId));
  }

  const roleProfiles = profilesForRole(profile.role);

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <div className="brand">LastThali</div>
          <p className="tagline">Winter wedding surplus → safe shelter handoff</p>
        </div>
        <span
          className={`mode-chip ${api.mode === "live" ? "mode-live" : "mode-mock"}`}
        >
          {api.mode === "live" ? "Live API" : "Mock API"}
        </span>
      </header>

      <nav className="role-tabs" aria-label="Tab role">
        {ROLES.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`role-tab ${profile.role === tab.id ? "active" : ""}`}
            onClick={() => switchRole(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <section className="profile-bar">
        <label className="profile-select">
          <span>Active tab profile</span>
          <select
            value={profile.id}
            onChange={(e) => switchProfile(e.target.value)}
          >
            {roleProfiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.subtitle}
              </option>
            ))}
          </select>
        </label>
        <span className="session-hint">Stored in sessionStorage per tab</span>
      </section>

      <ImpactStrip stats={impact} error={impactError} />

      <main className="main">
        {profile.role === "caterer" && (
          <CatererView
            key={profile.id}
            api={api}
            profile={profile}
            onCreated={() => void refreshFeed()}
          />
        )}
        {profile.role === "shelter" && (
          <ShelterFeed
            api={api}
            profile={profile}
            listings={listings}
            loading={loading}
            error={error}
            onRefresh={() => void refreshFeed()}
            onClaimed={() => void refreshFeed()}
          />
        )}
        {profile.role === "volunteer" && (
          <VolunteerView
            api={api}
            profile={profile}
            openListingCount={listings.length}
            onImpactChanged={() => void refreshImpact()}
          />
        )}
      </main>
    </div>
  );
}
