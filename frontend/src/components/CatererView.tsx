import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  DemoProfile,
  LastThaliApi,
  Listing,
  ListingDraft,
  ListingSource,
} from "../types";
import { SAMPLE_DRAFT_TAG, createSampleVoiceDraft } from "../voice/sampleVoiceDraft";
import { useVoiceRecorder } from "../voice/useVoiceRecorder";
import {
  canUseSampleNote,
  createInitialVoicePollingState,
  startVoicePolling,
  type VoicePollingController,
  type VoicePollingState,
} from "../voice/voicePolling";

const FIELD_LABELS: Record<string, string> = {
  foodType: "food description",
  quantity: "meal count",
  preparedAt: "prepared time",
  pickupBy: "pickup cutoff",
  address: "pickup address",
  gateNote: "gate note",
  lat: "latitude",
  lng: "longitude",
  veg: "vegetarian check",
  sealed: "sealed check",
};

const PROGRESS_STEPS = ["Uploading", "Transcribing", "Drafting"] as const;

interface DraftMeta {
  source: "voice" | "sample";
  jobId: string;
  transcript: string;
  tag?: string;
  confidence: Record<string, number>;
  lowConfidenceFields: string[];
  lat: number;
  lng: number;
}

interface StoredCatererDraft {
  fields: {
    foodType: string;
    quantity: string;
    preparedAt: string;
    pickupBy: string;
    address: string;
    gateNote: string;
    mode: "voice" | "manual";
  };
  checklist: { sealed: boolean; veg: boolean };
  listingSource: ListingSource;
  draftMeta: DraftMeta | null;
}

function catererDraftKey(profileId: string): string {
  return `last-thali:caterer-draft:${profileId}`;
}

function readCatererDraft(profileId: string): StoredCatererDraft | null {
  try {
    const saved = sessionStorage.getItem(catererDraftKey(profileId));
    return saved ? (JSON.parse(saved) as StoredCatererDraft) : null;
  } catch {
    return null;
  }
}

function toLocalInputValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isoToLocalInputValue(iso: string): string | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return toLocalInputValue(new Date(ms));
}

function defaultTimes() {
  const now = new Date();
  const prepared = new Date(now.getTime() - 20 * 60_000);
  const cutoff = new Date(now.getTime() + 90 * 60_000);
  return {
    preparedAt: toLocalInputValue(prepared),
    pickupBy: toLocalInputValue(cutoff),
  };
}

function fieldLabel(field: string): string {
  return FIELD_LABELS[field] ?? field;
}

function progressIndex(stage: VoicePollingState["stage"]): number {
  if (stage === "uploading") return 0;
  if (stage === "transcribing") return 1;
  if (stage === "drafting") return 2;
  return 3;
}

interface CatererViewProps {
  api: LastThaliApi;
  profile: DemoProfile;
  onCreated: (listing: Listing) => void;
}

