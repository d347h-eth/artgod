import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
    existsSync,
    lstatSync,
    mkdtempSync,
    realpathSync,
    writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import security from "../../shared/security/runtime-contract.json" with { type: "json" };
import {
    buildRuntimeAuthorityFixture,
    fixtureRoot,
} from "./runtime-authority-fixture.mjs";

export const sqliteQaRoot = join(fixtureRoot, "tmp/sqlite-storage-qa");

// Match the native guard's dedicated run-directory requirement before even
// opening a copied database. A hard link is not a disposable copy.
export function assertSqliteFixturePath(databasePath) {
    const directory = realpathSync(dirname(databasePath));
    if (!directory.startsWith(realpathSync(sqliteQaRoot) + sep))
        throw new Error(
            "Use a dedicated copy directory under tmp/sqlite-storage-qa/",
        );
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
        const info = lstatSync(databasePath + suffix, {
            throwIfNoEntry: false,
        });
        if (info && (!info.isFile() || info.nlink !== 1))
            throw new Error(
                "SQLite QA requires regular, unlinked database and journal copies",
            );
    }
}

// Both the interrupted-WAL test and copied-data qualification use this
// admission channel. No parent environment or stdin reaches installed Node.
export function prepareSqliteRecoveryFixture(runtime, databasePath, overrides) {
    assertSqliteFixturePath(databasePath);
    const directory = dirname(databasePath);
    const node = overrides
        ? resolve(overrides.node)
        : join(
              runtime,
              "node",
              process.platform === "win32" ? "node.exe" : "node",
          );
    const entry = overrides
        ? resolve(overrides.artifact)
        : join(
              runtime,
              "indexer/dist-desktop/sqlite-market-data-maintenance.mjs",
          );
    for (const file of [node, entry])
        assert.ok(
            existsSync(file),
            `Required runtime input is missing: ${file}`,
        );
    const temporary = mkdtempSync(join(directory, "maintenance-"));
    const envFile = join(temporary, "empty.env");
    writeFileSync(envFile, "", { flag: "wx", mode: 0o600 });
    const env = {
        ARTGOD_WORKSPACE_ROOT: runtime,
        ARTGOD_ENV_FILE: envFile,
        ARTGOD_DB_PATH: databasePath,
        [security.env.runtimeMode]: security.modes.installed,
        TMPDIR: temporary,
        SQLITE_TMPDIR: temporary,
    };
    if (overrides) {
        // Only explicit compiled-artifact QA uses the project's PnP graph.
        const pnp = join(fixtureRoot, ".pnp.cjs");
        const pnpLoader = join(fixtureRoot, ".pnp.loader.mjs");
        assert.ok(
            existsSync(pnp) && existsSync(pnpLoader),
            "Compiled-artifact mode requires installed project PnP dependencies",
        );
        env.NODE_OPTIONS = `--require ${JSON.stringify(pnp)} --experimental-loader ${JSON.stringify(pnpLoader)}`;
    }
    const nativeFixture = buildRuntimeAuthorityFixture(
        "sqlite_maintenance_fixture",
        join(sqliteQaRoot, "target"),
    );
    return {
        entry,
        env,
        node,
        // The native parent generates the bootstrap and retains its private
        // writer until our own stdin pipe closes or the child completes.
        /** @returns {import("node:child_process").ChildProcessByStdio<import("node:stream").Writable, import("node:stream").Readable | null, import("node:stream").Readable | null>} */
        start(flags, output = "inherit", detached = false) {
            return spawn(
                nativeFixture,
                [
                    join(directory, "native-" + randomUUID()),
                    node,
                    entry,
                    ...flags,
                ],
                {
                    cwd: runtime,
                    env,
                    stdio: ["pipe", output, output],
                    detached,
                },
            );
        },
    };
}
