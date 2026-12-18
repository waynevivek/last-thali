import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.mjs";
import { MAX_VOICE_AUDIO_BYTES } from "../src/validation.mjs";

const NOW = "2026-12-18T17:10:00.000Z";
const AUDIO_B64 = Buffer.from("opaque-audio-bytes").toString("base64");

const DRAFT = {
  foodType: "Veg wedding thalis (dal, paneer, roti, rice)",
  quantity: 80,
  preparedAt: "2026-12-18T16:30:00.000Z",
  pickupBy: "2026-12-18T18:45:00.000Z",
  address: "Royal Orchid Lawn, Gate 2, Rohini",
  gateNote: "Ask for Ramesh at service gate",
  lat: 28.7041,
  lng: 77.1025,
  veg: true,
  sealed: true,
};

function createMemoryVoiceStore() {
  const audio = new Map();
  const jobs = new Map();
  const locks = new Set();

  return {
    audio,
    jobs,
    locks,
    async putAudio({ key, body, contentType }) {
      audio.set(key, {
        body: Buffer.from(body),
        contentType,
      });
    },
    async putJob(jobId, job) {
      jobs.set(jobId, structuredClone(job));
      return job;
    },
    async getJob(jobId) {
      const job = jobs.get(jobId);
      return job ? structuredClone(job) : null;
    },
    async claimDraftExtraction(jobId) {
      if (locks.has(jobId)) return false;
      locks.add(jobId);
      return true;
    },
  };
}

function createFakeTranscribe() {
  const state = {
    starts: [],
    gets: 0,
    status: "IN_PROGRESS",
    transcript: "",
    failureMessage: "",
    throwOnStart: false,
    throwOnGet: false,
  };

  return {
    state,
    async startTranscription(input) {
      if (state.throwOnStart) throw new Error("transcribe unavailable");
      state.starts.push(input);
    },
    async getTranscription() {
      state.gets += 1;
      if (state.throwOnGet) throw new Error("transcribe unavailable");
      if (state.status === "FAILED") {
        return { status: "FAILED", message: state.failureMessage };
      }
      if (state.status === "COMPLETED") {
        return { status: "COMPLETED", transcript: state.transcript };
      }
      return { status: state.status };
    },
  };
}

function makeApp({ extractDraft } = {}) {
  let seq = 0;
  const voiceStore = createMemoryVoiceStore();
  const transcribe = createFakeTranscribe();
  let extractCalls = 0;
  const app = createApp({
    store: {},
    voiceStore,
    transcribe,
    extractDraft:
      extractDraft ??
      (async ({ transcript }) => {
        extractCalls += 1;
        assert.match(transcript, /80/);
        return {
          draft: DRAFT,
          confidence: {
            foodType: 0.95,
            quantity: 0.88,
            preparedAt: 0.5,
            pickupBy: 0.92,
            address: 0.45,
            gateNote: 0.6,
            lat: 0.99,
            lng: 0.99,
            veg: 0.97,
            sealed: 0.97,
          },
        };
      }),
    now: () => NOW,
    newId: () => `job-${++seq}`,
  });

  return {
    app,
    voiceStore,
    transcribe,
    getExtractCalls: () => extractCalls,
  };
}

async function startVoice(app, overrides = {}) {
  return app.handle({
    method: "POST",
    path: "/voice/start",
    body: {
      audioBase64: AUDIO_B64,
      mediaFormat: "webm",
      catererId: "caterer-sharma",
      ...overrides,
    },
  });
}

async function advanceToDrafting(app, transcribe) {
  transcribe.state.status = "COMPLETED";
  transcribe.state.transcript =
    "Shaadi mein 80 sealed veg thali bachi hain, Rohini gate 2";
  const drafting = await app.handle({
    method: "GET",
    path: "/voice/job-1",
    query: {},
  });
  assert.equal(drafting.body.status, "processing");
  assert.equal(drafting.body.stage, "drafting");
  return drafting;
}

