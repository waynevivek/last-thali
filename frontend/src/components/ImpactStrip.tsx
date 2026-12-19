import type { ImpactStats } from "../types";

interface ImpactStripProps {
  stats: ImpactStats | null;
  error: string | null;
}

const IMPACT_ITEMS: { key: keyof ImpactStats; label: string }[] = [
  { key: "mealsRescued", label: "Meals rescued" },
  { key: "sheltersServed", label: "Shelters served" },
  { key: "pickupsCompleted", label: "Pickups completed" },
  { key: "reroutes", label: "Reroutes" },
];

export function ImpactStrip({ stats, error }: ImpactStripProps) {
  return (
    <section
      className="impact-strip"
      aria-label="LastThali impact"
      aria-busy={!stats && !error}
    >
      <div className="impact-heading">
        <strong>Live impact</strong>
        <span>{error ? "Retrying" : "All handoffs"}</span>
      </div>
      <div className="impact-items">
        {IMPACT_ITEMS.map(({ key, label }, index) => (
          <div className="impact-item" key={key}>
            <strong className={index === 0 ? "impact-lead" : undefined}>
              {stats ? stats[key].toLocaleString() : "—"}
            </strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {error && (
        <span className="impact-error" role="status">
          Impact refresh failed: {error}
        </span>
      )}
    </section>
  );
}
