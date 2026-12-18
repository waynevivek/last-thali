import {
  ApiError,
  type LastThaliApi,
  type MediaFormat,
  type VoiceFailedJob,
  type VoiceJobResponse,
  type VoiceReadyJob,
} from "../types";

export const VOICE_POLL_INTERVAL_MS = 2_000;
export const SAMPLE_NOTE_AFTER_MS = 20_000;
export const VOICE_TIMEOUT_MS = 35_000;

export type VoiceStage =
  | "idle"
  | "uploading"
  | "transcribing"
  | "drafting"
  | "ready"
  | "failed"
  | "timed_out";

export interface VoicePollingState {
  stage: VoiceStage;
  jobId: string | null;
  elapsedMs: number;
  sampleAvailable: boolean;
  timedOut: boolean;
  error: string | null;
  result: VoiceReadyJob | null;
  failure: VoiceFailedJob | null;
}

export interface VoicePollingOptions {
  api: Pick<LastThaliApi, "startVoiceJob" | "getVoiceJob">;
  audioBase64: string;
  mediaFormat: MediaFormat;
  catererId: string;
  pollIntervalMs?: number;
  sampleAfterMs?: number;
  timeoutMs?: number;
  onState?: (state: VoicePollingState) => void;
}

export interface VoicePollingController {
  getState(): VoicePollingState;
  cancel(): void;
  isActive(): boolean;
}

export function createInitialVoicePollingState(): VoicePollingState {
  return {
    stage: "idle",
    jobId: null,
    elapsedMs: 0,
    sampleAvailable: false,
    timedOut: false,
    error: null,
    result: null,
    failure: null,
  };
}

export function canUseSampleNote(state: VoicePollingState): boolean {
  if (state.stage === "ready" || state.stage === "idle") return false;
  return state.sampleAvailable || state.stage === "failed" || state.stage === "timed_out";
}

export function startVoicePolling({
  api,
  audioBase64,
  mediaFormat,
  catererId,
  pollIntervalMs = VOICE_POLL_INTERVAL_MS,
  sampleAfterMs = SAMPLE_NOTE_AFTER_MS,
  timeoutMs = VOICE_TIMEOUT_MS,
  onState,
}: VoicePollingOptions): VoicePollingController {
  let state: VoicePollingState = {
    ...createInitialVoicePollingState(),
    stage: "uploading",
  };
  let stopped = false;
  let jobId: string | null = null;
  let sampleTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  const startedAt = Date.now();

  function emit() {
    onState?.({ ...state });
  }

  function clearTimers() {
    if (sampleTimer !== null) clearTimeout(sampleTimer);
    if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    if (pollTimer !== null) clearInterval(pollTimer);
    sampleTimer = null;
    timeoutTimer = null;
    pollTimer = null;
  }

  function stop() {
    stopped = true;
    clearTimers();
  }

  function elapsed() {
    return Math.max(0, Date.now() - startedAt);
  }

  function handleReady(result: VoiceReadyJob) {
    stop();
    state = {
      ...state,
      stage: "ready",
      jobId: result.jobId,
      elapsedMs: elapsed(),
      error: null,
      result,
      failure: null,
    };
    emit();
  }

  function handleFailed(failure: VoiceFailedJob) {
    stop();
    state = {
      ...state,
      stage: "failed",
      jobId: failure.jobId,
      elapsedMs: elapsed(),
      error: failure.message,
      failure,
    };
    emit();
  }

  function handleResponse(response: VoiceJobResponse) {
    if (response.status === "ready") {
      handleReady(response);
      return;
    }
    if (response.status === "failed") {
      handleFailed(response);
      return;
    }
    state = {
      ...state,
      stage: response.stage === "drafting" ? "drafting" : "transcribing",
      jobId: response.jobId,
      elapsedMs: elapsed(),
      error: null,
    };
    emit();
  }

  async function pollOnce() {
    if (stopped || !jobId || inFlight) return;
    inFlight = true;
    try {
      const response = await api.getVoiceJob(jobId);
      if (stopped) return;
      handleResponse(response);
    } catch (err) {
      if (stopped) return;
      // Unknown/invalid jobs cannot recover; transient network errors keep
      // polling until the 35s timeout so fallback stays predictable.
      if (err instanceof ApiError && (err.status === 404 || err.status === 400)) {
        stop();
        state = {
          ...state,
          stage: "failed",
          elapsedMs: elapsed(),
          error: err.message,
        };
        emit();
      }
    } finally {
      inFlight = false;
    }
  }

  async function run() {
    emit();

    sampleTimer = setTimeout(() => {
      if (stopped) return;
      state = {
        ...state,
        sampleAvailable: true,
        elapsedMs: elapsed(),
      };
      emit();
    }, sampleAfterMs);

    timeoutTimer = setTimeout(() => {
      if (stopped) return;
      stop();
      state = {
        ...state,
        stage: "timed_out",
        timedOut: true,
        elapsedMs: timeoutMs,
      };
      emit();
    }, timeoutMs);

    let started;
    try {
      started = await api.startVoiceJob({
        audioBase64,
        mediaFormat,
        catererId,
      });
    } catch (err) {
      if (stopped) return;
      stop();
      state = {
        ...state,
        stage: "failed",
        elapsedMs: elapsed(),
        error:
          err instanceof Error ? err.message : "Could not upload voice note.",
      };
      emit();
      return;
    }

    if (stopped) return;
    jobId = started.jobId;
    state = {
      ...state,
      jobId,
      stage: "transcribing",
      elapsedMs: elapsed(),
    };
    emit();

    pollTimer = setInterval(() => {
      void pollOnce();
    }, pollIntervalMs);
    void pollOnce();
  }

  void run();

  return {
    getState: () => ({ ...state }),
    cancel: stop,
    isActive: () => !stopped,
  };
}
