import { createAwsTranscribe, createBedrockExtractor } from "./voiceAws.mjs";
import { createS3VoiceStore } from "./voiceStore.mjs";

export function createVoiceRuntime() {
  return {
    voiceStore: createS3VoiceStore(),
    transcribe: createAwsTranscribe(),
    extractDraft: createBedrockExtractor().extractDraft,
  };
}
