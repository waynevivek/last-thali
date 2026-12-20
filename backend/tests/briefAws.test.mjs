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
    assert.match(prompt, /10:00 PM IST/);
    assert.match(prompt, /12:15 AM IST/);
    assert.equal(prompt.includes("2026-12-18T16:30:00.000Z"), false);
    assert.equal(prompt.includes("2026-12-18T18:45:00.000Z"), false);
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

  it("falls back to deterministic Hinglish text and still synthesizes Kajal neural audio when Bedrock fails", async () => {
    let pollyCommand;
    let putCommand;
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockClient: {
        async send() {
          throw new Error("Operation not allowed");
        },
      },
      pollyClient: {
        async send(command) {
          pollyCommand = command;
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: {
        async send(command) {
          putCommand = command;
          return {};
        },
      },
      signGetObjectUrl: async (_client, command) =>
        `https://signed.example/${command.input.Key}`,
      newId: () => "audio-fallback-text",
    });

    const result = await writer({ pickup: PICKUP, listing: LISTING });

    assert.equal(result.cached, false);
    assert.match(result.text, /30 sealed veg meals/);
    assert.match(result.text, /Royal Orchid Lawn, Gate 2, Rohini/);
    assert.match(result.text, /Ask for Ramesh at service gate/);
    assert.match(result.text, /Cutoff 12:15 AM IST\./);
    assert.equal(result.text.includes("2026-12-18T18:45:00.000Z"), false);
    assert.equal(
      result.audioUrl,
      "https://signed.example/briefs/pickup-1-audio-fallback-text.mp3"
    );
    assert.equal(pollyCommand.input.Text, result.text);
    assert.equal(pollyCommand.input.VoiceId, "Kajal");
    assert.equal(pollyCommand.input.Engine, "neural");
    assert.equal(pollyCommand.input.LanguageCode, "hi-IN");
    assert.equal(putCommand.input.ContentType, "audio/mpeg");
  });

  it("still synthesizes Polly audio when Bedrock exceeds its internal timeout", async () => {
    let pollyCalled = false;
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockTimeoutMs: 10,
      bedrockClient: {
        send() {
          return new Promise(() => {});
        },
      },
      pollyClient: {
        async send() {
          pollyCalled = true;
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: { async send() { return {}; } },
      signGetObjectUrl: async () => "https://signed.example/live.mp3",
    });

    const startedAt = Date.now();
    const result = await writer({ pickup: PICKUP, listing: LISTING });

    assert.equal(pollyCalled, true);
    assert.equal(result.cached, false);
    assert.equal(result.audioUrl, "https://signed.example/live.mp3");
    assert.match(result.text, /Cutoff 12:15 AM IST\./);
    assert.ok(Date.now() - startedAt < 1000);
  });

  it("replaces raw ISO timestamps in live Bedrock text with readable IST times", async () => {
    const writer = createAwsBriefWriter({
      bucket: "last-thali-audio",
      bedrockClient: {
        async send() {
          return {
            output: {
              message: {
                content: [
                  {
                    text:
                      "Gate 2 par aaiye; pickup cutoff 2026-12-18T18:45:00.000Z hai.\n" +
                      "Sealed veg boxes check karein aur code confirm karein.",
                  },
                ],
              },
            },
          };
        },
      },
      pollyClient: {
        async send() {
          return { AudioStream: Buffer.from("mp3-data") };
        },
      },
      s3Client: { async send() { return {}; } },
      signGetObjectUrl: async () => "https://signed.example/live.mp3",
    });

    const result = await writer({ pickup: PICKUP, listing: LISTING });

    assert.match(result.text, /12:15 AM IST/);
    assert.equal(result.text.includes("2026-12-18T18:45:00.000Z"), false);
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
