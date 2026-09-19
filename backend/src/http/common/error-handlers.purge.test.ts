import Fastify from "fastify";
import { expect, it } from "vitest";
import { PurgeCollectionConflictError } from "../../application/use-cases/collections/purge-collection.js";
import { registerApiErrorHandlers } from "./error-handlers.js";

it("maps a retained-recovery purge refusal to an actionable conflict", async () => {
    const app = Fastify();
    registerApiErrorHandlers(app);
    const message =
        "Keep this collection's recovery records until its work is settled.";
    app.delete("/fixture/purge", () => {
        throw new PurgeCollectionConflictError(message);
    });
    try {
        const response = await app.inject({
            method: "DELETE",
            url: "/fixture/purge",
        });
        expect(response.statusCode).toBe(409);
        // Deliberate wire serialization assertion, not a second error-code owner.
        expect(response.json()).toEqual({
            error: "collection_purge_conflict",
            message,
        });
    } finally {
        await app.close();
    }
});
