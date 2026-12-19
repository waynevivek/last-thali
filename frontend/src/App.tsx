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

const ROLES: { id: Role; label: string; hint: string }[] = [
  { id: "caterer", label: "Caterer", hint: "Post surplus" },
  { id: "shelter", label: "Shelter", hint: "Reserve meals" },
  { id: "volunteer", label: "Volunteer", hint: "Deliver pickup" },
];

export function App() {
  const api = useMemo(() => createApiClient(), []);
  const [profile, setProfile] = useState<DemoProfile>(() => loadTabProfile());
  const [roleProfileIds, setRoleProfileIds] = useState<Partial<Record<Role, string>>>(
    () => ({ [profile.role]: profile.id })
  );
  const [listings, setListings] = useState<Listing[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [impact, setImpact] = useState<ImpactStats | null>(null);
  const [impactError, setImpactError] = useState<string | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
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
    const savedId = roleProfileIds[role];
    const savedProfile = profilesForRole(role).find((item) => item.id === savedId);
    const next = savedProfile ?? defaultProfileForRole(role);
    setProfile(saveTabProfile(next.id));
    setRoleProfileIds((prev) => ({ ...prev, [role]: next.id }));
  }

  function switchProfile(profileId: string) {
    const next = saveTabProfile(profileId);
    setProfile(next);
    setRoleProfileIds((prev) => ({ ...prev, [next.role]: next.id }));
  }

  function refreshDemo() {
    void refreshFeed();
    void refreshImpact();
    setRefreshSignal((value) => value + 1);
  }

  const roleProfiles = profilesForRole(profile.role);

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand-block">
          <div className="brand">LastThali</div>
          <p className="tagline">Surplus wedding meals → night shelters</p>
        </div>
        <span
          className={`mode-chip ${api.mode === "live" ? "mode-live" : "mode-mock"}`}
        >
          <span className="mode-dot" aria-hidden="true" />
          {api.mode === "live" ? "Live API" : "Demo data"}
        </span>
      </header>

      <nav className="role-tabs" aria-label="Choose a role">
        {ROLES.map((tab) => {
          const active = profile.role === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              className={`role-tab ${active ? "active" : ""}`}
              aria-current={active ? "page" : undefined}
              onClick={() => switchRole(tab.id)}
            >
              <span className="role-tab-name">{tab.label}</span>
              <span className="role-tab-hint">{tab.hint}</span>
            </button>
          );
        })}
      </nav>

      <div className="workspace">
        <aside className="rail" aria-label="Demo context">
          <section className="profile-bar" aria-label="Viewing profile">
            <label className="profile-select">
              <span>Viewing as</span>
              <select
                value={profile.id}
                onChange={(e) => switchProfile(e.target.value)}
              >
                {roleProfiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn-secondary refresh-demo"
              onClick={refreshDemo}
            >
              {api.mode === "mock" ? "Refresh demo" : "Refresh data"}
            </button>
          </section>

          <ImpactStrip stats={impact} error={impactError} />
        </aside>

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
              refreshSignal={refreshSignal}
              onRefresh={() => void refreshFeed()}
              onClaimed={() => void refreshFeed()}
            />
          )}
          {profile.role === "volunteer" && (
            <VolunteerView
              api={api}
              profile={profile}
              openListingCount={listings.length}
              refreshSignal={refreshSignal}
              onImpactChanged={() => void refreshImpact()}
            />
          )}
        </main>
      </div>
    </div>
  );
}
