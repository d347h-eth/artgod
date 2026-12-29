import dotenv from "dotenv";
import { expect, it, vi } from "vitest";
import { RUNTIME_SECURITY } from "@artgod/shared/security/runtime-contract";

it("installed Backend never hydrates omitted secrets from an env file", async () => {
    vi.stubEnv("ARTGOD_ENV_FILE", "untrusted.env");
    vi.stubEnv(
        RUNTIME_SECURITY.env.runtimeMode,
        RUNTIME_SECURITY.modes.installed,
    );
    const load = vi.spyOn(dotenv, "config").mockReturnValue({ parsed: {} });
    try {
        await import("./config.js");
        expect(load).not.toHaveBeenCalled();
    } finally {
        load.mockRestore();
        vi.unstubAllEnvs();
    }
});
