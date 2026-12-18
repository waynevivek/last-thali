import { validateVoiceStart } from "./validation.mjs";

export const LOW_CONFIDENCE_THRESHOLD = 0.7;

const CONTENT_TYPES = {
  webm: "audio/webm",
  mp4: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
};

function json(status, body) {
  return { status, body };
}

function sanitizeConfidence(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const clean = {};
  for (const [field, value] of Object.entries(raw)) {
    if (typeof value === "number" && Number.isFinite(value)) {
      clean[field] = Math.max(0, Math.min(1, value));
    }
  }
  return clean;
}

export function lowConfidenceFields(
  confidence,
  threshold = LOW_CONFIDENCE_THRESHOLD
) {
  return Object.entries(confidence)
    .filter(([, score]) => score < threshold)
    .map(([field]) => field);
}

function publicVoiceJob(job) {
  if (job.status === "ready") {
    return {
      jobId: job.jobId,
      status: "ready",
      transcript: job.transcript,
      draft: job.draft,
      confidence: job.confidence,
      lowConfidenceFields: job.lowConfidenceFields,
      source: "voice",
    };
  }

  if (job.status === "failed") {
    return {
      jobId: job.jobId,
      status: "failed",
      error: job.error,
      message: job.message,
    };
  }

  return {
    jobId: job.jobId,
    status: "processing",
    stage: job.stage === "drafting" ? "drafting" : "transcribing",
  };
}

export function createVoiceController({
  voiceStore,
  transcribe,
  extractDraft,
  now = () => new Date().toISOString(),
  newId,
  lowConfidenceThreshold = LOW_CONFIDENCE_THRESHOLD,
}) {
  async function markFailed(job, error, message) {
    const failed = {
      ...job,
      status: "failed",
      error,
      message,
      updatedAt: now(),
    };
    await voiceStore.putJob(job.jobId, failed);
    return json(200, publicVoiceJob(failed));
  }

  async function start(body) {
    const { value, error } = validateVoiceStart(body);
    if (error) {
      return json(400, { error: "VALIDATION_ERROR", message: error });
    }

    const jobId = newId();
    const at = now();
    const audioKey = `voice-audio/${jobId}.${value.mediaFormat}`;

    await voiceStore.putAudio({
      key: audioKey,
      body: value.audioBuffer,
      contentType: CONTENT_TYPES[value.mediaFormat],
    });

    const initialJob = {
      jobId,
      status: "processing",
      stage: "transcribing",
      catererId: value.catererId,
      mediaFormat: value.mediaFormat,
      audioKey,
      createdAt: at,
      updatedAt: at,
    };
    await voiceStore.putJob(jobId, initialJob);

    try {
      await transcribe.startTranscription({
        jobId,
        mediaFormat: value.mediaFormat,
        audioKey,
      });
    } catch {
      // Keep the async contract: the caller polls and sees a clear failed job
      // instead of the start request stalling or losing the jobId.
      await markFailed(
        initialJob,
        "TRANSCRIBE_FAILED",
        "Could not start transcription."
      );
    }

    return json(202, { jobId, status: "processing" });
  }

  async function get(jobId) {
    const job = await voiceStore.getJob(jobId);
    if (!job) {
      return json(404, {
        error: "NOT_FOUND",
        message: "Voice job not found.",
      });
    }

    if (job.status === "ready" || job.status === "failed") {
      return json(200, publicVoiceJob(job));
    }

    if (job.stage !== "drafting") {
      let result;
      try {
        result = await transcribe.getTranscription({ jobId });
      } catch {
        return markFailed(
          job,
          "TRANSCRIBE_FAILED",
          "Transcription check failed."
        );
      }

      if (result?.status === "FAILED") {
        return markFailed(
          job,
          "TRANSCRIBE_FAILED",
          result.message || "Transcription failed."
        );
      }

      if (result?.status !== "COMPLETED") {
        return json(200, publicVoiceJob(job));
      }

      const transcript = typeof result.transcript === "string"
        ? result.transcript.trim()
        : "";
      if (!transcript) {
        return markFailed(
          job,
          "TRANSCRIBE_FAILED",
          "Transcription returned no speech."
        );
      }

      const drafting = {
        ...job,
        status: "processing",
        stage: "drafting",
        transcript,
        updatedAt: now(),
      };
      await voiceStore.putJob(jobId, drafting);
      return json(200, publicVoiceJob(drafting));
    }

    // Stage is drafting. Claim the one-shot extraction lock so concurrent
    // polls never invoke Bedrock twice for the same job.
    const claimed = await voiceStore.claimDraftExtraction(jobId);
    if (!claimed) {
      const latest = await voiceStore.getJob(jobId);
      if (latest && (latest.status === "ready" || latest.status === "failed")) {
        return json(200, publicVoiceJob(latest));
      }
      return json(200, publicVoiceJob(job));
    }

    let extraction;
    try {
      extraction = await extractDraft({
        jobId,
        transcript: job.transcript,
        mediaFormat: job.mediaFormat,
      });
    } catch {
      return markFailed(
        job,
        "BEDROCK_FAILED",
        "Could not extract a listing draft from the transcript."
      );
    }

    const confidence = sanitizeConfidence(extraction?.confidence);
    const ready = {
      ...job,
      status: "ready",
      stage: undefined,
      transcript: job.transcript,
      draft: extraction?.draft,
      confidence,
      lowConfidenceFields: lowConfidenceFields(
        confidence,
        lowConfidenceThreshold
      ),
      source: "voice",
      updatedAt: now(),
    };
    await voiceStore.putJob(jobId, ready);
    return json(200, publicVoiceJob(ready));
  }

  return { start, get };
}
