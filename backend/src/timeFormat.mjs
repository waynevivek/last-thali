const IST_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function formatIstTime(value) {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return IST_TIME_FORMATTER.format(new Date(ms));
}

export function formatIstTimeLabel(value, fallback = "unknown") {
  const formatted = formatIstTime(value);
  return formatted ? `${formatted} IST` : fallback;
}

export function replaceIsoTimesWithIst(text) {
  if (typeof text !== "string") return "";
  return text.replace(
    /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})/g,
    (match) => formatIstTimeLabel(match, match)
  );
}
