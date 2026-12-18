import { describe, expect, it } from "vitest";
import { createMockApi } from "./mock";
import type { StorageLike } from "../session";
import { ApiError } from "../types";

function memoryStorage(): StorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const NOW = "2026-12-18T17:10:00.000Z";
const AUDIO_B64 = btoa("opaque-audio");

describe("frontend mock async voice API (Ticket #8)", () => {
  it("validates mediaFormat and audio payload before creating a job", async () => {
    const api = createMockApi({
      storage: memoryStorage(),
      now: () => NOW,
      newId: () => "job-1",
    });

    await expect(
      api.startVoiceJob({
        audioBase64: AUDIO_B64,
        mediaFormat: "mp3" as never,
        catererId: "caterer-sharma",
      })
    ).rejects.toBeInstanceOf(ApiError);

    await expect(
      api.startVoiceJob({
        audioBase64: "",
        mediaFormat: "webm",
        catererId: "caterer-sharma",
      })
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });

    await expect(
      api.startVoiceJob({
        audioBase64: AUDIO_B64,
        mediaFormat: "webm",
        catererId: "",
      })
    ).rejects.toMatchObject({ status: 400, code: "VALIDATION_ERROR" });
  });

  it("polls transcribing -> drafting -> ready with low-confidence fields and caches ready", async () => {
    const storage = memoryStorage();
    let seq = 0;
    const api = createMockApi({
      storage,
      now: () => NOW,
      newId: () => `job-${++seq}`,
    });

    const started = await api.startVoiceJob({
      audioBase64: AUDIO_B64,
      mediaFormat: "mp4",
      catererId: "caterer-sharma",
    });
    expect(started).toEqual({ jobId: "job-1", status: "processing" });

    const first = await api.getVoiceJob("job-1");
    expect(first).toEqual({
      jobId: "job-1",
      status: "processing",
      stage: "transcribing",
    });

    const second = await api.getVoiceJob("job-1");
    expect(second).toEqual({
      jobId: "job-1",
      status: "processing",
      stage: "drafting",
    });

    const ready = await api.getVoiceJob("job-1");
    expect(ready.status).toBe("ready");
    if (ready.status !== "ready") throw new Error("expected ready");
    expect(ready.source).toBe("voice");
    expect(ready.transcript).toMatch(/80 sealed veg thali/);
    expect(ready.draft.quantity).toBe(80);
    expect(ready.draft.veg).toBe(true);
    expect(ready.draft.sealed).toBe(true);
    expect(ready.lowConfidenceFields).toEqual(["pickupBy", "gateNote"]);
    expect(ready.confidence.gateNote).toBeLessThan(0.7);

    // A refreshed tab gets the cached ready job, not a new stage.
    const refreshed = createMockApi({ storage, now: () => NOW });
    expect(await refreshed.getVoiceJob("job-1")).toEqual(ready);

    await expect(api.getVoiceJob("unknown")).rejects.toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });
});
