import { createApp } from "./app.mjs";
import { createAwsBriefWriter } from "./briefAws.mjs";
import { createDynamoStore } from "./store.mjs";
import { createVoiceRuntime } from "./voiceRuntime.mjs";

const briefWriter = createAwsBriefWriter();
const app = createApp({
  store: createDynamoStore(),
  ...createVoiceRuntime(),
  briefWriter,
  fallbackAudioUrl: briefWriter.fallbackAudioUrl,
});

function parseBody(event) {
  if (!event.body) return undefined;
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, "base64").toString("utf8")
    : event.body;
  return JSON.parse(raw);
}

export async function handler(event) {
  const method = event.requestContext?.http?.method || event.httpMethod;
  const path = event.rawPath || event.path || "/";
  const query = event.queryStringParameters || {};

  let body;
  try {
    body = parseBody(event);
  } catch {
    return {
      statusCode: 400,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      }),
    };
  }

  const res = await app.handle({ method, path, query, body });
  return {
    statusCode: res.status,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(res.body),
  };
}
