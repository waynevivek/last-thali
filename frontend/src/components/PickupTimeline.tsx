import { useEffect, useState } from "react";
import { DEMO_PROFILES } from "../profiles";
import type { LastThaliApi, PickupEvent } from "../types";

const EVENT_LABELS: Record<string, string> = {
  SHELTER_CLAIMED: "Shelter reserved",
  VOLUNTEER_CLAIMED: "Volunteer claimed",
  EN_ROUTE: "On the way",
  PICKED_UP: "Picked up",
  DELIVERED: "Delivered",
  DROPPED: "Dropped & reopened",
  REOPENED_TIMEOUT: "Reopened",
  EXPIRED: "Expired",
};

function formatEventTime(at: string): string {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return at;
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatActor(actor: string): string {
  const profile = DEMO_PROFILES.find((item) => item.id === actor);
  return profile ? profile.name : actor;
}

interface PickupTimelineProps {
  api: LastThaliApi;
  pickupId: string;
  shelterId?: string;
  refreshKey?: number | string;
}

export function PickupTimeline({
  api,
  pickupId,
  shelterId,
  refreshKey,
}: PickupTimelineProps) {
  const [events, setEvents] = useState<PickupEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api
      .getPickup(pickupId, shelterId ? { shelterId } : undefined)
      .then((detail) => {
        if (cancelled) return;
        setEvents(detail.events);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : "Could not load pickup timeline."
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [api, pickupId, shelterId, refreshKey]);

  if (error) {
    return (
      <div className="alert alert-error" role="alert">
        {error}
      </div>
    );
  }
  if (loading && events.length === 0) {
    return (
      <p className="muted" role="status">
        Loading timeline…
      </p>
    );
  }
  if (events.length === 0) {
    return (
      <p className="muted" role="status">
        No timeline events yet.
      </p>
    );
  }

  return (
    <div className="timeline">
      <h3 className="timeline-title">Timeline</h3>
      <ol className="timeline-list">
        {events.map((event) => (
          <li key={event.sk} className="timeline-item">
            <div className="timeline-head">
              <span className="pill pill-muted">
                {EVENT_LABELS[event.type] ?? event.type}
              </span>
              <span className="muted timeline-time">{formatEventTime(event.at)}</span>
            </div>
            <p>{event.message}</p>
            <span className="muted timeline-actor">By {formatActor(event.actor)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
