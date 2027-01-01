import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DESKTOP_CARGO_PROJECTS } from "./cargo-projects.mjs";

export const fixtureRoot = fileURLToPath(new URL("../../", import.meta.url));

// Build the test driver from this checkout, never from the package under test.
export function buildRuntimeAuthorityFixture(name, target) {
    execFileSync(
        "cargo",
        [
            "build",
            "--locked",
            "--offline",
            "--manifest-path",
            join(
                fixtureRoot,
                DESKTOP_CARGO_PROJECTS.RuntimeAuthority.manifestPath,
            ),
            "--target-dir",
            target,
            "--example",
            name,
        ],
        { cwd: fixtureRoot, stdio: "inherit" },
    );
    return join(
        target,
        "debug/examples",
        name + (process.platform === "win32" ? ".exe" : ""),
    );
}
