import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
    fetchCrateVersions,
    parseSparseIndexPackageMetadata,
    CRATES_IO_REGISTRY_SOURCE,
} from "./cargo-age-gate-utils.mjs";

const version = {
    num: "1.2.3",
    created_at: "2026-01-01T00:00:00Z",
    yanked: false,
};
const success = () => Response.json({ versions: [version] });

test("rate limiting retries public metadata without changing version-age input", async () => {
    const waits = [];
    const replies = [
        new Response(null, { status: 429, headers: { "retry-after": "2" } }),
        success(),
    ];
    const versions = await fetchCrateVersions("fixture", {
        fetchImplementation: async () => replies.shift(),
        delay: async (milliseconds) => {
            waits.push(milliseconds);
        },
    });
    assert.deepEqual(waits, [2000, 1000]);
    assert.deepEqual(versions, [
        {
            number: version.num,
            createdAt: new Date(version.created_at),
            yanked: false,
        },
    ]);
});

test("HTTP-date waits are respected and excessive waits are bounded", async () => {
    for (const retryAfter of [
        new Date(Date.now() + 120_000).toUTCString(),
        "120",
    ]) {
        const waits = [];
        let calls = 0;
        await fetchCrateVersions("fixture", {
            fetchImplementation: async () =>
                ++calls === 1
                    ? new Response(null, {
                          status: 429,
                          headers: { "retry-after": retryAfter },
                      })
                    : success(),
            delay: async (milliseconds) => {
                waits.push(milliseconds);
            },
        });
        assert.deepEqual(waits, [30_000, 1000]);
    }
});

test("exhausted rate limits fail after three bounded retries", async () => {
    const waits = [];
    let calls = 0;
    await assert.rejects(
        fetchCrateVersions("fixture", {
            fetchImplementation: async () => {
                calls += 1;
                return new Response(null, { status: 429 });
            },
            delay: async (milliseconds) => {
                waits.push(milliseconds);
            },
        }),
        /metadata request failed.*429/,
    );
    assert.equal(calls, 4);
    assert.deepEqual(waits, [1000, 2000, 4000, 1000]);
});

test("other metadata failures are not retried or treated as eligible", async () => {
    let calls = 0;
    await assert.rejects(
        fetchCrateVersions("fixture", {
            fetchImplementation: async () => {
                calls += 1;
                return new Response(null, { status: 503 });
            },
            delay: async () => {
                throw new Error("Unexpected retry");
            },
        }),
        /metadata request failed.*503/,
    );
    assert.equal(calls, 1);
});

const checksum = "ab".repeat(32);
const locked = { name: "fixture", version: "1.2.3", checksum };
const cached = {
    name: locked.name,
    vers: locked.version,
    cksum: checksum,
    pubtime: "2020-01-01T00:00:00Z",
    yanked: false,
};
const sparseRecord = (record) =>
    Buffer.from(
        `\x03\x02\0\0\0etag: fixture\0${record.vers}\0${JSON.stringify(record)}\0`,
    );

test("sparse metadata requires an exact checksum, unique version and valid publication time", () => {
    assert.equal(
        parseSparseIndexPackageMetadata(
            sparseRecord(cached),
            locked,
        ).createdAt.toISOString(),
        "2020-01-01T00:00:00.000Z",
    );
    assert.throws(
        () =>
            parseSparseIndexPackageMetadata(
                sparseRecord({ ...cached, cksum: "cd".repeat(32) }),
                locked,
            ),
        /checksum/,
    );
    assert.throws(
        () =>
            parseSparseIndexPackageMetadata(
                sparseRecord({ ...cached, vers: "2.0.0" }),
                locked,
            ),
        /unique locked version/,
    );
    for (const pubtime of [undefined, "invalid", "2026-02-30T00:00:00Z"]) {
        assert.throws(
            () =>
                parseSparseIndexPackageMetadata(
                    sparseRecord({ ...cached, pubtime }),
                    locked,
                ),
            /publication time/,
        );
    }
    assert.throws(
        () => parseSparseIndexPackageMetadata(Buffer.from("malformed"), locked),
        /format/,
    );
});

