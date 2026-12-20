import { formatIstTimeLabel } from "./timeFormat.mjs";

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
  const cutoff = listing?.pickupBy
    ? ` Cutoff ${formatIstTimeLabel(listing.pickupBy, "unknown")}.`
    : "";
  return (
    `LastThali nudge: ${nextVolunteer.name}, pickup #${String(pickup.id).slice(0, 8)} ` +
    `(${pickup.quantity} meals, ${pickup.shelterName}) is open again near ${address}.${cutoff} ` +
    "Pehle claim karne wala jeetega!"
  );
}

// Deterministically pick the next volunteer and dispatch the nudge via
// Telegram when configured, otherwise log it. Never throws so watchdogs and
// drop handlers can call it without failing the state transition.
export async function sendNextVolunteerNudge({
  pickup,
  listing,
  previousVolunteerId,
  excludedVolunteerIds = [],
  env = process.env,
  telegramFetch = (...args) => fetch(...args),
  logger = console,
} = {}) {
  try {
    const roster = parseVolunteerRoster(env.VOLUNTEER_ROSTER);
    const nextVolunteer = selectNextVolunteer({
      roster,
      droppedVolunteerId: previousVolunteerId,
      excludedVolunteerIds,
    });
    if (!nextVolunteer) return null;

    const text = buildDropNudgeText({ pickup, nextVolunteer, listing });
    const token =
      typeof env.TELEGRAM_BOT_TOKEN === "string"
        ? env.TELEGRAM_BOT_TOKEN.trim()
        : "";
    const chatId =
      typeof env.TELEGRAM_CHAT_ID === "string"
        ? env.TELEGRAM_CHAT_ID.trim()
        : "";

    if (token && chatId) {
      try {
        const res = await telegramFetch(
          `https://api.telegram.org/bot${token}/sendMessage`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ chat_id: chatId, text }),
          }
        );
        if (res && res.ok === false) {
          logger.warn?.(
            "[LastThali nudge] Telegram API returned non-OK status",
            res.status
          );
        }
      } catch (err) {
        logger.warn?.(
          "[LastThali nudge] Telegram send failed",
          err?.message ?? String(err)
        );
      }
    } else {
      logger.log(
        "[LastThali nudge]",
        JSON.stringify({
          channel: "console",
          pickupId: pickup.id,
          volunteerId: nextVolunteer.id,
          volunteerName: nextVolunteer.name,
          text,
        })
      );
    }
    return { nextVolunteer, text };
  } catch (err) {
    logger.warn?.(
      "[LastThali nudge] failed to dispatch nudge",
      err?.message ?? String(err)
    );
    return null;
  }
}
