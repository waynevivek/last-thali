import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
} from "@aws-sdk/lib-dynamodb";

export function createDynamoStore({
  listingsTable = process.env.LISTINGS_TABLE,
  client = DynamoDBDocumentClient.from(new DynamoDBClient({})),
} = {}) {
  return {
    async putListing(item) {
      await client.send(
        new PutCommand({
          TableName: listingsTable,
          Item: item,
        })
      );
      return item;
    },

    async listListingsByStatus(status) {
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
    },
  };
}
