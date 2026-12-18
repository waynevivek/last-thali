import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  GetTranscriptionJobCommand,
  StartTranscriptionJobCommand,
  TranscribeClient,
} from "@aws-sdk/client-transcribe";

const DEFAULT_REGION = process.env.AWS_REGION || "ap-south-1";
const DEFAULT_MODEL_ID =
  process.env.BEDROCK_MODEL_ID || "apac.anthropic.claude-3-haiku-20240307-v1:0";

export function transcribeJobName(jobId) {
  return `lastthali-${String(jobId).replace(/[^a-zA-Z0-9_-]/g, "-")}`.slice(0, 200);
}

function s3KeyFromTranscriptUri(uri, jobName, bucket) {
  if (typeof uri === "string" && uri.startsWith("s3://")) {
    const rest = uri.slice("s3://".length);
    const slash = rest.indexOf("/");
    if (slash > 0) return rest.slice(slash + 1);
  }
  if (typeof uri === "string" && uri.startsWith("https://")) {
    try {
      const url = new URL(uri);
      let key = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
      if (bucket && key.startsWith(`${bucket}/`)) {
        key = key.slice(bucket.length + 1);
      }
      if (key) return key;
    } catch {
      // Fall through to the default key.
    }
  }
  return `${jobName}.json`;
}

export function createAwsTranscribe({
  bucket = process.env.AUDIO_BUCKET,
  region = DEFAULT_REGION,
  client = new TranscribeClient({ region }),
  s3 = new S3Client({ region }),
} = {}) {
  async function startTranscription({ jobId, mediaFormat, audioKey }) {
    const jobName = transcribeJobName(jobId);
    await client.send(
      new StartTranscriptionJobCommand({
        TranscriptionJobName: jobName,
        IdentifyLanguage: true,
        LanguageOptions: ["hi-IN", "en-IN"],
        MediaFormat: mediaFormat,
        Media: { MediaFileUri: `s3://${bucket}/${audioKey}` },
        OutputBucketName: bucket,
      })
    );
    return { jobName };
  }

  async function getTranscription({ jobId }) {
    const jobName = transcribeJobName(jobId);
    const res = await client.send(
      new GetTranscriptionJobCommand({ TranscriptionJobName: jobName })
    );
    const job = res.TranscriptionJob;
    const status = job?.TranscriptionJobStatus;

    if (status === "FAILED") {
      return {
        status: "FAILED",
        message: job?.FailureReason || "Transcription failed.",
      };
    }
    if (status !== "COMPLETED") {
      return { status: status === "IN_PROGRESS" ? "IN_PROGRESS" : "QUEUED" };
    }

    const transcriptKey = s3KeyFromTranscriptUri(
      job?.Transcript?.TranscriptFileUri,
      jobName,
      bucket
    );
    const object = await s3.send(
      new GetObjectCommand({ Bucket: bucket, Key: transcriptKey })
    );
    const raw = await object.Body.transformToString();
    const parsed = JSON.parse(raw);
    const transcript = Array.isArray(parsed?.results?.transcripts)
      ? parsed.results.transcripts.map((t) => t.transcript ?? "").join(" ").trim()
      : String(parsed?.transcript ?? "").trim();
    return { status: "COMPLETED", transcript };
  }

  return { startTranscription, getTranscription };
}

function parseJsonObject(text) {
  const trimmed = String(text ?? "").trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("Bedrock did not return JSON.");
  }
  return JSON.parse(candidate.slice(start, end + 1));
}

function asString(value, fallback) {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function asIso(value, fallback) {
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return fallback;
}

export function normalizeExtractedDraft(raw, now = new Date()) {
  const draft = raw?.draft && typeof raw.draft === "object" ? raw.draft : raw ?? {};
  const preparedFallback = new Date(now.getTime() - 20 * 60_000).toISOString();
  const pickupFallback = new Date(now.getTime() + 90 * 60_000).toISOString();
  const quantity = Number.isInteger(draft.quantity)
    ? draft.quantity
    : Math.max(1, Math.round(Number(draft.quantity)) || 1);

  return {
    draft: {
      foodType: asString(draft.foodType, "Surplus vegetarian meals"),
      quantity: Math.max(1, quantity),
      preparedAt: asIso(draft.preparedAt, preparedFallback),
      pickupBy: asIso(draft.pickupBy, pickupFallback),
      address: asString(draft.address, "Pickup address to confirm"),
      gateNote: asString(draft.gateNote, ""),
      lat: Number.isFinite(Number(draft.lat)) ? Number(draft.lat) : 28.7041,
      lng: Number.isFinite(Number(draft.lng)) ? Number(draft.lng) : 77.1025,
      veg: draft.veg !== false,
      sealed: draft.sealed !== false,
    },
    confidence:
      raw?.confidence && typeof raw.confidence === "object"
        ? raw.confidence
        : {},
  };
}

export function createBedrockExtractor({
  region = DEFAULT_REGION,
  modelId = DEFAULT_MODEL_ID,
  client = new BedrockRuntimeClient({ region }),
  now = () => new Date(),
} = {}) {
  async function extractDraft({ transcript }) {
    const current = now();
    const prompt = [
      "You extract a surplus-food listing draft from a caterer's Hinglish voice transcript.",
      "Return ONLY JSON shaped like:",
      '{"draft":{"foodType":string,"quantity":integer,"preparedAt":ISO-8601,"pickupBy":ISO-8601,"address":string,"gateNote":string,"lat":number,"lng":number,"veg":boolean,"sealed":boolean},"confidence":{"foodType":0..1,"quantity":0..1,"preparedAt":0..1,"pickupBy":0..1,"address":0..1,"gateNote":0..1,"lat":0..1,"lng":0..1,"veg":0..1,"sealed":0..1}}',
      "The transcript may mix Hindi and English. Do not invent food safety claims.",
      "Times must be ISO-8601 in Asia/Kolkata unless the speaker is explicit.",
      `Current time: ${current.toISOString()}.`,
      `Transcript: ${transcript}`,
    ].join("\n");

    const res = await client.send(
      new ConverseCommand({
        modelId,
        messages: [{ role: "user", content: [{ text: prompt }] }],
        inferenceConfig: { maxTokens: 800, temperature: 0 },
      })
    );

    const text = (res.output?.message?.content ?? [])
      .map((part) => part.text ?? "")
      .join("");
    return normalizeExtractedDraft(parseJsonObject(text), current);
  }

  return { extractDraft };
}
