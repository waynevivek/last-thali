import { formatIstTime } from "./timeFormat.mjs";

export function buildTemplateBriefText({ pickup, listing }) {
  const address = listing?.address?.trim() || "caterer pickup address";
  const gate = listing?.gateNote?.trim() ? ` ${listing.gateNote.trim()}.` : "";
  const cutoffTime = formatIstTime(listing?.pickupBy);
  const cutoff = cutoffTime ? ` Cutoff ${cutoffTime} IST.` : "";
  return (
    `Aapko ${pickup?.quantity ?? "available"} sealed veg meals ${address} se lene hain.${gate}\n` +
    `Sealed veg aur prepared-time checklist check karo; shelter par 4-digit code se handoff confirm karo.${cutoff}`
  );
}
