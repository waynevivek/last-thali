import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  type VoiceJobResponse,
  type VoiceReadyJob,
} from "../types";
import {
  SAMPLE_NOTE_AFTER_MS,
  VOICE_POLL_INTERVAL_MS,
  VOICE_TIMEOUT_MS,
  canUseSampleNote,
  startVoicePolling,
  type VoicePollingState,
} from "./voicePolling";

const READY: VoiceReadyJob = {
  jobId: "job-1",
  status: "ready",
  transcript: "Shaadi mein 80 sealed veg thali bachi hain",
  draft: {
    foodType: "Veg wedding thalis",
    quantity: 80,
    preparedAt: "2026-12-18T16:30:00.000Z",
    pickupBy: "2026-12-18T18:45:00.000Z",
    address: "Royal Orchid Lawn, Gate 2, Rohini",
    gateNote: "Service Gate 2",
    lat: 28.7041,
    lng: 77.1025,
    veg: true,
    sealed: true,
  },
  confidence: { foodType: 0.95, pickupBy: 0.55, gateNote: 0.4 },
  lowConfidenceFields: ["pickupBy", "gateNote"],
  source: "voice",
};

function makeApi(
  start: () => Promise<{ jobId: string; status: "processing" }>,
  get: () => Promise<VoiceJobResponse>
) {
  return {
    startVoiceJob: vi.fn(start),
    getVoiceJob: vi.fn(get),
  };
}

