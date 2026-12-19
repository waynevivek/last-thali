import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  DROP_PICKUP_CONDITION,
  DROP_PICKUP_UPDATE,
  EXPIRE_LISTING_CONDITION,
  EXPIRE_PICKUP_CONDITION,
  WATCHDOG_REOPEN_PICKUP_CONDITION,
  WATCHDOG_REOPEN_PICKUP_UPDATE,
} from "./pickupWrites.mjs";

function isConditionalCheckFailed(err) {
  return err?.name === "ConditionalCheckFailedException";
}

function transactionConditionFailed(err, index = 0) {
  const reasons = err?.CancellationReasons ?? err?.cancellationReasons;
  if (err?.name !== "TransactionCanceledException") return false;
  if (reasons?.[index]?.Code) {
    return reasons[index].Code === "ConditionalCheckFailed";
  }

  // DynamoDB returns the ordered reasons in the exception message for SDKs
  // that do not expose CancellationReasons as a structured property.
  const reasonGroups = [...String(err.message ?? "").matchAll(/\[([^\]]*)\]/g)];
  const codes = reasonGroups.at(-1)?.[1]?.split(",").map((code) => code.trim());
  return codes?.[index] === "ConditionalCheckFailed";
}

function isTransactionConflict(err) {
  if (err?.name === "TransactionConflictException") return true;
  const reasons = err?.CancellationReasons ?? err?.cancellationReasons;
  if (err?.name === "TransactionCanceledException" && reasons?.some((r) => r?.Code === "TransactionConflict")) return true;
  return err?.name === "TransactionCanceledException" && /TransactionConflict/.test(String(err.message ?? ""));
}

async function sendTransactionWithRetry(client, command) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await client.send(command);
    } catch (err) {
      if (!isTransactionConflict(err) || attempt >= 2) throw err;
      await new Promise((resolve) => setTimeout(resolve, 15 + Math.random() * (25 * (attempt + 1))));
    }
  }
}

