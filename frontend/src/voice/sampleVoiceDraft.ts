import type { SampleVoiceDraft } from "../types";

export const SAMPLE_DRAFT_TAG = "Sample demo draft" as const;

export function createSampleVoiceDraft(
  now = new Date(),
  profile?: { lat?: number; lng?: number; address?: string }
): SampleVoiceDraft {
  const preparedAt = new Date(now.getTime() - 25 * 60_000).toISOString();
  const pickupBy = new Date(now.getTime() + 80 * 60_000).toISOString();
  const confidence = {
    foodType: 0.96,
    quantity: 0.91,
    preparedAt: 0.82,
    pickupBy: 0.58,
    address: 0.94,
    gateNote: 0.47,
    lat: 0.9,
    lng: 0.9,
    veg: 0.98,
    sealed: 0.98,
  };

  return {
    jobId: "sample-demo",
    status: "ready",
    transcript:
      "Haan ji, shaadi mein 80 sealed veg thali bachi hain. Rohini Royal Orchid Lawn, Gate 2, service gate se pickup ho jayega.",
    draft: {
      foodType: "Veg wedding thalis (dal, paneer, roti, rice)",
      quantity: 80,
      preparedAt,
      pickupBy,
      address: profile?.address ?? "Royal Orchid Lawn, Gate 2, Rohini, Delhi",
      gateNote: "Service Gate 2, ask for banquet supervisor",
      lat: profile?.lat ?? 28.7041,
      lng: profile?.lng ?? 77.1025,
      veg: true,
      sealed: true,
    },
    confidence,
    lowConfidenceFields: Object.entries(confidence)
      .filter(([, score]) => score < 0.7)
      .map(([field]) => field),
    source: "sample",
    tag: SAMPLE_DRAFT_TAG,
  };
}