describe("voice polling timeline (Ticket #8)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows Uploading -> Transcribing -> Drafting and stops on ready", async () => {
    vi.useFakeTimers();
    const states: VoicePollingState[] = [];
    const responses: VoiceJobResponse[] = [
      { jobId: "job-1", status: "processing", stage: "transcribing" },
      { jobId: "job-1", status: "processing", stage: "drafting" },
      READY,
    ];
    const api = makeApi(
      async () => ({ jobId: "job-1", status: "processing" }),
      async () => responses.shift() ?? READY
    );

    const controller = startVoicePolling({
      api,
      audioBase64: "b3BhcXVlLWF1ZGlv",
      mediaFormat: "webm",
      catererId: "caterer-sharma",
      onState: (state) => states.push(state),
    });

    expect(states[0].stage).toBe("uploading");
    await vi.advanceTimersByTimeAsync(0);
    expect(states[states.length - 1].stage).toBe("transcribing");
    expect(api.getVoiceJob).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(VOICE_POLL_INTERVAL_MS);
    expect(states[states.length - 1].stage).toBe("drafting");

    await vi.advanceTimersByTimeAsync(VOICE_POLL_INTERVAL_MS);
    expect(states[states.length - 1].stage).toBe("ready");
    expect(states[states.length - 1].result).toEqual(READY);
    expect(controller.isActive()).toBe(false);

    const callsAtReady = api.getVoiceJob.mock.calls.length;
    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS);
    expect(api.getVoiceJob.mock.calls.length).toBe(callsAtReady);
    expect(states.some((state) => state.timedOut)).toBe(false);
    expect(states.some((state) => state.sampleAvailable)).toBe(false);
  });

  it("reveals sample note at 20s while polling continues, then times out at 35s", async () => {
    vi.useFakeTimers();
    const states: VoicePollingState[] = [];
    const api = makeApi(
      async () => ({ jobId: "job-1", status: "processing" }),
      async () => ({
        jobId: "job-1",
        status: "processing",
        stage: "transcribing",
      })
    );

    const controller = startVoicePolling({
      api,
      audioBase64: "b3BhcXVlLWF1ZGlv",
      mediaFormat: "mp4",
      catererId: "caterer-sharma",
      onState: (state) => states.push(state),
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(states[states.length - 1].sampleAvailable).toBe(false);
    expect(canUseSampleNote(states[states.length - 1])).toBe(false);

    await vi.advanceTimersByTimeAsync(SAMPLE_NOTE_AFTER_MS - 1_000);
    expect(states[states.length - 1].sampleAvailable).toBe(false);

    await vi.advanceTimersByTimeAsync(1_000);
    const atSample = states[states.length - 1];
    expect(atSample.sampleAvailable).toBe(true);
    expect(atSample.stage).toBe("transcribing");
    expect(atSample.timedOut).toBe(false);
    expect(canUseSampleNote(atSample)).toBe(true);

    // Live polling must keep running after the sample button appears.
    const callsAt20s = api.getVoiceJob.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.getVoiceJob.mock.calls.length).toBe(callsAt20s + 1);
    expect(controller.isActive()).toBe(true);

    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS - SAMPLE_NOTE_AFTER_MS - 2_000);
    const atTimeout = states[states.length - 1];
    expect(atTimeout.timedOut).toBe(true);
    expect(atTimeout.stage).toBe("timed_out");
    expect(atTimeout.sampleAvailable).toBe(true);
    expect(atTimeout.elapsedMs).toBe(VOICE_TIMEOUT_MS);
    expect(controller.isActive()).toBe(false);

    const callsAtTimeout = api.getVoiceJob.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.getVoiceJob.mock.calls.length).toBe(callsAtTimeout);
  });

  it("lets a live result replace the sample between 20s and 35s", async () => {
    vi.useFakeTimers();
    const states: VoicePollingState[] = [];
    let ready = false;
    const api = makeApi(
      async () => ({ jobId: "job-1", status: "processing" }),
      async () =>
        ready
          ? READY
          : { jobId: "job-1", status: "processing", stage: "transcribing" }
    );

    const controller = startVoicePolling({
      api,
      audioBase64: "b3BhcXVlLWF1ZGlv",
      mediaFormat: "webm",
      catererId: "caterer-sharma",
      onState: (state) => states.push(state),
    });

    await vi.advanceTimersByTimeAsync(SAMPLE_NOTE_AFTER_MS);
    expect(states[states.length - 1].sampleAvailable).toBe(true);

    ready = true;
    await vi.advanceTimersByTimeAsync(2_000);
    const resolved = states[states.length - 1];
    expect(resolved.stage).toBe("ready");
    expect(resolved.result).toEqual(READY);
    expect(resolved.timedOut).toBe(false);
    expect(canUseSampleNote(resolved)).toBe(false);
    expect(controller.isActive()).toBe(false);

    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS);
    expect(states[states.length - 1].timedOut).toBe(false);
  });

  it("fails cleanly on upload rejection or a failed job before the timeout", async () => {
    vi.useFakeTimers();
    const rejectedStates: VoicePollingState[] = [];
    const rejectedApi = makeApi(
      async () => {
        throw new ApiError(400, "VALIDATION_ERROR", "Unsupported mediaFormat.");
      },
      async () => READY
    );
    const rejected = startVoicePolling({
      api: rejectedApi,
      audioBase64: "bad",
      mediaFormat: "webm",
      catererId: "caterer-sharma",
      onState: (state) => rejectedStates.push(state),
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(rejectedStates[rejectedStates.length - 1].stage).toBe("failed");
    expect(rejectedStates[rejectedStates.length - 1].error).toMatch(/mediaFormat/i);
    expect(rejected.isActive()).toBe(false);
    expect(rejectedApi.getVoiceJob).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(VOICE_TIMEOUT_MS + 5_000);
    expect(rejectedStates[rejectedStates.length - 1].timedOut).toBe(false);

    const failedStates: VoicePollingState[] = [];
    const failedApi = makeApi(
      async () => ({ jobId: "job-2", status: "processing" }),
      async () => ({
        jobId: "job-2",
        status: "failed",
        error: "TRANSCRIBE_FAILED",
        message: "Transcription failed.",
      })
    );
    startVoicePolling({
      api: failedApi,
      audioBase64: "b3BhcXVlLWF1ZGlv",
      mediaFormat: "webm",
      catererId: "caterer-sharma",
      onState: (state) => failedStates.push(state),
    });
    await vi.advanceTimersByTimeAsync(0);
    const failed = failedStates[failedStates.length - 1];
    expect(failed.stage).toBe("failed");
    expect(failed.error).toBe("Transcription failed.");
    expect(failed.failure?.error).toBe("TRANSCRIBE_FAILED");
    expect(canUseSampleNote(failed)).toBe(true);
  });
});