export function createDynamoStore({
  listingsTable = process.env.LISTINGS_TABLE,
  pickupsTable = process.env.PICKUPS_TABLE,
  eventsTable = process.env.EVENTS_TABLE,
  client = DynamoDBDocumentClient.from(new DynamoDBClient({})),
} = {}) {
  async function getListing(id) {
    const res = await client.send(
      new GetCommand({
        TableName: listingsTable,
        Key: { id },
        ConsistentRead: true,
      })
    );
    return res.Item ?? null;
  }

  async function listListingsByStatus(status) {
    const res = await client.send(
      new QueryCommand({
        TableName: listingsTable,
        IndexName: "StatusPickupByIndex",
        KeyConditionExpression: "#status = :status",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":status": status },
        ScanIndexForward: true,
      })
    );
    return res.Items ?? [];
  }

  // Reserve stock and create the pickup + event as one transaction. The
  // conditional update is the serialization point for concurrent shelters.
  async function reserveListingStock({ id, quantity, now, pickup, event }) {
    try {
      await sendTransactionWithRetry(client,
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: listingsTable,
                Key: { id },
                ConditionExpression:
                  "remaining >= :qty AND #status = :open AND pickupBy > :now",
                UpdateExpression: "SET remaining = remaining - :qty",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":qty": quantity,
                  ":open": "open",
                  ":now": now,
                },
              },
            },
            {
              Put: {
                TableName: pickupsTable,
                Item: pickup,
                ConditionExpression: "attribute_not_exists(id)",
              },
            },
            {
              Put: {
                TableName: eventsTable,
                Item: event,
                ConditionExpression:
                  "attribute_not_exists(pickupId) AND attribute_not_exists(sk)",
              },
            },
          ],
        })
      );
    } catch (err) {
      if (!transactionConditionFailed(err, 0)) throw err;

      // Read the current item to classify the conflict (shortfall vs expired).
      // Always a fresh read so the shape stays consistent across SDK versions.
      const current = await getListing(id);
      if (!current) {
        return { ok: false, reason: "NOT_FOUND" };
      }

      const expired =
        current.status !== "open" || Date.parse(current.pickupBy) <= Date.parse(now);
      return {
        ok: false,
        reason: expired ? "LISTING_EXPIRED" : "INSUFFICIENT_STOCK",
        listing: current,
      };
    }

    let listing = await getListing(id);
    if (!listing) return { ok: false, reason: "NOT_FOUND" };

    // Close a now-empty listing after the reservation. Concurrent partial
    // claims can jointly exhaust stock, so any caller can perform this guarded
    // status update once the atomic transaction has completed.
    if (listing.remaining === 0 && listing.status === "open") {
      try {
        const closed = await client.send(
          new UpdateCommand({
            TableName: listingsTable,
            Key: { id },
            ConditionExpression: "remaining = :zero AND #status = :open",
            UpdateExpression: "SET #status = :claimed",
            ExpressionAttributeNames: { "#status": "status" },
            ExpressionAttributeValues: {
              ":zero": 0,
              ":open": "open",
              ":claimed": "claimed",
            },
            ReturnValues: "ALL_NEW",
          })
        );
        listing = closed.Attributes ?? { ...listing, status: "claimed" };
      } catch (err) {
        // The reservation already committed. A failed best-effort status flip
        // cannot change the stock condition, so keep the successful response.
        listing = (await getListing(id)) ?? listing;
      }
    }
    return { ok: true, listing };
  }

  async function getPickup(id) {
    const res = await client.send(
      new GetCommand({ TableName: pickupsTable, Key: { id }, ConsistentRead: true })
    );
    return res.Item ?? null;
  }

  async function putPickup(item) {
    await client.send(
      new PutCommand({ TableName: pickupsTable, Item: item })
    );
    return item;
  }

  // Atomic volunteer claim race: attribute_not_exists(volunteerId) guarantees
  // at most one winner; status must be claimable (ShelterClaimed or Reopened).
  async function claimPickup({ id, volunteerId, volunteerName, eta, now, event }) {
    try {
      await sendTransactionWithRetry(client,
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: pickupsTable,
                Key: { id },
                ConditionExpression:
                  "attribute_not_exists(volunteerId) AND #status IN (:shelterClaimed, :reopened)",
                UpdateExpression:
                  "SET volunteerId = :volunteerId, volunteerName = :volunteerName, eta = :eta, #status = :assigned, version = version + :one, updatedAt = :now",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":shelterClaimed": "ShelterClaimed",
                  ":reopened": "Reopened",
                  ":assigned": "Assigned",
                  ":volunteerId": volunteerId,
                  ":volunteerName": volunteerName,
                  ":eta": eta,
                  ":one": 1,
                  ":now": now,
                },
              },
            },
            {
              Put: {
                TableName: eventsTable,
                Item: event,
                ConditionExpression:
                  "attribute_not_exists(pickupId) AND attribute_not_exists(sk)",
              },
            },
          ],
        })
      );
      const pickup = await getPickup(id);
      return { ok: true, pickup };
    } catch (err) {
      if (!transactionConditionFailed(err, 0)) throw err;

      const current = await getPickup(id);
      if (!current) {
        return { ok: false, reason: "NOT_FOUND" };
      }

      const alreadyClaimed =
        typeof current.volunteerId === "string" && current.volunteerId.length > 0;
      return {
        ok: false,
        reason: alreadyClaimed ? "ALREADY_CLAIMED" : "INVALID_STATUS",
        pickup: current,
      };
    }
  }

  // Conditional dropout transaction clears the volunteer fields, reopens the
  // pickup, and appends its event so future claims can proceed consistently.
  async function dropPickup({ id, volunteerId, now, event }) {
    try {
      await client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: pickupsTable,
                Key: { id },
                ConditionExpression: DROP_PICKUP_CONDITION,
                UpdateExpression: DROP_PICKUP_UPDATE,
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":volunteerId": volunteerId,
                  ":assigned": "Assigned",
                  ":enRoute": "EnRoute",
                  ":reopened": "Reopened",
                  ":one": 1,
                  ":now": now,
                },
              },
            },
            {
              Put: {
                TableName: eventsTable,
                Item: event,
                ConditionExpression:
                  "attribute_not_exists(pickupId) AND attribute_not_exists(sk)",
              },
            },
          ],
        })
      );
      const pickup = await getPickup(id);
      return { ok: true, pickup };
    } catch (err) {
      if (!transactionConditionFailed(err, 0)) throw err;

      const current = await getPickup(id);
      if (!current) {
        return { ok: false, reason: "NOT_FOUND" };
      }

      const droppable = current.status === "Assigned" || current.status === "EnRoute";
      const reason = !droppable
        ? "INVALID_STATUS"
        : current.volunteerId !== volunteerId
          ? "NOT_OWNER"
          : "INVALID_STATUS";
      return { ok: false, reason, pickup: current };
    }
  }

  async function listPickups({ listingId, shelterId, volunteerId, status } = {}) {
    const names = {};
    const values = {};
    const filters = [];

    if (listingId) {
      filters.push("listingId = :listingId");
      values[":listingId"] = listingId;
    }
    if (shelterId) {
      filters.push("shelterId = :shelterId");
      values[":shelterId"] = shelterId;
    }
    if (volunteerId) {
      filters.push("volunteerId = :volunteerId");
      values[":volunteerId"] = volunteerId;
    }
    if (status) {
      filters.push("#status = :status");
      names["#status"] = "status";
      values[":status"] = status;
    }

    const items = [];
    let startKey;
    do {
      const res = await client.send(
        new ScanCommand({
          TableName: pickupsTable,
          ConsistentRead: true,
          ...(filters.length
            ? {
                FilterExpression: filters.join(" AND "),
                ExpressionAttributeValues: values,
                ...(Object.keys(names).length
                  ? { ExpressionAttributeNames: names }
                  : {}),
              }
            : {}),
          ExclusiveStartKey: startKey,
        })
      );
      items.push(...(res.Items ?? []));
      startKey = res.LastEvaluatedKey;
    } while (startKey);

    return items;
  }

  async function putEvent(item) {
    await client.send(
      new PutCommand({ TableName: eventsTable, Item: item })
    );
    return item;
  }

  async function listEvents(pickupId) {
    const items = [];
    let startKey;
    do {
      const command = pickupId
        ? new QueryCommand({
            TableName: eventsTable,
            KeyConditionExpression: "pickupId = :pickupId",
            ExpressionAttributeValues: { ":pickupId": pickupId },
            ScanIndexForward: true,
            ConsistentRead: true,
            ExclusiveStartKey: startKey,
          })
        : new ScanCommand({
            TableName: eventsTable,
            ConsistentRead: true,
            ExclusiveStartKey: startKey,
          });
      const res = await client.send(command);
      items.push(...(res.Items ?? []));
      startKey = res.LastEvaluatedKey;
    } while (startKey);
    return items;
  }

  // Update the handoff state and append its timeline event atomically.
  async function transitionPickupStatus({
    id,
    actorId,
    role,
    status,
    code,
    now,
    event,
  }) {
    const ownerCondition =
      role === "volunteer" ? "volunteerId = :actorId" : "shelterId = :actorId";
    const conditionByTarget = {
      EnRoute: "#status = :assigned",
      PickedUp: "#status IN (:assigned, :enRoute)",
      Delivered: "#status = :pickedUp AND code = :code",
    };
    const expressionValues = {
      ":target": status,
      ":actorId": actorId,
      ":one": 1,
      ":now": now,
    };
    if (status === "EnRoute") expressionValues[":assigned"] = "Assigned";
    if (status === "PickedUp") {
      expressionValues[":assigned"] = "Assigned";
      expressionValues[":enRoute"] = "EnRoute";
    }
    if (status === "Delivered") {
      expressionValues[":pickedUp"] = "PickedUp";
      expressionValues[":code"] = code;
    }

    try {
      await client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: pickupsTable,
                Key: { id },
                ConditionExpression: `${conditionByTarget[status]} AND ${ownerCondition}`,
                UpdateExpression:
                  "SET #status = :target, updatedAt = :now, version = version + :one",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: expressionValues,
              },
            },
            { Put: { TableName: eventsTable, Item: event } },
          ],
        })
      );
      return { ok: true, pickup: await getPickup(id) };
    } catch (err) {
      if (err?.name !== "TransactionCanceledException" && !isConditionalCheckFailed(err)) {
        throw err;
      }
      return { ok: false, pickup: await getPickup(id) };
    }
  }

  // Watchdog: expire only still-open listings whose cutoff has passed.
  async function expireListing({ id, now }) {
    try {
      await client.send(
        new UpdateCommand({
          TableName: listingsTable,
          Key: { id },
          ConditionExpression: EXPIRE_LISTING_CONDITION,
          UpdateExpression: "SET #status = :expired",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: {
            ":open": "open",
            ":expired": "expired",
            ":now": now,
          },
        })
      );
      return { ok: true };
    } catch (err) {
      if (!isConditionalCheckFailed(err)) throw err;
      return { ok: false };
    }
  }

  // Watchdog: expire non-delivered pickups and append EXPIRED atomically.
  // The status condition protects Delivered and already-Expired rows.
  async function expirePickup({ id, now, event }) {
    try {
      await client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: pickupsTable,
                Key: { id },
                ConditionExpression: EXPIRE_PICKUP_CONDITION,
                UpdateExpression:
                  "SET #status = :expired, version = version + :one, updatedAt = :now",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":shelterClaimed": "ShelterClaimed",
                  ":assigned": "Assigned",
                  ":enRoute": "EnRoute",
                  ":pickedUp": "PickedUp",
                  ":reopened": "Reopened",
                  ":expired": "Expired",
                  ":one": 1,
                  ":now": now,
                },
              },
            },
            { Put: { TableName: eventsTable, Item: event } },
          ],
        })
      );
      return { ok: true };
    } catch (err) {
      if (err?.name !== "TransactionCanceledException" && !isConditionalCheckFailed(err)) {
        throw err;
      }
      return { ok: false };
    }
  }

  // Watchdog: reopen a stalled Assigned/EnRoute pickup using the exact same
  // REMOVE volunteerId, volunteerName, eta cleanup as volunteer drop (#6),
  // then append REOPENED_TIMEOUT atomically.
  async function reopenTimedOutPickup({ id, volunteerId, cutoff, now, event }) {
    try {
      await client.send(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: pickupsTable,
                Key: { id },
                ConditionExpression: WATCHDOG_REOPEN_PICKUP_CONDITION,
                UpdateExpression: WATCHDOG_REOPEN_PICKUP_UPDATE,
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":volunteerId": volunteerId,
                  ":assigned": "Assigned",
                  ":enRoute": "EnRoute",
                  ":reopened": "Reopened",
                  ":one": 1,
                  ":now": now,
                  ":cutoff": cutoff,
                },
              },
            },
            { Put: { TableName: eventsTable, Item: event } },
          ],
        })
      );
      return { ok: true };
    } catch (err) {
      if (err?.name !== "TransactionCanceledException" && !isConditionalCheckFailed(err)) {
        throw err;
      }
      return { ok: false };
    }
  }

  return {
    getListing,
    putListing: async (item) => {
      await client.send(
        new PutCommand({ TableName: listingsTable, Item: item })
      );
      return item;
    },
    listListingsByStatus,
    reserveListingStock,
    getPickup,
    putPickup,
    listPickups,
    claimPickup,
    dropPickup,
    putEvent,
    listEvents,
    transitionPickupStatus,
    expireListing,
    expirePickup,
    reopenTimedOutPickup,
  };
}