describe("LastThali async voice API (Ticket #8)", () => {
  it("validates mediaFormat, audio payload, and catererId without writing S3", async () => {
    const { app, voiceStore, transcribe } = makeApp();

    const cases = [
      [{ mediaFormat: "mp3" }, /mediaFormat/i],
      [{ mediaFormat: undefined }, /mediaFormat/i],
      [{ audioBase64: "" }, /audioBase64/i],
      [{ audioBase64: "not base64!!!" }, /base64/i],
      [{ catererId: "" }, /catererId/i],
      [
        {
          audioBase64: Buffer.alloc(MAX_VOICE_AUDIO_BYTES + 1).toString("base64"),
        },
        /4 MB/i,
      ],
    ];

    for (const [overrides, pattern] of cases) {
      const res = await startVoice(app, overrides);
      assert.equal(res.status, 400);
      assert.equal(res.body.error, "VALIDATION_ERROR");
      assert.match(res.body.message, pattern);
    }

    assert.equal(voiceStore.audio.size, 0);
    assert.equal(voiceStore.jobs.size, 0);
    assert.equal(transcribe.state.starts.length, 0);
  });

  it("accepts webm, mp4, wav, and ogg and stores audio + job JSON", async () => {
    for (const format of ["webm", "mp4", "wav", "ogg"]) {
      const { app, voiceStore, transcribe } = makeApp();
      const res = await startVoice(app, { mediaFormat: format });

      assert.equal(res.status, 202);
      assert.deepEqual(res.body, { jobId: "job-1", status: "processing" });

      const storedAudio = voiceStore.audio.get(`voice-audio/job-1.${format}`);
      assert.ok(storedAudio);
      assert.equal(
        storedAudio.body.toString("utf8"),
        "opaque-audio-bytes"
      );

      const storedJob = voiceStore.jobs.get("job-1");
      assert.equal(storedJob.jobId, "job-1");
      assert.equal(storedJob.status, "processing");
      assert.equal(storedJob.stage, "transcribing");
      assert.equal(storedJob.mediaFormat, format);
      assert.equal(storedJob.audioKey, `voice-audio/job-1.${format}`);
      assert.equal(storedJob.catererId, "caterer-sharma");

      assert.deepEqual(transcribe.state.starts, [
        {
          jobId: "job-1",
          mediaFormat: format,
          audioKey: `voice-audio/job-1.${format}`,
        },
      ]);
    }
  });

  it("transitions processing (transcribing -> drafting) to ready and caches Bedrock once", async () => {
    const { app, voiceStore, transcribe, getExtractCalls } = makeApp();
    const started = await startVoice(app);
    assert.equal(started.status, 202);

    const processing = await app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(processing.status, 200);
    assert.deepEqual(processing.body, {
      jobId: "job-1",
      status: "processing",
      stage: "transcribing",
    });
    assert.equal(getExtractCalls(), 0);
    assert.equal(voiceStore.jobs.get("job-1").status, "processing");

    const drafting = await advanceToDrafting(app, transcribe);
    assert.equal(drafting.status, 200);
    assert.equal(voiceStore.jobs.get("job-1").stage, "drafting");
    assert.equal(getExtractCalls(), 0);

    const ready = await app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(ready.status, 200);
    assert.equal(ready.body.jobId, "job-1");
    assert.equal(ready.body.status, "ready");
    assert.equal(ready.body.source, "voice");
    assert.match(ready.body.transcript, /80 sealed veg thali/);
    assert.deepEqual(ready.body.draft, DRAFT);
    assert.deepEqual(ready.body.confidence, {
      foodType: 0.95,
      quantity: 0.88,
      preparedAt: 0.5,
      pickupBy: 0.92,
      address: 0.45,
      gateNote: 0.6,
      lat: 0.99,
      lng: 0.99,
      veg: 0.97,
      sealed: 0.97,
    });
    assert.deepEqual(ready.body.lowConfidenceFields, [
      "preparedAt",
      "address",
      "gateNote",
    ]);
    assert.equal(getExtractCalls(), 1);

    const cachedJob = voiceStore.jobs.get("job-1");
    assert.equal(cachedJob.status, "ready");
    assert.deepEqual(cachedJob.draft, DRAFT);

    const polledAgain = await app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.deepEqual(polledAgain.body, ready.body);
    assert.equal(getExtractCalls(), 1);
    // Only the two transcribe-stage polls talked to Transcribe.
    assert.equal(transcribe.state.gets, 2);
  });

  it("runs Bedrock extraction only once when two polls race in drafting", async () => {
    let release;
    let calls = 0;
    const { app, transcribe } = makeApp({
      extractDraft: async () => {
        calls += 1;
        await new Promise((resolve) => {
          release = resolve;
        });
        return { draft: DRAFT, confidence: { quantity: 0.9 } };
      },
    });
    await startVoice(app);
    await advanceToDrafting(app, transcribe);

    const first = app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    // Let the first poll reach the extractor and take the lock.
    await new Promise((resolve) => setImmediate(resolve));

    const second = await app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(second.status, 200);
    assert.deepEqual(second.body, {
      jobId: "job-1",
      status: "processing",
      stage: "drafting",
    });
    assert.equal(calls, 1);

    release();
    const firstRes = await first;
    assert.equal(firstRes.body.status, "ready");
    assert.equal(calls, 1);
  });

  it("returns and persists failed for transcription or Bedrock errors", async () => {
    const failedTranscribe = makeApp();
    await startVoice(failedTranscribe.app);
    failedTranscribe.transcribe.state.status = "FAILED";
    failedTranscribe.transcribe.state.failureMessage = "Unsupported audio codec";

    const transcribeRes = await failedTranscribe.app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(transcribeRes.status, 200);
    assert.deepEqual(transcribeRes.body, {
      jobId: "job-1",
      status: "failed",
      error: "TRANSCRIBE_FAILED",
      message: "Unsupported audio codec",
    });
    assert.equal(failedTranscribe.voiceStore.jobs.get("job-1").status, "failed");

    const failedBedrock = makeApp({
      extractDraft: async () => {
        throw new Error("Model throttled");
      },
    });
    await startVoice(failedBedrock.app);
    await advanceToDrafting(failedBedrock.app, failedBedrock.transcribe);

    const bedrockRes = await failedBedrock.app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(bedrockRes.status, 200);
    assert.equal(bedrockRes.body.status, "failed");
    assert.equal(bedrockRes.body.error, "BEDROCK_FAILED");
    assert.match(bedrockRes.body.message, /draft/i);
    assert.equal(failedBedrock.voiceStore.jobs.get("job-1").status, "failed");

    const failedStart = makeApp();
    failedStart.transcribe.state.throwOnStart = true;
    const startRes = await startVoice(failedStart.app);
    assert.equal(startRes.status, 202);
    const pollRes = await failedStart.app.handle({
      method: "GET",
      path: "/voice/job-1",
      query: {},
    });
    assert.equal(pollRes.body.status, "failed");
    assert.equal(pollRes.body.error, "TRANSCRIBE_FAILED");
  });

  it("returns 404 for an unknown voice job", async () => {
    const { app } = makeApp();
    const res = await app.handle({
      method: "GET",
      path: "/voice/does-not-exist",
      query: {},
    });
    assert.equal(res.status, 404);
    assert.equal(res.body.error, "NOT_FOUND");
  });
});
