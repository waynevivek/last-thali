const IST_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

export function formatIstTime(
  value: string | null | undefined,
  fallback = "unknown"
): string {
  if (!value) return fallback;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return IST_TIME_FORMATTER.format(new Date(ms));
}

export function formatIstTimeLabel(
  value: string | null | undefined,
  fallback = "unknown"
): string {
  if (!value) return fallback;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return `${IST_TIME_FORMATTER.format(new Date(ms))} IST`;
}
