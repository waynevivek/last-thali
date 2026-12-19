import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { createAwsBriefWriter } from "../src/briefAws.mjs";

const PICKUP = { id: "pickup-1", quantity: 30 };
const LISTING = {
  address: "Royal Orchid Lawn, Gate 2, Rohini",
  gateNote: "Ask for Ramesh at service gate",
  preparedAt: "2026-12-18T16:30:00.000Z",
  pickupBy: "2026-12-18T18:45:00.000Z",
};
const LIVE_TEXT =
  "Gate 2 par aaiye; pickup cutoff 18:45 IST hai.\n" +
  "Sealed veg boxes check karein aur shelter ka 4-digit code confirm karein.";

describe("AWS pickup brief writer (Issue #9)", () => {
  it("writes a two-line brief, synthesizes Kajal neural audio, and uploads an MP3 to S3", async () => {
    const calls = {};
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      modelId: "test-model",
      bedrockClient: {
        async send(command) {
          calls.bedrock = command;
          return { output: { message: { content: [{ text: `  ${LIVE_TEXT}  ` }] } } };
        },
      },
      pollyClient: {
        async send(command) {
          calls.polly = command;
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: {
        async send(command) {
          calls.s3 = command;
          return {};
        },
      },
      signGetObjectUrl: async (_client, command, options) => {
        calls.getObject = command;
        calls.signOptions = options;
        return `https://signed.example/${command.input.Key}`;
      },
      newId: () => "audio-1",
    });

    const result = await writer({ pickup: PICKUP, listing: LISTING });

    assert.deepEqual(result, {
      text: LIVE_TEXT,
      audioUrl: "https://signed.example/briefs/pickup-1-audio-1.mp3",
      cached: false,
    });
    assert.ok(calls.bedrock instanceof ConverseCommand);
    assert.equal(calls.bedrock.input.modelId, "test-model");
    const prompt = calls.bedrock.input.messages[0].content[0].text;
    assert.match(prompt, /Royal Orchid Lawn, Gate 2, Rohini/);
    assert.match(prompt, /Ask for Ramesh at service gate/);
    assert.match(prompt, /2026-12-18T16:30:00.000Z/);
    assert.match(prompt, /2026-12-18T18:45:00.000Z/);
    assert.match(prompt, /exactly two crisp, short lines/i);

    assert.ok(calls.polly instanceof SynthesizeSpeechCommand);
    assert.equal(calls.polly.input.Engine, "neural");
    assert.equal(calls.polly.input.VoiceId, "Kajal");
    assert.equal(calls.polly.input.LanguageCode, "hi-IN");
    assert.equal(calls.polly.input.OutputFormat, "mp3");
    assert.equal(calls.polly.input.Text, LIVE_TEXT);

    assert.ok(calls.s3 instanceof PutObjectCommand);
    assert.equal(calls.s3.input.Bucket, "last-thali-audio");
    assert.equal(calls.s3.input.Key, "briefs/pickup-1-audio-1.mp3");
    assert.equal(calls.s3.input.ContentType, "audio/mpeg");
    assert.equal(calls.s3.input.ContentDisposition, "inline");
    assert.deepEqual(calls.s3.input.Body, Buffer.from("mp3-data"));
    assert.ok(calls.getObject instanceof GetObjectCommand);
    assert.deepEqual(calls.getObject.input, {
      Bucket: "last-thali-audio",
      Key: "briefs/pickup-1-audio-1.mp3",
    });
    assert.equal(calls.signOptions.expiresIn, 3600);

    const fallbackAudioUrl = await writer.fallbackAudioUrl();
    assert.equal(
      fallbackAudioUrl,
      "https://signed.example/briefs/pickup-brief-fallback.mp3"
    );
    assert.deepEqual(calls.getObject.input, {
      Bucket: "last-thali-audio",
      Key: "briefs/pickup-brief-fallback.mp3",
    });
  });

  it("passes the 4-second timeout abort signal to each AWS request", async () => {
    const signals = [];
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockClient: {
        async send(_command, options) {
          signals.push(options.abortSignal);
          return { output: { message: { content: [{ text: LIVE_TEXT }] } } };
        },
      },
      pollyClient: {
        async send(_command, options) {
          signals.push(options.abortSignal);
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: {
        async send(_command, options) {
          signals.push(options.abortSignal);
          return {};
        },
      },
      signGetObjectUrl: async () => "https://signed.example/brief.mp3",
    });
    const abortController = new AbortController();

    await writer({ pickup: PICKUP, listing: LISTING, signal: abortController.signal });

    assert.equal(signals.length, 3);
    assert.ok(signals.every((signal) => signal === abortController.signal));
  });

  it("keeps the generated text brief when signing its MP3 URL fails", async () => {
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockClient: {
        async send() {
          return { output: { message: { content: [{ text: LIVE_TEXT }] } } };
        },
      },
      pollyClient: {
        async send() {
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: { async send() { return {}; } },
      signGetObjectUrl: async () => {
        throw new Error("signing unavailable");
      },
    });

    assert.deepEqual(await writer({ pickup: PICKUP, listing: LISTING }), {
      text: LIVE_TEXT,
      audioUrl: null,
      cached: false,
    });
  });
});
