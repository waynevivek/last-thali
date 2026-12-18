import type { DemoProfile } from "../types";

interface VolunteerViewProps {
  profile: DemoProfile;
  openListingCount: number;
}

export function VolunteerView({ profile, openListingCount }: VolunteerViewProps) {
  return (
    <section className="card stack">
      <div className="section-head">
        <h2>Volunteer dispatch</h2>
        <span className="pill pill-muted">{profile.name}</span>
      </div>
      <p className="muted">
        There {openListingCount === 1 ? "is" : "are"} currently{" "}
        <strong>{openListingCount}</strong> open surplus{" "}
        {openListingCount === 1 ? "listing" : "listings"} waiting for shelter
        reservations.
      </p>
      <div className="empty">
        Volunteer pickup race (<code>POST /pickups/&#123;id&#125;/claim</code> with{" "}
        <code>409</code> winner &amp; ETA feedback) lands in Ticket #4.
      </div>
    </section>
  );
}
