export const LISTING_STATUSES = new Set(["open", "claimed", "expired"]);
export const PICKUP_STATUSES = new Set([
  "ShelterClaimed",
  "Assigned",
  "EnRoute",
  "PickedUp",
  "Delivered",
  "Reopened",
  "Expired",
]);
const LISTING_SOURCES = new Set(["voice", "sample", "manual"]);
export const MEDIA_FORMATS = new Set(["webm", "mp4", "wav", "ogg"]);
export const MAX_VOICE_AUDIO_BYTES = 4 * 1024 * 1024;

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function parseIsoMs(value) {
  if (!isNonEmptyString(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : NaN;
}

export function validateCreateListing(body, nowIso) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object." };
  }

  for (const field of ["catererId", "catererName", "foodType", "address"]) {
    if (!isNonEmptyString(body[field])) {
      return { error: `${field} is required.` };
    }
  }

  if (!Number.isInteger(body.quantity) || body.quantity < 1) {
    return { error: "quantity must be an integer >= 1." };
  }

  if (!Number.isFinite(body.lat) || !Number.isFinite(body.lng)) {
    return { error: "lat and lng must be finite numbers." };
  }

  if (body.sealed !== true) {
    return { error: "Safety checklist requires sealed=true confirmation." };
  }

  if (body.veg !== true) {
    return { error: "Safety checklist requires veg=true confirmation." };
  }

  const preparedMs = parseIsoMs(body.preparedAt);
  if (!Number.isFinite(preparedMs)) {
    return { error: "preparedAt is required and must be an ISO-8601 timestamp." };
  }

  const pickupByMs = parseIsoMs(body.pickupBy);
  const nowMs = parseIsoMs(nowIso);
  if (!Number.isFinite(pickupByMs)) {
    return { error: "pickupBy is required and must be an ISO-8601 timestamp." };
  }
  if (pickupByMs <= preparedMs) {
    return { error: "pickupBy must be later than preparedAt." };
  }
  if (pickupByMs <= nowMs) {
    return { error: "pickupBy must be in the future." };
  }

  if (!LISTING_SOURCES.has(body.source)) {
    return { error: "source must be one of: voice, sample, manual." };
  }

  const value = {
    catererId: body.catererId.trim(),
    catererName: body.catererName.trim(),
    foodType: body.foodType.trim(),
    quantity: body.quantity,
    preparedAt: new Date(preparedMs).toISOString(),
    pickupBy: new Date(pickupByMs).toISOString(),
    address: body.address.trim(),
    lat: body.lat,
    lng: body.lng,
    sealed: true,
    veg: true,
    source: body.source,
  };

  if (isNonEmptyString(body.gateNote)) {
    value.gateNote = body.gateNote.trim();
  }
  if (isNonEmptyString(body.transcriptKey)) {
    value.transcriptKey = body.transcriptKey.trim();
  }

  return { value };
}

export function validateShelterClaim(body) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object." };
  }

  for (const field of ["shelterId", "shelterName"]) {
    if (!isNonEmptyString(body[field])) {
      return { error: `${field} is required.` };
    }
  }

  if (!Number.isInteger(body.quantity) || body.quantity < 1) {
    return { error: "quantity must be an integer >= 1." };
  }

  return {
    value: {
      shelterId: body.shelterId.trim(),
      shelterName: body.shelterName.trim(),
      quantity: body.quantity,
    },
  };
}

export function validateVolunteerClaim(body) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object." };
  }

  for (const field of ["volunteerId", "volunteerName"]) {
    if (!isNonEmptyString(body[field])) {
      return { error: `${field} is required.` };
    }
  }

  const etaMs = parseIsoMs(body.eta);
  if (!Number.isFinite(etaMs)) {
    return { error: "eta is required and must be an ISO-8601 timestamp." };
  }

  return {
    value: {
      volunteerId: body.volunteerId.trim(),
      volunteerName: body.volunteerName.trim(),
      eta: new Date(etaMs).toISOString(),
    },
  };
}

export function validateDropPickup(body) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object." };
  }

  if (!isNonEmptyString(body.volunteerId)) {
    return { error: "volunteerId is required." };
  }

  const value = { volunteerId: body.volunteerId.trim() };
  if (isNonEmptyString(body.reason)) {
    value.reason = body.reason.trim();
  }

  return { value };
}

export function validateVoiceStart(body) {
  if (!body || typeof body !== "object") {
    return { error: "Request body must be a JSON object." };
  }

  if (isNonEmptyString(body.transcript)) {
    if (!isNonEmptyString(body.catererId)) return { error: "catererId is required." };
    if (body.transcript.trim().length > 5000) return { error: "transcript exceeds the 5000 character limit." };
    return { value: { transcript: body.transcript.trim(), catererId: body.catererId.trim() } };
  }

  if (!MEDIA_FORMATS.has(body.mediaFormat)) {
    return {
      error: "mediaFormat must be one of: webm, mp4, wav, ogg.",
    };
  }

  if (!isNonEmptyString(body.audioBase64)) {
    return { error: "audioBase64 is required." };
  }

  const cleaned = body.audioBase64.replace(/\s+/g, "");
  if (
    cleaned.length === 0 ||
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)
  ) {
    return { error: "audioBase64 must be valid base64." };
  }

  const audioBuffer = Buffer.from(cleaned, "base64");
  if (audioBuffer.length === 0) {
    return { error: "audioBase64 is required." };
  }
  if (audioBuffer.length > MAX_VOICE_AUDIO_BYTES) {
    return { error: "audioBase64 exceeds the 4 MB decoded limit." };
  }

  if (!isNonEmptyString(body.catererId)) {
    return { error: "catererId is required." };
  }

  return {
    value: {
      audioBuffer,
      mediaFormat: body.mediaFormat,
      catererId: body.catererId.trim(),
    },
  };
}

export function parseCoordParam(raw) {
  if (raw === undefined || raw === null || raw === "") return NaN;
  const num = Number(raw);
  return Number.isFinite(num) ? num : NaN;
}
