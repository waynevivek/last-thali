const DEFAULT_ROSTER = [
  { id: "volunteer-priya", name: "Priya" },
  { id: "volunteer-arjun", name: "Arjun" },
  { id: "volunteer-neha", name: "Neha" },
  { id: "volunteer-kabir", name: "Kabir" },
];

// Parses `id:name,id:name` from VOLUNTEER_ROSTER, falling back to the demo
// roster so deterministic next-volunteer selection always has candidates.
export function parseVolunteerRoster(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return DEFAULT_ROSTER;
  }
  const roster = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [idPart, ...nameParts] = entry.split(":");
      const id = idPart.trim();
      const name = nameParts.join(":").trim() || id;
      return { id, name };
    })
    .filter((entry) => entry.id.length > 0);
  return roster.length > 0 ? roster : DEFAULT_ROSTER;
}

// Deterministic: keep roster order, skip the volunteer who just dropped and
// anyone who already dropped this pickup, and pick the first remaining match.
export function selectNextVolunteer({
  roster,
  droppedVolunteerId,
  excludedVolunteerIds = [],
}) {
  const excluded = new Set(
    [droppedVolunteerId, ...excludedVolunteerIds].filter(Boolean)
  );
  const fresh = roster.filter((volunteer) => !excluded.has(volunteer.id));
  if (fresh.length > 0) return fresh[0];

  const notDropper = roster.filter(
    (volunteer) => volunteer.id !== droppedVolunteerId
  );
  if (notDropper.length > 0) return notDropper[0];
  return roster[0] ?? null;
}

export function buildDropNudgeText({ pickup, nextVolunteer, listing }) {
  const address = listing?.address?.trim() || "the caterer pickup point";
  const cutoff = listing?.pickupBy ? ` Cutoff ${listing.pickupBy}.` : "";
  return (
    `LastThali nudge: ${nextVolunteer.name}, pickup #${String(pickup.id).slice(0, 8)} ` +
    `(${pickup.quantity} meals, ${pickup.shelterName}) is open again near ${address}.${cutoff} ` +
    "Pehle claim karne wala jeetega!"
  );
}
