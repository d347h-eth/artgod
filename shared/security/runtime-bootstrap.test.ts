import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import {
    readRuntimeBootstrapFrame,
    runtimeSecurityRequired,
} from "./runtime-bootstrap.js";
import { RUNTIME_SECURITY } from "./runtime-contract.js";

function frame(value: unknown): Buffer {
    const body = Buffer.from(JSON.stringify(value));
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(body.length);
    return Buffer.concat([prefix, body]);
}

describe("native bootstrap channel", () => {
    it("rejects a close without EOF during a partial bootstrap", async () => {
        const input = new PassThrough();
        let closed = 0;
        const result = readRuntimeBootstrapFrame(input, () => closed++, 250);
        input.write(frame({ test: true }).subarray(0, 7));
        input.destroy();
        await expect(result).rejects.toThrow("before handoff");
        expect(closed).toBe(1);
    });

    it("treats a close without EOF as parent death after handoff", async () => {
        const input = new PassThrough();
        let closed = 0;
        const result = readRuntimeBootstrapFrame(input, () => closed++);
        input.write(frame({ test: true }));
        await result;
        const stopped = new Promise<void>((resolve) =>
            input.once("close", resolve),
        );
        input.destroy();
        await stopped;
        expect(closed).toBe(1);
    });

    it("assembles fragmented handoff and keeps EOF as a parent lifetime fence", async () => {
        const input = new PassThrough();
        let closed = 0;
        const result = readRuntimeBootstrapFrame(input, () => closed++);
        const bytes = frame({ version: 1, test: true });
        input.write(bytes.subarray(0, 2));
        input.write(bytes.subarray(2, 7));
        input.write(bytes.subarray(7));
        expect(await result).toEqual({ version: 1, test: true });
        expect(closed).toBe(0);
        input.end();
        await new Promise<void>((resolve) => input.once("close", resolve));
        expect(closed).toBe(1);
    });

    it("rejects oversized, truncated and extra-frame input", async () => {
        const oversized = new PassThrough();
        const length = Buffer.alloc(4);
        length.writeUInt32BE(RUNTIME_SECURITY.bootstrap.maxFrameBytes + 1);
        const rejectedLength = readRuntimeBootstrapFrame(
            oversized,
            () => undefined,
        );
        oversized.end(length);
        await expect(rejectedLength).rejects.toThrow("frame size");

        const truncated = new PassThrough();
        const rejectedTruncation = readRuntimeBootstrapFrame(
            truncated,
            () => undefined,
        );
        truncated.end(frame({ test: true }).subarray(0, 7));
        await expect(rejectedTruncation).rejects.toThrow("before handoff");

        const extra = new PassThrough();
        const rejectedExtra = readRuntimeBootstrapFrame(extra, () => undefined);
        extra.end(
            Buffer.concat([frame({ test: true }), frame({ second: true })]),
        );
        await expect(rejectedExtra).rejects.toThrow("frame size");
    });

    it("requires installed security independent of other environment values", () => {
        expect(
            runtimeSecurityRequired({
                [RUNTIME_SECURITY.env.runtimeMode]:
                    RUNTIME_SECURITY.modes.installed,
                NODE_ENV: "development",
            }),
        ).toBe(true);
        expect(
            runtimeSecurityRequired({
                [RUNTIME_SECURITY.env.runtimeMode]:
                    RUNTIME_SECURITY.modes.development,
            }),
        ).toBe(false);
    });
});