export function CatererView({ api, profile, onCreated }: CatererViewProps) {
  const defaults = defaultTimes();
  const [savedDraft] = useState(() => readCatererDraft(profile.id));
  const [foodType, setFoodType] = useState(
    savedDraft?.fields?.foodType ?? "Veg wedding thalis (dal, paneer, roti, rice)"
  );
  const [quantity, setQuantity] = useState(savedDraft?.fields?.quantity ?? "80");
  const [preparedAt, setPreparedAt] = useState(
    savedDraft?.fields?.preparedAt ?? defaults.preparedAt
  );
  const [pickupBy, setPickupBy] = useState(
    savedDraft?.fields?.pickupBy ?? defaults.pickupBy
  );
  const [address, setAddress] = useState(savedDraft?.fields?.address ?? profile.address);
  const [gateNote, setGateNote] = useState(
    savedDraft?.fields?.gateNote ?? "Service Gate 2, ask for banquet supervisor"
  );
  const [sealed, setSealed] = useState(savedDraft?.checklist?.sealed ?? false);
  const [veg, setVeg] = useState(savedDraft?.checklist?.veg ?? false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<Listing | null>(null);

  const [mode, setMode] = useState<"voice" | "manual">(
    savedDraft?.fields?.mode ?? "voice"
  );
  const [listingSource, setListingSource] = useState<ListingSource>(
    savedDraft?.listingSource ?? "manual"
  );
  const [draftMeta, setDraftMeta] = useState<DraftMeta | null>(
    savedDraft?.draftMeta ?? null
  );
  const draftMetaRef = useRef<DraftMeta | null>(savedDraft?.draftMeta ?? null);
  const [restoredDraftHint, setRestoredDraftHint] = useState(Boolean(savedDraft));
  const [draftDirty, setDraftDirty] = useState(Boolean(savedDraft));
  const suppressDraftPersistenceRef = useRef(false);
  const submitInFlightRef = useRef(false);
  const [voiceState, setVoiceState] = useState<VoicePollingState>(() =>
    createInitialVoicePollingState()
  );
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const [speechLang, setSpeechLang] = useState<"hi-IN" | "en-IN">("hi-IN");
  const [speechListening, setSpeechListening] = useState(false);
  const voiceControllerRef = useRef<VoicePollingController | null>(null);
  const handledReadyRef = useRef<string | null>(null);

  function markDraftDirty() {
    suppressDraftPersistenceRef.current = false;
    setDraftDirty(true);
    setSuccess(null);
  }

  const checklistComplete = sealed && veg && preparedAt.trim().length > 0;

  function updateDraftMeta(meta: DraftMeta | null) {
    draftMetaRef.current = meta;
    setDraftMeta(meta);
  }

  function applyDraft(draft: ListingDraft, meta: DraftMeta) {
    markDraftDirty();
    setFoodType(draft.foodType ?? "");
    setQuantity(Number.isFinite(draft.quantity) ? String(draft.quantity) : "");
    setPreparedAt((previous) => isoToLocalInputValue(draft.preparedAt) ?? previous);
    setPickupBy((previous) => isoToLocalInputValue(draft.pickupBy) ?? previous);
    setAddress(draft.address ?? "");
    setGateNote(draft.gateNote ?? "");
    updateDraftMeta(meta);
  }

  const recorder = useVoiceRecorder({
    onComplete: (recording) => {
      beginVoiceJob(recording.base64, recording.mediaFormat);
    },
  });

  useEffect(() => {
    return () => {
      voiceControllerRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    const key = catererDraftKey(profile.id);
    if (suppressDraftPersistenceRef.current || success) {
      try {
        sessionStorage.removeItem(key);
      } catch {
        // Keep posting usable if browser storage is unavailable.
      }
      return;
    }
    if (!draftDirty) return;
    const saved: StoredCatererDraft = {
      fields: { foodType, quantity, preparedAt, pickupBy, address, gateNote, mode },
      checklist: { sealed, veg },
      listingSource,
      draftMeta,
    };
    try {
      sessionStorage.setItem(key, JSON.stringify(saved));
    } catch {
      // Keep the form usable if the tab has no session storage quota.
    }
  }, [
    profile.id,
    success,
    draftDirty,
    foodType,
    quantity,
    preparedAt,
    pickupBy,
    address,
    gateNote,
    mode,
    sealed,
    veg,
    listingSource,
    draftMeta,
  ]);

  useEffect(() => {
    if (voiceState.stage !== "ready" || !voiceState.result) return;
    const ready = voiceState.result;
    const key = `${ready.jobId}:ready`;
    if (handledReadyRef.current === key) return;
    handledReadyRef.current = key;

    const replacedSample = draftMetaRef.current?.source === "sample";
    applyDraft(ready.draft, {
      source: "voice",
      jobId: ready.jobId,
      transcript: ready.transcript,
      confidence: ready.confidence,
      lowConfidenceFields: [...ready.lowConfidenceFields],
      lat: ready.draft.lat,
      lng: ready.draft.lng,
    });
    setListingSource("voice");
    setMode("voice");
    setVoiceNotice(
      replacedSample
        ? "Live voice draft arrived and replaced the sample demo draft. Review the fields and complete the safety checklist."
        : "Voice draft ready — review highlighted fields, edit if needed, and complete the human safety checklist."
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceState.stage, voiceState.result]);

  function beginVoiceJob(audioBase64: string, mediaFormat: "webm" | "mp4" | "wav" | "ogg") {
    markDraftDirty();
    voiceControllerRef.current?.cancel();
    handledReadyRef.current = null;
    updateDraftMeta(null);
    setListingSource("manual");
    setVoiceNotice(null);
    setError(null);
    setSuccess(null);

    const controller = startVoicePolling({
      api,
      audioBase64,
      mediaFormat,
      catererId: profile.id,
      onState: (state) => setVoiceState(state),
    });
    voiceControllerRef.current = controller;
  }

  async function startSpeechRecognition() {
    type SpeechResult = { transcript: string };
    type Recognition = { lang: string; interimResults: boolean; onresult: ((event: { results: ArrayLike<ArrayLike<SpeechResult>> }) => void) | null; onerror: (() => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
    const speechWindow = window as typeof window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
    const RecognitionCtor = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!RecognitionCtor) { setError("Browser speech recognition is unavailable. Record a note or type manually."); return; }
    const recognition = new RecognitionCtor();
    recognition.lang = speechLang;
    recognition.interimResults = false;
    setSpeechListening(true);
    recognition.onend = () => setSpeechListening(false);
    recognition.onerror = () => { setSpeechListening(false); setError("Speech recognition failed. Try recording or type manually."); };
    recognition.onresult = async (event) => {
      const transcript = event.results[0]?.[0]?.transcript?.trim();
      if (!transcript) return;
      markDraftDirty();
      try {
        const { jobId } = await api.startVoiceJob({ transcript, catererId: profile.id });
        const job = await api.getVoiceJob(jobId);
        if (job.status === "ready") setVoiceState({ ...createInitialVoicePollingState(), stage: "ready", jobId, result: job });
        else setVoiceNotice("Transcript received. Please wait for the draft.");
      } catch (err) { setError(err instanceof Error ? err.message : "Could not create a transcript draft."); }
    };
    recognition.start();
  }

  function switchToManual() {
    markDraftDirty();
    recorder.cancel();
    voiceControllerRef.current?.cancel();
    voiceControllerRef.current = null;
    handledReadyRef.current = null;
    setVoiceState(createInitialVoicePollingState());
    setMode("manual");
    updateDraftMeta(null);
    setListingSource("manual");
    setVoiceNotice(null);
    setError(null);
  }

  function handleUseSampleNote() {
    const sample = createSampleVoiceDraft(new Date(), {
      lat: profile.lat,
      lng: profile.lng,
      address: profile.address,
    });
    applyDraft(sample.draft, {
      source: "sample",
      jobId: sample.jobId,
      transcript: sample.transcript,
      tag: sample.tag,
      confidence: sample.confidence,
      lowConfidenceFields: [...sample.lowConfidenceFields],
      lat: sample.draft.lat,
      lng: sample.draft.lng,
    });
    setListingSource("sample");
    setMode("voice");
    setVoiceNotice(
      "Sample demo draft loaded. Live voice polling continues in the background until 35s — edit fields and complete the safety checklist before posting."
    );
  }

  async function handleStartRecording() {
    markDraftDirty();
    setError(null);
    setSuccess(null);
    setVoiceNotice(null);
    voiceControllerRef.current?.cancel();
    voiceControllerRef.current = null;
    handledReadyRef.current = null;
    setVoiceState(createInitialVoicePollingState());
    updateDraftMeta(null);
    setListingSource("manual");
    await recorder.start();
  }

  function handleCancelRecording() {
    recorder.cancel();
    setVoiceNotice(null);
  }

  function clearLowConfidence(field: string) {
    const meta = draftMetaRef.current;
    if (!meta || !meta.lowConfidenceFields.includes(field)) return;
    updateDraftMeta({
      ...meta,
      lowConfidenceFields: meta.lowConfidenceFields.filter((item) => item !== field),
    });
  }

  function isLowConfidence(field: string): boolean {
    return draftMeta?.lowConfidenceFields.includes(field) ?? false;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    setError(null);
    setSuccess(null);

    if (!sealed || !veg) {
      setError("Confirm both sealed containers and vegetarian food before posting.");
      submitInFlightRef.current = false;
      return;
    }

    const parsedQty = Number.parseInt(quantity, 10);
    if (!Number.isInteger(parsedQty) || parsedQty < 1) {
      setError("Enter a valid meal count (whole number >= 1).");
      submitInFlightRef.current = false;
      return;
    }

    const preparedDate = new Date(preparedAt);
    const cutoffDate = new Date(pickupBy);
    if (
      !Number.isFinite(preparedDate.getTime()) ||
      !Number.isFinite(cutoffDate.getTime())
    ) {
      setError("Enter valid prepared time and pickup cutoff.");
      submitInFlightRef.current = false;
      return;
    }

    const meta = draftMetaRef.current;
    setSubmitting(true);
    try {
      const created = await api.createListing({
        catererId: profile.id,
        catererName: profile.name,
        foodType,
        quantity: parsedQty,
        preparedAt: preparedDate.toISOString(),
        pickupBy: cutoffDate.toISOString(),
        address,
        gateNote: gateNote.trim() || undefined,
        lat: meta?.lat ?? profile.lat,
        lng: meta?.lng ?? profile.lng,
        sealed: true,
        veg: true,
        source: listingSource,
        transcriptKey:
          meta?.source === "voice"
            ? `voice-jobs/${meta.jobId}.json`
            : undefined,
      });
      suppressDraftPersistenceRef.current = true;
      setDraftDirty(false);
      setRestoredDraftHint(false);
      setSuccess(created);
      setSealed(false);
      setVeg(false);
      voiceControllerRef.current?.cancel();
      voiceControllerRef.current = null;
      handledReadyRef.current = null;
      setVoiceState(createInitialVoicePollingState());
      updateDraftMeta(null);
      setVoiceNotice(null);
      setListingSource("manual");
      onCreated(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post listing.");
    } finally {
      setSubmitting(false);
      submitInFlightRef.current = false;
    }
  }

  const voiceActive =
    voiceState.stage === "uploading" ||
    voiceState.stage === "transcribing" ||
    voiceState.stage === "drafting";
  const stageIndex = progressIndex(voiceState.stage);
  const showSampleFallback = mode === "voice" && canUseSampleNote(voiceState);
  const headerPill =
    draftMeta?.source === "sample"
      ? SAMPLE_DRAFT_TAG
      : mode === "manual"
        ? "Manual entry"
        : draftMeta?.source === "voice"
          ? "Voice draft"
          : "Voice note";

  return (
    <section className="card">
      <div className="section-head">
        <h2>Post surplus meals</h2>
        {restoredDraftHint && (
          <span className="draft-restored" role="status">Restored draft</span>
        )}
        <span
          className={`pill ${draftMeta?.source === "sample" ? "pill-sample" : "pill-muted"}`}
        >
          {headerPill}
        </span>
      </div>
      <p className="muted">
        Speak in Hinglish for 15 seconds or type manually. AI drafts the listing;
        you edit highlighted fields and stay in control of the human safety
        checklist.
      </p>

      <div className="mode-toggle" role="tablist" aria-label="Listing input mode">
        <button
          type="button"
          role="tab"
          aria-selected={mode === "voice"}
          className={`mode-btn ${mode === "voice" ? "active" : ""}`}
          onClick={() => {
            markDraftDirty();
            setMode("voice");
          }}
        >
          Voice note (15s)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === "manual"}
          className={`mode-btn ${mode === "manual" ? "active" : ""}`}
          onClick={switchToManual}
        >
          Type manually
        </button>
      </div>

      {mode === "voice" && (
        <div className="voice-panel">
          {draftMeta?.source === "sample" && (
            <div className="sample-banner" role="status">
              <strong>{draftMeta.tag ?? SAMPLE_DRAFT_TAG}</strong>
              <p className="muted">
                Cached fallback draft — edit any field and complete the human
                safety checklist before posting.
              </p>
              <p className="transcript-text">
                Sample transcript: {draftMeta.transcript}
              </p>
            </div>
          )}

          {draftMeta?.source === "voice" && (
            <div className="transcript-box">
              <span className="transcript-label">Hinglish transcript</span>
              <p>{draftMeta.transcript}</p>
            </div>
          )}

          {voiceNotice && (
            <div className="alert alert-info" role="status">
              {voiceNotice}
            </div>
          )}

          {recorder.error && (
            <div className="alert alert-error">
              {recorder.error}{" "}
              <button
                type="button"
                className="link-btn"
                onClick={switchToManual}
              >
                Type manually instead
              </button>
            </div>
          )}

          {voiceState.stage !== "idle" &&
            voiceState.stage !== "failed" &&
            voiceState.stage !== "timed_out" && (
              <div className="voice-progress-wrap">
                <ol className="voice-progress" aria-label="Voice draft progress">
                  {PROGRESS_STEPS.map((label, index) => {
                    const status =
                      voiceState.stage === "ready" || index < stageIndex
                        ? "done"
                        : index === stageIndex
                          ? "active"
                          : "pending";
                    return (
                      <li
                        key={label}
                        className={`progress-step ${status}`}
                        aria-current={status === "active" ? "step" : undefined}
                      >
                        {label}
                      </li>
                    );
                  })}
                </ol>
                {voiceActive && (
                  <div className="voice-status">
                    <span>
                      {voiceState.stage === "uploading"
                        ? "Uploading voice note…"
                        : voiceState.stage === "transcribing"
                          ? "Transcribing Hinglish voice note (hi-IN / en-IN)…"
                          : "Drafting listing with Bedrock…"}
                    </span>
                    <span>
                      {Math.floor(voiceState.elapsedMs / 1000)}s / 35s
                    </span>
                  </div>
                )}
              </div>
            )}

          {showSampleFallback && (
            <div className="sample-fallback">
              {voiceActive && (
                <p className="muted">
                  Taking longer than 20s? Load the cached sample draft while
                  live polling keeps running up to 35s.
                </p>
              )}
              {voiceState.timedOut && (
                <div className="alert alert-warn">
                  Voice processing timed out after 35s. Use the sample note or
                  type manually — nothing posts until you confirm the safety
                  checklist.
                </div>
              )}
              {voiceState.stage === "failed" && (
                <div className="alert alert-error">
                  {voiceState.error ?? "Voice processing failed."}
                </div>
              )}
              <div className="voice-actions">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleUseSampleNote}
                >
                  Use sample note
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={switchToManual}
                >
                  Type manually instead
                </button>
              </div>
            </div>
          )}

          <div className="voice-recorder">
            <div className="voice-actions">
              <label>Recognition language <select value={speechLang} onChange={(e) => setSpeechLang(e.target.value as "hi-IN" | "en-IN")}><option value="hi-IN">Hindi / Hinglish</option><option value="en-IN">Indian English</option></select></label>
              <button type="button" className="btn-secondary" onClick={() => void startSpeechRecognition()} disabled={speechListening || voiceActive}>{speechListening ? "Listening…" : "Speak live"}</button>
            </div>
            {recorder.status === "recording" ? (
              <div className="recorder-live">
                <div className="recorder-status">
                  <span className="rec-dot" aria-hidden="true" />
                  <strong>Recording… {recorder.remainingSeconds}s left</strong>
                </div>
                <div className="voice-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={recorder.stop}
                  >
                    Stop &amp; draft
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleCancelRecording}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={switchToManual}
                  >
                    Type manually
                  </button>
                </div>
              </div>
            ) : (
              <div className="voice-actions">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => void handleStartRecording()}
                  disabled={recorder.status === "requesting" || voiceActive}
                >
                  {recorder.status === "requesting"
                    ? "Requesting microphone…"
                    : voiceActive
                      ? "Processing voice note…"
                      : draftMeta
                        ? "Record another 15s note"
                        : "Record 15s voice note"}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={switchToManual}
                >
                  Type manually
                </button>
              </div>
            )}
            {recorder.status !== "recording" && (
              <p className="muted voice-hint">
                Up to 15s in Hinglish. Chrome records webm, Safari records mp4.
                Typed fallback is always one tap away.
              </p>
            )}
          </div>
        </div>
      )}

      {draftMeta && draftMeta.lowConfidenceFields.length > 0 && (
        <div className="alert alert-warn low-summary">
          Low confidence — please check:{" "}
          {draftMeta.lowConfidenceFields.map(fieldLabel).join(", ")}.
        </div>
      )}

      <form className="stack" onSubmit={handleSubmit} onChange={markDraftDirty}>
        <label
          className={`field ${isLowConfidence("foodType") ? "low-confidence" : ""}`}
        >
          <span className="field-label">
            Food description
            {isLowConfidence("foodType") && (
              <em className="low-badge">Low confidence</em>
            )}
          </span>
          <input
            type="text"
            value={foodType}
            onChange={(e) => {
              setFoodType(e.target.value);
              clearLowConfidence("foodType");
            }}
            required
          />
        </label>

        <div className="row-2">
          <label
            className={`field ${isLowConfidence("quantity") ? "low-confidence" : ""}`}
          >
            <span className="field-label">
              Meals available
              {isLowConfidence("quantity") && (
                <em className="low-badge">Low confidence</em>
              )}
            </span>
            <input
              type="number"
              min={1}
              step={1}
              value={quantity}
              onChange={(e) => {
                setQuantity(e.target.value);
                clearLowConfidence("quantity");
              }}
              required
            />
          </label>
          <label
            className={`field ${isLowConfidence("preparedAt") ? "low-confidence" : ""}`}
          >
            <span className="field-label">
              Prepared at
              {isLowConfidence("preparedAt") && (
                <em className="low-badge">Low confidence</em>
              )}
            </span>
            <input
              type="datetime-local"
              value={preparedAt}
              onChange={(e) => {
                setPreparedAt(e.target.value);
                clearLowConfidence("preparedAt");
              }}
              required
            />
          </label>
        </div>

        <label
          className={`field ${isLowConfidence("pickupBy") ? "low-confidence" : ""}`}
        >
          <span className="field-label">
            Pickup cutoff
            {isLowConfidence("pickupBy") && (
              <em className="low-badge">Low confidence</em>
            )}
          </span>
          <input
            type="datetime-local"
            value={pickupBy}
            onChange={(e) => {
              setPickupBy(e.target.value);
              clearLowConfidence("pickupBy");
            }}
            required
          />
        </label>

        <label
          className={`field ${isLowConfidence("address") ? "low-confidence" : ""}`}
        >
          <span className="field-label">
            Pickup address
            {isLowConfidence("address") && (
              <em className="low-badge">Low confidence</em>
            )}
          </span>
          <input
            type="text"
            value={address}
            onChange={(e) => {
              setAddress(e.target.value);
              clearLowConfidence("address");
            }}
            required
          />
        </label>

        <label
          className={`field ${isLowConfidence("gateNote") ? "low-confidence" : ""}`}
        >
          <span className="field-label">
            Gate / landmark note
            {isLowConfidence("gateNote") && (
              <em className="low-badge">Low confidence</em>
            )}
          </span>
          <input
            type="text"
            value={gateNote}
            onChange={(e) => {
              setGateNote(e.target.value);
              clearLowConfidence("gateNote");
            }}
            placeholder="Gate number or contact name"
          />
        </label>

        <fieldset className="checklist">
          <legend>Human safety checklist (required)</legend>
          <label className="check-row">
            <input
              type="checkbox"
              checked={sealed}
              onChange={(e) => setSealed(e.target.checked)}
            />
            <span>Untouched and packed in sealed containers</span>
          </label>
          <label className="check-row">
            <input
              type="checkbox"
              checked={veg}
              onChange={(e) => setVeg(e.target.checked)}
            />
            <span>100% vegetarian food confirmed</span>
          </label>
          <div className="check-status">
            {checklistComplete
              ? "Ready to post — prepared time recorded."
              : "Tick both checks and confirm prepared time to enable posting."}
          </div>
        </fieldset>

        {error && <div className="alert alert-error">{error}</div>}
        {success && (
          <div className="alert alert-ok">
            Posted <strong>{success.remaining} meals</strong> ({success.foodType}).
            Switch to a Shelter tab to see it sorted by cutoff.
          </div>
        )}

        <button
          type="submit"
          className="btn-primary"
          disabled={submitting || !checklistComplete}
        >
          {submitting ? "Posting…" : "Confirm & post listing"}
        </button>
      </form>
    </section>
  );
}
