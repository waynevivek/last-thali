import {
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

function isNotFound(err) {
  return (
    err?.name === "NoSuchKey" ||
    err?.name === "NotFound" ||
    err?.$metadata?.httpStatusCode === 404
  );
}

function isPreconditionFailed(err) {
  return (
    err?.name === "PreconditionFailed" ||
    err?.$metadata?.httpStatusCode === 412
  );
}

export function jobKey(jobId) {
  return `voice-jobs/${jobId}.json`;
}

export function draftLockKey(jobId) {
  return `voice-jobs/${jobId}.draft.lock`;
}

export function createS3VoiceStore({
  bucket = process.env.AUDIO_BUCKET,
  client = new S3Client({}),
} = {}) {
  async function putAudio({ key, body, contentType }) {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
      })
    );
  }

  async function putJob(jobId, job) {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: jobKey(jobId),
        Body: JSON.stringify(job),
        ContentType: "application/json",
      })
    );
    return job;
  }

  async function getJob(jobId) {
    try {
      const res = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: jobKey(jobId) })
      );
      const raw = await res.Body.transformToString();
      return JSON.parse(raw);
    } catch (err) {
      if (isNotFound(err)) return null;
      throw err;
    }
  }

  // S3 conditional PutObject (If-None-Match: *) acts as a one-shot lock so only
  // one polling request runs Bedrock extraction for a given job.
  async function claimDraftExtraction(jobId) {
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: draftLockKey(jobId),
          Body: "",
          ContentType: "text/plain",
          IfNoneMatch: "*",
        })
      );
      return true;
    } catch (err) {
      if (isPreconditionFailed(err)) return false;
      throw err;
    }
  }

  return { putAudio, putJob, getJob, claimDraftExtraction };
}
