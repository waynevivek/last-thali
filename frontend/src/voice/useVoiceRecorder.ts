import { useEffect, useRef, useState } from "react";
import type { MediaFormat } from "../types";
import {
  MAX_VOICE_RECORDING_MS,
  blobToBase64,
  mediaFormatForMime,
  pickRecorderMimeType,
} from "./voiceAudio";

export type RecorderStatus = "idle" | "requesting" | "recording" | "error";

export interface VoiceRecordingResult {
  base64: string;
  mediaFormat: MediaFormat;
  mimeType: string;
  durationMs: number;
}

export interface UseVoiceRecorderOptions {
  maxDurationMs?: number;
  onComplete: (result: VoiceRecordingResult) => void;
}

export function useVoiceRecorder({
  maxDurationMs = MAX_VOICE_RECORDING_MS,
  onComplete,
}: UseVoiceRecorderOptions) {
  const [status, setStatus] = useState<RecorderStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState(
    Math.ceil(maxDurationMs / 1000)
  );

  const mountedRef = useRef(true);
  const onCompleteRef = useRef(onComplete);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const discardRef = useRef(false);
  const startedAtRef = useRef<number | null>(null);
  const autoStopRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tickRef = useRef<ReturnType<typeof setInterval> | null>(null);

  onCompleteRef.current = onComplete;

  function clearTimers() {
    if (autoStopRef.current !== null) {
      clearTimeout(autoStopRef.current);
      autoStopRef.current = null;
    }
    if (tickRef.current !== null) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }

  function releaseStream() {
    const stream = streamRef.current;
    streamRef.current = null;
    recorderRef.current = null;
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
    }
  }

  function finishFromRecorder(recorder: MediaRecorder, fallbackMime: string) {
    const discard = discardRef.current;
    discardRef.current = false;
    const chunks = chunksRef.current;
    chunksRef.current = [];
    const durationMs =
      startedAtRef.current === null ? 0 : Date.now() - startedAtRef.current;
    startedAtRef.current = null;

    clearTimers();
    releaseStream();
    if (!mountedRef.current) return;
    setStatus("idle");
    setRemainingSeconds(Math.ceil(maxDurationMs / 1000));
    if (discard) return;

    const mimeType = recorder.mimeType || fallbackMime || "audio/webm";
    const mediaFormat =
      mediaFormatForMime(mimeType) ?? mediaFormatForMime(fallbackMime);
    if (!mediaFormat) {
      setStatus("error");
      setError(
        "This browser recorded an unsupported audio format. Type manually instead."
      );
      return;
    }
    if (chunks.length === 0) {
      setStatus("error");
      setError("Recording was empty. Try again or type manually.");
      return;
    }

    const blob = new Blob(chunks, { type: mimeType });
    void blobToBase64(blob)
      .then((base64) => {
        if (!mountedRef.current) return;
        onCompleteRef.current({ base64, mediaFormat, mimeType, durationMs });
      })
      .catch(() => {
        if (!mountedRef.current) return;
        setStatus("error");
        setError("Could not read the recording. Type manually instead.");
      });
  }

  async function start() {
    setError(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === "undefined"
    ) {
      setStatus("error");
      setError(
        "Voice recording is not supported in this browser. Type manually instead."
      );
      return;
    }

    setStatus("requesting");
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (!mountedRef.current) return;
      setStatus("error");
      setError("Microphone permission denied or unavailable. Type manually instead.");
      return;
    }

    if (!mountedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    const preferredMime = pickRecorderMimeType();
    let recorder: MediaRecorder;
    try {
      recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setStatus("error");
      setError("Could not start voice recording. Type manually instead.");
      return;
    }

    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    discardRef.current = false;
    startedAtRef.current = Date.now();

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        chunksRef.current.push(event.data);
      }
    };
    recorder.onerror = () => {
      clearTimers();
      releaseStream();
      if (!mountedRef.current) return;
      setStatus("error");
      setError("Voice recording failed. Try again or type manually.");
    };
    recorder.onstop = () => finishFromRecorder(recorder, preferredMime ?? "");

    try {
      recorder.start();
    } catch {
      clearTimers();
      releaseStream();
      setStatus("error");
      setError("Could not start voice recording. Type manually instead.");
      return;
    }

    setStatus("recording");
    setRemainingSeconds(Math.ceil(maxDurationMs / 1000));
    tickRef.current = setInterval(() => {
      if (startedAtRef.current === null) return;
      const elapsed = Date.now() - startedAtRef.current;
      const left = Math.max(0, Math.ceil((maxDurationMs - elapsed) / 1000));
      if (mountedRef.current) setRemainingSeconds(left);
    }, 250);
    autoStopRef.current = setTimeout(() => {
      const active = recorderRef.current;
      if (active && active.state !== "inactive") {
        active.stop();
      }
    }, maxDurationMs);
  }

  function stop() {
    const recorder = recorderRef.current;
    clearTimers();
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      releaseStream();
      setStatus("idle");
    }
  }

  function cancel() {
    discardRef.current = true;
    const recorder = recorderRef.current;
    clearTimers();
    if (recorder && recorder.state !== "inactive") {
      recorder.stop();
    } else {
      releaseStream();
      if (mountedRef.current) {
        setStatus("idle");
        setRemainingSeconds(Math.ceil(maxDurationMs / 1000));
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      discardRef.current = true;
      clearTimers();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop();
        } catch {
          // Ignore teardown errors from an already-closed recorder.
        }
      }
      const stream = streamRef.current;
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
      streamRef.current = null;
      recorderRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { status, error, remainingSeconds, start, stop, cancel };
}
