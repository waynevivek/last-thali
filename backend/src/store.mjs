import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  DROP_PICKUP_CONDITION,
  DROP_PICKUP_UPDATE,
} from "./pickupWrites.mjs";

function isConditionalCheckFailed(err) {
  return err?.name === "ConditionalCheckFailedException";
}

export function createDynamoStore({
  listingsTable = process.env.LISTINGS_TABLE,
  pickupsTable = process.env.PICKUPS_TABLE,
  eventsTable = process.env.EVENTS_TABLE,
  client = DynamoDBDocumentClient.from(new DynamoDBClient({})),
} = {}) {
  async function getListing(id) {
    const res = await client.send(
      new GetCommand({ TableName: listingsTable, Key: { id } })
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

  // Single conditional UpdateItem: the database, not application code, decides
  // whether stock can be reserved. A failed condition never decrements.
  async function reserveListingStock({ id, quantity, now }) {
    try {
      const res = await client.send(
        new UpdateCommand({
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
          ReturnValues: "ALL_NEW",
        })
      );

      let listing = res.Attributes;

      // Close the listing exactly when the last meal is reserved.
      if (listing && listing.remaining === 0) {
        try {
          const flipped = await client.send(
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
          listing = flipped.Attributes ?? listing;
        } catch (err) {
          // A concurrent claim already closed it, or a later claim is still
          // impossible because remaining = 0. Either way the stock is safe.
          if (!isConditionalCheckFailed(err)) throw err;
        }
      }

      return { ok: true, listing };
    } catch (err) {
      if (!isConditionalCheckFailed(err)) throw err;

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
  }

  async function getPickup(id) {
    const res = await client.send(
      new GetCommand({ TableName: pickupsTable, Key: { id } })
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
  async function claimPickup({ id, volunteerId, volunteerName, eta, now }) {
    try {
      const res = await client.send(
        new UpdateCommand({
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
          ReturnValues: "ALL_NEW",
        })
      );
      const pickup = res.Attributes ?? (await getPickup(id));
      return { ok: true, pickup };
    } catch (err) {
      if (!isConditionalCheckFailed(err)) throw err;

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

  // Conditional dropout: a single UpdateItem clears the volunteer fields so
  // future claims pass attribute_not_exists(volunteerId), then reopens it.
  async function dropPickup({ id, volunteerId, now }) {
    try {
      const res = await client.send(
        new UpdateCommand({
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
          ReturnValues: "ALL_NEW",
        })
      );
      const pickup = res.Attributes ?? (await getPickup(id));
      return { ok: true, pickup };
    } catch (err) {
      if (!isConditionalCheckFailed(err)) throw err;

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
      const res = await client.send(
        new QueryCommand({
          TableName: eventsTable,
          KeyConditionExpression: "pickupId = :pickupId",
          ExpressionAttributeValues: { ":pickupId": pickupId },
          ScanIndexForward: true,
          ExclusiveStartKey: startKey,
        })
      );
      items.push(...(res.Items ?? []));
      startKey = res.LastEvaluatedKey;
    } while (startKey);
    return items;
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
  };
}
