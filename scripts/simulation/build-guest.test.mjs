import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { guestPackageSources } from "./build-guest.mjs";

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
        api.resolveToUnqualified("bindings", path.join(guest, "package.json")),
        source,
    );
});
