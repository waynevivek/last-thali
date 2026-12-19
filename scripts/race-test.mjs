#!/usr/bin/env node

import assert from "node:assert/strict";

const HELP = `Usage: node scripts/race-test.mjs --url <API_BASE_URL> [--concurrency <N>] [--dry-run]

Options:
  --url, --base-url  Deployed API base URL (or set API_BASE_URL)
  --concurrency, -n  Number of concurrent claims (default: 5, minimum: 2)
  --dry-run          Print the resolved configuration without making requests
  --help             Show this help`;

function parseArgs(argv) {
  const options = { concurrency: 5, dryRun: false, help: false, url: null };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--url" || arg === "--base-url") {
      options.url = argv[++index] ?? null;
    } else if (arg === "--concurrency" || arg === "-n") {
      const value = argv[++index];
      options.concurrency = Number(value);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!options.help) {
    if (!Number.isInteger(options.concurrency) || options.concurrency < 2) {
      throw new Error("--concurrency must be an integer of at least 2");
    }
  }

  return options;
}

function usageError(message) {
  console.error(`\nError: ${message}\n`);
  console.error(HELP);
  process.exitCode = 2;
}

async function requestJson(baseUrl, path, { method = "GET", body } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers: body === undefined ? undefined : {
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await response.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = { raw: text };
    }
  }

  return { status: response.status, payload, text };
}

function isoSecondsFromNow(offsetMs) {
  return new Date(Date.now() + offsetMs).toISOString();
}

function countStatuses(results) {
  const counts = new Map();
  for (const result of results) {
    counts.set(result.status, (counts.get(result.status) ?? 0) + 1);
  }
  return counts;
}

