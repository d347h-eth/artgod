import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import {
    guestPackageSources,
    createGuestBuildDirectories,
} from "./build-guest.mjs";

test("guest SQLite is private to its build, excluding live binaries and stamps", async () => {
    const root = await mkdtemp(path.resolve("tmp/sqlite-fixture-"));
    const source = path.join(root, "locked");
    await mkdir(path.join(source, "build"), { recursive: true });
    await writeFile(
        path.join(source, "package.json"),
        '{"name":"better-sqlite3"}',
    );
    await writeFile(path.join(source, "build", "stamp"), "host");
    const api = await guestPackageSources(root, {
        resolveToUnqualified: (name, issuer) => {
            if (name === "bindings")
                assert.equal(issuer, path.join(source, "package.json"));
            return source;
        },
    });
    const guest = api.resolveToUnqualified("better-sqlite3");
    assert.deepEqual(await readdir(guest), ["package.json"]);
    await mkdir(path.join(guest, "build"));
    await writeFile(path.join(guest, "build", "stamp"), "guest");
    assert.equal(
        await readFile(path.join(source, "build", "stamp"), "utf8"),
        "host",
    );
    assert.equal(
        api.resolveToUnqualified("bindings", guest + "/src/../package.json"),
        source,
    );
});

test("fresh guest builds have isolated writable scratch before launching Yarn", async () => {
    const parent = await mkdtemp(path.resolve("tmp/guest-build-fixture-"));
    for (const id of ["one", "two"]) {
        const run = path.join(parent, id);
        await mkdir(run);
        const { buildTmp } = await createGuestBuildDirectories(run);
        assert.equal(path.dirname(buildTmp), run);
        await writeFile(path.join(buildTmp, "scratch"), id, { flag: "wx" });
    }
});

test("missing runtime SQLite locators fail before path normalization", async () => {
    for (const missing of [null, undefined]) {
        const run = await mkdtemp(path.resolve("tmp/sqlite-missing-"));
        const source = path.join(run, "locked");
        await mkdir(source);
        await writeFile(
            path.join(source, "package.json"),
            '{"name":"better-sqlite3"}',
        );
        const api = await guestPackageSources(run, {
            resolveToUnqualified: (_package, issuer) =>
                issuer === "missing" ? missing : source,
        });
        assert.throws(
            () => api.resolveToUnqualified("better-sqlite3", "missing"),
            /Runtime SQLite locator/,
        );
    }
});