test("offline CLI fails closed on missing cache, fresh versions and expired exceptions", async () => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    const base = path.join(root, "tmp", "cargo-age-gate-tests");
    await mkdir(base, { recursive: true });
    const directory = await mkdtemp(path.join(base, "offline-"));
    const cache = path.join(directory, "index", ".cache", "fi", "xt");
    await mkdir(cache, { recursive: true });
    const registryConfig = path.join(directory, "index", "config.json");
    // Deliberately assert the official registry's serialized config boundary.
    await writeFile(
        registryConfig,
        JSON.stringify({
            dl: "https://static.crates.io/crates",
            api: "https://crates.io",
        }),
    );
    const lockfile = path.join(directory, "Cargo.lock");
    const config = path.join(directory, "policy.json");
    await writeFile(
        lockfile,
        `version = 4\n[[package]]\nname = "fixture"\nversion = "1.2.3"\nsource = "${CRATES_IO_REGISTRY_SOURCE}"\nchecksum = "${checksum}"\n`,
    );
    const policy = { minimumAgeDays: 30, freshVersionExceptions: [] };
    await writeFile(config, JSON.stringify(policy));
    async function invoke() {
        const child = spawn(
            process.execPath,
            [
                "scripts/security/cargo-age-gate.mjs",
                "--lockfile",
                lockfile,
                "--config",
                config,
                "--sparse-index",
                path.join(directory, "index"),
            ],
            { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
        );
        let output = "";
        child.stdout.on("data", (chunk) => {
            output += chunk;
        });
        child.stderr.on("data", (chunk) => {
            output += chunk;
        });
        const code = await new Promise((resolve, reject) => {
            child.on("close", resolve);
            child.on("error", reject);
        });
        return { code, output };
    }
    assert.notEqual((await invoke()).code, 0, "missing metadata cannot pass");
    await writeFile(path.join(cache, locked.name), sparseRecord(cached));
    const eligible = await invoke();
    assert.equal(eligible.code, 0, eligible.output);
    assert.match(
        eligible.output,
        /operator-selected Cargo sparse-index cache.*checksum verified/,
    );
    await writeFile(
        registryConfig,
        JSON.stringify({
            dl: "https://mirror.invalid/crates",
            api: "https://crates.io",
        }),
    );
    assert.notEqual(
        (await invoke()).code,
        0,
        "a mirror cannot satisfy the official-source prerequisite",
    );
    await writeFile(
        registryConfig,
        JSON.stringify({
            dl: "https://static.crates.io/crates",
            api: "https://crates.io",
        }),
    );
    await writeFile(
        path.join(cache, locked.name),
        sparseRecord({ ...cached, pubtime: new Date().toISOString() }),
    );
    assert.notEqual((await invoke()).code, 0, "fresh dependency cannot pass");
    policy.freshVersionExceptions.push({
        ...locked,
        reason: "Fixture exception",
        expiresOn: "2000-01-01",
    });
    await writeFile(config, JSON.stringify(policy));
    assert.notEqual((await invoke()).code, 0, "expired exception cannot pass");
});

test("sparse cache rejects incomplete framing, mismatched pairs and duplicated records", () => {
    const valid = sparseRecord(cached);
    for (const source of [
        Buffer.from(`\x03\0${JSON.stringify(cached)}`),
        valid.subarray(0, valid.length - 1),
        Buffer.from(
            valid.toString().replace(`\0${cached.vers}\0`, "\x009.9.9\0"),
        ),
        Buffer.concat([
            valid,
            Buffer.from(`${cached.vers}\0${JSON.stringify(cached)}\0`),
        ]),
        Buffer.from(`\x03\x02\0\0\0etag: fixture\0${cached.vers}\0`),
    ]) {
        assert.throws(() => parseSparseIndexPackageMetadata(source, locked));
    }
});