function formatPayloadStatus(error) {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function containsKey(value, key) {
  if (Array.isArray(value)) {
    return value.some((item) => containsKey(item, key));
  }
  if (value && typeof value === "object") {
    return Object.hasOwn(value, key) || Object.values(value).some((item) => containsKey(item, key));
  }
  return false;
}

function printSummary({ listingId, pickupId, stockResults, volunteerResults, stockRemaining, shelterCode, winner }) {
  const stockStatuses = countStatuses(stockResults);
  const volunteerStatuses = countStatuses(volunteerResults);
  const stockOk = stockStatuses.get(200) === 1 && stockStatuses.get(409) === stockResults.length - 1;
  const volunteerOk = volunteerStatuses.get(200) === 1 && volunteerStatuses.get(409) === volunteerResults.length - 1;

  console.log("");
  console.log("LastThali | Parallel claim race proof");
  console.log("======================================");
  console.log(`Listing:  ${listingId}`);
  console.log(`Pickup:   ${pickupId}`);
  console.log("");
  console.log("Race 1 | Shelter stock");
  console.log(`  200: ${stockStatuses.get(200) ?? 0}  409 INSUFFICIENT_STOCK: ${stockStatuses.get(409) ?? 0}  remaining: ${stockRemaining}`);
  console.log(`  invariant: ${stockOk ? "PASS" : "FAIL"} (exactly one winner, no negative stock)`);
  console.log("");
  console.log("Race 2 | Volunteer pickup");
  console.log(`  200: ${volunteerStatuses.get(200) ?? 0}  409 ALREADY_CLAIMED: ${volunteerStatuses.get(409) ?? 0}`);
  console.log(`  winner: ${winner.volunteerId} (${winner.name})  ETA: ${winner.eta}`);
  console.log(`  code leak: ${shelterCode ? "NONE" : "NOT CAPTURED"}`);
  console.log(`  invariant: ${volunteerOk ? "PASS" : "FAIL"} (exactly one winner, N-1 losers)`);
  console.log("");
}

async function run(baseUrl, concurrency) {
  const runId = `${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const preparedAt = isoSecondsFromNow(-60 * 60 * 1000);
  const pickupBy = isoSecondsFromNow(2 * 60 * 60 * 1000);

  const listingResponse = await requestJson(baseUrl, "/listings", {
    method: "POST",
    body: {
      catererId: `race-caterer-${runId}`,
      catererName: "Race Test Caterer",
      foodType: "Veg thali",
      quantity: 50,
      preparedAt,
      pickupBy,
      address: "Race Test Hall, Mumbai",
      gateNote: "Side gate",
      lat: 19.076,
      lng: 72.8777,
      sealed: true,
      veg: true,
      source: "manual",
    },
  });

  assert.equal(
    listingResponse.status,
    201,
    `create listing expected 201, got ${listingResponse.status}: ${listingResponse.text}`,
  );
  assert.ok(listingResponse.payload?.id, "create listing response did not include listing id");
  assert.equal(listingResponse.payload.remaining, 50, "fresh listing did not start with 50 remaining");

  const listingId = listingResponse.payload.id;

  const stockPromises = Array.from({ length: concurrency }, (_, index) =>
    requestJson(baseUrl, `/listings/${encodeURIComponent(listingId)}/claims`, {
      method: "POST",
      body: {
        shelterId: `race-shelter-${runId}-${index + 1}`,
        shelterName: `Race Shelter ${index + 1}`,
        quantity: 40,
      },
    }),
  );

  const stockSettled = await Promise.allSettled(stockPromises);
  const stockResults = stockSettled.map((settled) => {
    if (settled.status === "fulfilled") return settled.value;
    return { status: 0, payload: null, text: formatPayloadStatus(settled.reason), error: settled.reason };
  });

  const stock200 = stockResults.filter((result) => result.status === 200);
  const stock409 = stockResults.filter((result) => result.status === 409);

  assert.equal(stock200.length, 1, `stock race expected 1 x 200, got ${stock200.length}`);
  assert.equal(
    stock409.length,
    concurrency - 1,
    `stock race expected ${concurrency - 1} x 409, got ${stock409.length}`,
  );

  for (const conflict of stock409) {
    assert.equal(conflict.payload?.error, "INSUFFICIENT_STOCK");
  }

  const stockWinner = stock200[0];
  assert.ok(stockWinner.payload?.pickup?.id, "stock claim 200 did not include pickup id");
  assert.ok(stockWinner.payload?.listing, "stock claim 200 did not include listing summary");

  const stockRemaining = stockWinner.payload.listing.remaining;
  assert.equal(typeof stockRemaining, "number", "stock claim 200 remaining was not numeric");
  assert.ok(stockRemaining >= 0, `stock remaining became negative: ${stockRemaining}`);

  for (const conflict of stock409) {
    assert.equal(
      conflict.payload?.remaining,
      stockRemaining,
      `stock conflict remaining (${conflict.payload?.remaining}) did not match 200 remaining (${stockRemaining})`,
    );
    assert.ok(
      typeof conflict.payload.remaining === "number" && conflict.payload.remaining >= 0,
      "stock conflict returned an invalid remaining value",
    );
  }

  const pickupId = stockWinner.payload.pickup.id;
  const shelterCode = stockWinner.payload.pickup.code;
  assert.equal(typeof shelterCode, "string", "shelter claim 200 did not return a code string");
  assert.match(shelterCode, /^\d{4}$/, "shelter claim 200 code was not exactly 4 digits");

  const eta = isoSecondsFromNow(45 * 60 * 1000);
  const volunteerPromises = Array.from({ length: concurrency }, (_, index) =>
    requestJson(baseUrl, `/pickups/${encodeURIComponent(pickupId)}/claim`, {
      method: "POST",
      body: {
        volunteerId: `race-volunteer-${runId}-${index + 1}`,
        volunteerName: `Race Volunteer ${index + 1}`,
        eta,
      },
    }),
  );

  const volunteerSettled = await Promise.allSettled(volunteerPromises);
  const volunteerResults = volunteerSettled.map((settled) => {
    if (settled.status === "fulfilled") return settled.value;
    return { status: 0, payload: null, text: formatPayloadStatus(settled.reason), error: settled.reason };
  });
  for (const [index, result] of volunteerResults.entries()) {
    const printable = JSON.stringify(result.payload ?? { raw: result.text }).replace(/(https:\/\/[^"?]+)\?[^" ]*/g, "$1?[redacted]");
    console.log(`volunteer claim ${index + 1}: HTTP ${result.status} ${printable}`);
  }

  const volunteer200 = volunteerResults.filter((result) => result.status === 200);
  const volunteer409 = volunteerResults.filter((result) => result.status === 409);

  assert.equal(volunteer200.length, 1, `volunteer race expected 1 x 200, got ${volunteer200.length}`);
  assert.equal(
    volunteer409.length,
    concurrency - 1,
    `volunteer race expected ${concurrency - 1} x 409, got ${volunteer409.length}`,
  );

  const winningPickup = volunteer200[0].payload?.pickup;
  assert.ok(winningPickup, "volunteer claim 200 did not include pickup");
  assert.ok(winningPickup.volunteerId, "volunteer claim 200 winner volunteerId was missing");
  assert.ok(winningPickup.volunteerName, "volunteer claim 200 winner volunteerName was missing");
  assert.ok(winningPickup.eta, "volunteer claim 200 winner eta was missing");
  assert.equal(
    containsKey(volunteer200[0].payload, "code"),
    false,
    "volunteer claim 200 leaked a code field",
  );
  assert.equal(
    JSON.stringify(volunteer200[0].payload).includes(shelterCode),
    false,
    "volunteer claim 200 leaked the shelter 4-digit code",
  );

  const winner = {
    volunteerId: winningPickup.volunteerId,
    name: winningPickup.volunteerName,
    eta: winningPickup.eta,
  };

  for (const conflict of volunteer409) {
    assert.equal(conflict.payload?.error, "ALREADY_CLAIMED");
    assert.ok(conflict.payload?.winner, "409 did not include winner");
    assert.ok(conflict.payload.winner.volunteerId, "409 winner volunteerId was missing");
    assert.ok(conflict.payload.winner.name, "409 winner name was missing");
    assert.ok(conflict.payload?.eta, "409 did not include eta");
    assert.equal(
      conflict.payload.winner.volunteerId,
      winner.volunteerId,
      "409 winner volunteerId did not match the 200 winner",
    );
    assert.equal(conflict.payload.winner.name, winner.name, "409 winner name did not match the 200 winner");
    assert.equal(conflict.payload.eta, winner.eta, "409 eta did not match the 200 winner");
    assert.equal(
      containsKey(conflict.payload, "code"),
      false,
      "volunteer claim 409 leaked a code field",
    );
    assert.equal(
      JSON.stringify(conflict.payload).includes(shelterCode),
      false,
      "volunteer claim 409 leaked the shelter 4-digit code",
    );
  }

  printSummary({
    listingId,
    pickupId,
    stockResults,
    volunteerResults,
    stockRemaining,
    shelterCode,
    winner,
  });
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    usageError(error.message);
    return;
  }

  if (options.help) {
    console.log(HELP);
    return;
  }

  if (options.dryRun) {
    const configuredUrl = options.url ?? process.env.API_BASE_URL;
    console.log("LastThali race test | dry run");
    console.log(`  API base: ${configuredUrl ? configuredUrl.replace(/\/+$/, "") : "(not configured)"}`);
    console.log(`  concurrency: ${options.concurrency}`);
    console.log("  races: stock (50 meals, 40 per shelter), volunteer pickup");
    console.log("  network requests: skipped");
    return;
  }

  const baseUrl = (options.url ?? process.env.API_BASE_URL)?.trim().replace(/\/+$/, "");
  if (!baseUrl) {
    usageError("Missing target API base URL. Pass --url <URL> or set API_BASE_URL.");
    return;
  }

  try {
    await run(baseUrl, options.concurrency);
  } catch (error) {
    console.error("");
    console.error("FAIL | LastThali parallel claim race");
    console.error(`  ${error.name === "AssertError" ? error.message : formatPayloadStatus(error)}`);
    process.exitCode = 1;
  }
}

await main();
