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
    if (value.transcript) {
      const drafting = { jobId, status: "processing", stage: "drafting", transcript: value.transcript, catererId: value.catererId, createdAt: at, updatedAt: at };
      await voiceStore.putJob(jobId, drafting);
      return json(202, { jobId, status: "processing" });
    }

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
      extraction = deterministicExtraction(job.transcript, new Date(now()));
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

function deterministicExtraction(transcript, now) {
  const text = String(transcript ?? "");
  const quantity = Number(text.match(/\b(\d{1,4})\b/)?.[1]);
  const time = text.match(/(?:pickup\s*by|before|by)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  let pickupBy = new Date(now.getTime() + 90 * 60_000);
  if (time) {
    let hour = Number(time[1]) % 12;
    if ((time[3] || "").toLowerCase() === "pm") hour += 12;
    pickupBy.setHours(hour, Number(time[2] || 0), 0, 0);
    if (pickupBy <= now) pickupBy.setDate(pickupBy.getDate() + 1);
  }
  const nonVeg = /non[- ]?veg|chicken|meat|egg/i.test(text);
  const draft = {
    foodType: nonVeg ? "Surplus non-vegetarian meals" : "Surplus meals",
    quantity: quantity || 1,
    preparedAt: new Date(now.getTime() - 20 * 60_000).toISOString(),
    pickupBy: pickupBy.toISOString(),
    address: text.match(/(?:at|address)\s+([^,.]+)/i)?.[1]?.trim() || "Pickup address to confirm",
    gateNote: "",
    lat: 19.076,
    lng: 72.8777,
    veg: !nonVeg,
    sealed: /sealed/i.test(text),
  };
  const confidence = { quantity: quantity ? 0.65 : 0.2, veg: /veg|non[- ]?veg/i.test(text) ? 0.65 : 0.2, sealed: /sealed/i.test(text) ? 0.65 : 0.2, pickupBy: time ? 0.65 : 0.2, address: /(?:at|address)\s+/i.test(text) ? 0.65 : 0.2, foodType: 0.4, preparedAt: 0.2, gateNote: 0.2, lat: 0.2, lng: 0.2 };
  return { draft, confidence };
}
