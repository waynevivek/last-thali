import { describe, expect, it } from "vitest";
import { SAMPLE_DRAFT_TAG, createSampleVoiceDraft } from "./sampleVoiceDraft";
import { mediaFormatForMime } from "./voiceAudio";

describe("sample voice draft fallback (Ticket #8)", () => {
  const NOW = new Date("2026-12-18T17:10:00.000Z");

  it("is visibly tagged Sample demo draft and carries editable draft fields", () => {
    const sample = createSampleVoiceDraft(NOW, {
      lat: 28.7041,
      lng: 77.1025,
      address: "Royal Orchid Lawn, Gate 2, Rohini, Delhi",
    });

    expect(sample.tag).toBe("Sample demo draft");
    expect(SAMPLE_DRAFT_TAG).toBe("Sample demo draft");
    expect(sample.source).toBe("sample");
    expect(sample.draft.quantity).toBe(80);
    expect(sample.draft.veg).toBe(true);
    expect(sample.draft.sealed).toBe(true);
    expect(sample.draft.address).toContain("Royal Orchid Lawn");
    expect(sample.draft.gateNote).toBeTruthy();
    expect(sample.lowConfidenceFields).toContain("pickupBy");
    expect(sample.lowConfidenceFields).toContain("gateNote");

    const preparedMs = Date.parse(sample.draft.preparedAt);
    const pickupMs = Date.parse(sample.draft.pickupBy);
    expect(preparedMs).toBeLessThan(NOW.getTime());
    expect(pickupMs).toBeGreaterThan(NOW.getTime());
    expect(pickupMs).toBeGreaterThan(preparedMs);
  });

  it("maps Chrome webm and Safari mp4 mime types to contract mediaFormat values", () => {
    expect(mediaFormatForMime("audio/webm;codecs=opus")).toBe("webm");
    expect(mediaFormatForMime("audio/mp4")).toBe("mp4");
    expect(mediaFormatForMime("audio/ogg;codecs=opus")).toBe("ogg");
    expect(mediaFormatForMime("audio/wav")).toBe("wav");
    expect(mediaFormatForMime("video/quicktime")).toBeNull();
  });
});
