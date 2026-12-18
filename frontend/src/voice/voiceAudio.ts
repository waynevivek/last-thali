import type { MediaFormat } from "../types";

export const MAX_VOICE_RECORDING_MS = 15_000;
export const MAX_VOICE_AUDIO_BYTES = 4 * 1024 * 1024;

export function mediaFormatForMime(mimeType: string): MediaFormat | null {
  const normalized = String(mimeType ?? "").toLowerCase().split(";")[0].trim();
  if (!normalized) return null;
  if (normalized.includes("webm")) return "webm";
  if (normalized.includes("mp4") || normalized.includes("m4a")) return "mp4";
  if (normalized.includes("ogg")) return "ogg";
  if (normalized.includes("wav") || normalized.includes("wave")) return "wav";
  return null;
}

const CANDIDATE_RECORDER_MIME_TYPES = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/mp4",
  "audio/ogg;codecs=opus",
];

export function pickRecorderMimeType(): string | undefined {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof MediaRecorder.isTypeSupported !== "function"
  ) {
    return undefined;
  }
  return CANDIDATE_RECORDER_MIME_TYPES.find((mime) =>
    MediaRecorder.isTypeSupported(mime)
  );
}

export function blobToBase64(blob: Blob): Promise<string> {
  if (typeof FileReader !== "undefined") {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === "string" ? reader.result : "";
        const comma = result.indexOf(",");
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = () => reject(new Error("Could not read audio blob."));
      reader.readAsDataURL(blob);
    });
  }

  return blob.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  });
}
