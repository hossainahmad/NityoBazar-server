import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";

import app from "../../src/app.js";
import { databaseState, disconnectDatabase } from "../../src/config/database.js";

describe("serverless default app export", () => {
  afterAll(async () => {
    await disconnectDatabase();
  });

  it("connects to MongoDB lazily on the first request", async () => {
    expect(databaseState()).toBe("disconnected");

    const response = await request(app).get("/api/health").expect(200);

    expect(response.body).toMatchObject({
      success: true,
      data: {
        status: "ok",
        database: "connected",
      },
    });
    expect(databaseState()).toBe("connected");
  });
});
