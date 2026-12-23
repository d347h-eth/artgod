// AppImage-only helper. The .deb obtains the same tool from the host package manager.
import { execFileSync, spawnSync } from "node:child_process";
import {
    chmod,
    lstat,
    mkdir,
    mkdtemp,
    readFile,
    rm,
    writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { zstdDecompressSync } from "node:zlib";
import manifest from "../../config/linux-browser-trust.json" with { type: "json" };
import { resolveDesktopRuntimePackageSource } from "./desktop-runtime-dependency-staging.mjs";
import { NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES } from "./native-runtime-dependencies.mjs";
import { DESKTOP_CARGO_PROJECTS } from "./cargo-projects.mjs";
import { runRedactedCommand } from "./secret-output-redaction.mjs";
import { assertSqliteSecurityVersion } from "./sqlite-runtime-security.mjs";
import {
    assertPinnedInputAge,
    assertPinnedInputBytesContract,
    materializePinnedInput,
} from "./pinned-build-inputs.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const native = readFileSync(
    new URL(
        "../../src-tauri/crates/artgod-runtime-identity/src/trust.rs",
        import.meta.url,
    ),
    "utf8",
);
const location = native.match(
    /pub const APPIMAGE_NSS_DIRECTORY: &str = "(libexec\/[a-z0-9-]+)";/,
);
if (!location)
    throw new Error("Missing native AppImage browser trust directory");
export const APPIMAGE_NSS_DIRECTORY = path.join("usr", location[1]);
export const NSS_STAGING_NAME = path.basename(APPIMAGE_NSS_DIRECTORY);
const library = "./usr/lib/x86_64-linux-gnu/";
const packages = {
    libnspr4: {
        component: "main",
        source: "nspr",
        members: ["libnspr4.so", "libplc4.so", "libplds4.so"].map(
            (name) => library + name,
        ),
    },
    libnss3: {
        component: "main",
        source: "nss",
        members: [
            ...[
                "libnss3.so",
                "libnssutil3.so",
                "libsmime3.so",
                "libssl3.so",
            ].map((name) => library + name),
            // NSS dynamically opens the software token and crypto provider.
            ...["libsoftokn3", "libfreebl3", "libfreeblpriv3"].flatMap((name) =>
                [".so", ".chk"].map((ext) => library + "nss/" + name + ext),
            ),
        ],
    },
    "libnss3-tools": {
        component: "universe",
        source: "nss",
        members: ["./usr/bin/certutil"],
    },
};
const maxBuffer = 32 * 1024 * 1024;
const releaseRoot = (snapshot = manifest.snapshot) =>
    "https://snapshot.ubuntu.com/ubuntu/" + snapshot + "/";

export function validateBrowserTrustInputs(
    record = manifest,
    now = new Date(),
) {
    if (
        record?.schemaVersion !== 1 ||
        !/^\d{8}T\d{6}Z$/.test(record.snapshot) ||
        !Array.isArray(record.packages) ||
        record.packages.length !== Object.keys(packages).length
    )
        throw new Error("Invalid Linux browser trust manifest");
    // The complete snapshot is a conservative upper bound for publication.
    const publishedAt = record.snapshot.replace(
        /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/,
        "$1-$2-$3T$4:$5:$6Z",
    );
    const base = releaseRoot(record.snapshot);
    const seen = new Set();
    const inputs = record.packages.map((input) => {
        assertPinnedInputBytesContract(input);
        const spec = packages[input.package];
        if (
            !Object.hasOwn(packages, input.package) ||
            seen.has(input.package) ||
            !/^2:\d+(?:\.\d+)+-[a-z0-9.]+$/.test(input.version) ||
            input.fileName !==
                input.package + "_" + input.version.slice(2) + "_amd64.deb"
        )
            throw new Error(
                "Invalid pinned browser trust package " + input.fileName,
            );
        seen.add(input.package);
        const filename =
            "pool/" +
            spec.component +
            "/n/" +
            spec.source +
            "/" +
            input.fileName;
        return {
            ...input,
            ...spec,
            filename,
            url: base + filename,
            publishedAt,
        };
    });
    if (
        inputs.find((p) => p.package === "libnss3").version !==
        inputs.find((p) => p.package === "libnss3-tools").version
    )
        throw new Error("NSS tool and libraries must match");
    const archive = base + "dists/jammy-security/";
    const release = {
        fileName: record.snapshot + "-InRelease",
        sizeBytes: record.releaseSizeBytes,
        sha256: record.releaseSha256,
        url: archive + "InRelease",
        publishedAt,
    };
    const indexes = ["main", "universe"].map((component) => {
        const filename = component + "/binary-amd64/Packages.xz";
        const entry = record.indexes?.[component];
        return {
            component,
            filename,
            fileName: record.snapshot + "-" + component + ".xz",
            sizeBytes: entry?.sizeBytes,
            sha256: entry?.sha256,
            url: archive + filename,
            publishedAt,
        };
    });
    for (const input of [release, ...indexes, ...inputs]) {
        assertPinnedInputBytesContract(input);
        assertPinnedInputAge(input, record.minimumAgeDays, now);
    }
    return { release, indexes, inputs };
}

// Pin the reviewed InRelease and both package indexes. Verify the same
// metadata chain on a warm cache, without relying on the build host distro.
export async function prepareBrowserTrustArchives(
    cacheDirectory,
    fetchImplementation = fetch,
) {
    const { release, indexes, inputs } = validateBrowserTrustInputs();
    const cache = path.join(cacheDirectory, "browser-trust");
    await mkdir(cache, { recursive: true, mode: 0o700 });
    if (!(await lstat(cache)).isDirectory())
        throw new Error("Unsafe browser trust cache");
    // Release metadata is itself an independently checked, pinned build input.
    // Check publication in the selected snapshot before accepting any archives.
    const materialize = (input) =>
        materializePinnedInput({
            input,
            destinationPath: path.join(cache, input.fileName),
            temporaryDirectory: cache,
            fetchImplementation,
            verifyProvenance: async ({ url }) => {
                if (!url.startsWith(releaseRoot()))
                    throw new Error("Unexpected Ubuntu snapshot location");
            },
        });
    const metadata = await readFile(await materialize(release), "utf8");
    const date = Date.parse(metadata.match(/^Date: (.+)$/m)?.[1]);
    if (
        !Number.isFinite(date) ||
        date > Date.parse(release.publishedAt) ||
        !metadata.includes("\nSuite: jammy-security\n")
    )
        throw new Error(
            "Unexpected publication date or series in Ubuntu metadata",
        );
    const paths = [];
    for (const index of indexes) {
        if (
            !metadata
                .split("\n")
                .some(
                    (line) =>
                        line.trim().split(/\s+/).join(" ") ===
                        [index.sha256, index.sizeBytes, index.filename].join(
                            " ",
                        ),
                )
        )
            throw new Error(
                "Ubuntu release index mismatch for " + index.component,
            );
        const indexPath = await materialize(index);
        const contents =
            "\n" +
            execFileSync("xz", ["-dc", indexPath], {
                encoding: "utf8",
                maxBuffer,
            }) +
            "\n\n";
        for (const input of inputs.filter(
            (p) => p.component === index.component,
        )) {
            const match = contents.indexOf(
                "\nPackage: " + input.package + "\n",
            );
            const fields = contents
                .slice(match + 1, contents.indexOf("\n\n", match + 1))
                .split("\n");
            if (
                match < 0 ||
                ![
                    "Package: " + input.package,
                    "Version: " + input.version,
                    "Architecture: amd64",
                    "Filename: " + input.filename,
                    "SHA256: " + input.sha256,
                    "Size: " + input.sizeBytes,
                ].every((field) => fields.includes(field))
            )
                throw new Error(
                    "Ubuntu package metadata mismatch for " + input.fileName,
                );
            paths.push({ input, archive: await materialize(input) });
        }
    }
    return paths;
}

// Extract only reviewed files, without running package scripts or following
// archive symlinks. Both ar and tar are part of the Linux build prerequisites.
function dataArchive(archive) {
    const member = execFileSync("ar", ["t", archive], { encoding: "utf8" })
        .split("\n")
        .find((name) => /^data\.tar\.(xz|zst)$/.test(name));
    if (!member) throw new Error("Unsupported browser trust archive");
    const input = execFileSync("ar", ["p", archive, member], { maxBuffer });
    return member.endsWith(".xz")
        ? execFileSync("xz", ["-dc"], { input, maxBuffer })
        : zstdDecompressSync(input, { maxOutputLength: maxBuffer });
}

export async function stageBrowserTrust({
    cacheDirectory,
    localToolsDirectory,
}) {
    const archives = await prepareBrowserTrustArchives(cacheDirectory);
    const out = path.join(localToolsDirectory, NSS_STAGING_NAME);
    await rm(out, { force: true, recursive: true });
    await mkdir(out, { mode: 0o755 });
    const sources = new Set();
    for (const { input, archive } of archives) {
        const data = dataArchive(archive);
        for (const member of [
            ...input.members,
            "./usr/share/doc/" + input.package + "/copyright",
        ]) {
            const name = member.endsWith("/copyright")
                ? input.package + "-copyright"
                : path.basename(member);
            const file = execFileSync("tar", ["-xOf", "-", member], {
                input: data,
                maxBuffer,
            });
            if (!file.length) throw new Error("Empty NSS member " + member);
            await writeFile(path.join(out, name), file, {
                flag: "wx",
                mode: name === "certutil" ? 0o755 : 0o644,
            });
        }
        const source = input.source;
        sources.add(
            new URL(
                "pool/main/n/" +
                    source +
                    "/" +
                    source +
                    "_" +
                    input.version.slice(2) +
                    ".dsc",
                releaseRoot(),
            ).href,
        );
    }
    await writeFile(
        path.join(out, "SOURCES.txt"),
        "Mozilla NSS and NSPR, MPL 2.0\nhttps://www.mozilla.org/MPL/2.0/\nSource packages and build metadata\n" +
            [...sources].join("\n") +
            "\nSQLite amalgamation from the project's locked better-sqlite3 package.\n",
    );

    // libsoftokn3 opens SQLite at runtime. Reuse the audited amalgamation
    // already built by the project instead of taking a second distro version.
    const sqlite = await resolveDesktopRuntimePackageSource({
        packageName: NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3,
        issuerPath: path.join(root, "package.json"),
    });
    const source = path.join(sqlite, "deps/sqlite3/sqlite3.c");
    const version = (await readFile(source, "utf8")).match(
        /^#define SQLITE_VERSION\s+"([\d.]+)"/m,
    )?.[1];
    assertSqliteSecurityVersion(version);
    const output = path.join(out, "libsqlite3.so.0");
    execFileSync("cc", [
        "-shared",
        "-fPIC",
        "-O2",
        "-DSQLITE_OMIT_LOAD_EXTENSION",
        "-Wl,-soname,libsqlite3.so.0,-z,relro,-z,now",
        "-o",
        output,
        source,
        "-lm",
        "-pthread",
    ]);
    await chmod(output, 0o644);
    await probeBrowserTrustTool(out);
}

// Exercise the executable from both staging and the extracted release. No
// browser discovery or operations outside the disposable database are needed.
export async function probeBrowserTrustTool(directory) {
    await mkdir(path.join(root, "tmp"), { recursive: true });
    const sandbox = await mkdtemp(path.join(root, "tmp", "certutil-"));
    try {
        const env = {
            HOME: sandbox,
            LC_ALL: "C",
            LD_LIBRARY_PATH: directory,
            LD_DEBUG: "libs",
        };
        const db = "sql:" + sandbox;
        const run = spawnSync(
            path.join(directory, "certutil"),
            ["-N", "-d", db, "--empty-password"],
            { env, encoding: "utf8", timeout: 15000 },
        );
        if (
            run.status !== 0 ||
            !(await lstat(path.join(sandbox, "cert9.db"))).isFile()
        )
            throw new Error("Bundled certutil cannot initialize NSS");
        for (const lib of [
            "libnss3.so",
            "libnspr4.so",
            "libplc4.so",
            "libplds4.so",
            "libnssutil3.so",
            "libssl3.so",
            "libsmime3.so",
            "libsoftokn3.so",
            "libfreeblpriv3.so",
            "libsqlite3.so.0",
        ]) {
            if (
                !run.stderr
                    .split("\n")
                    .some((line) =>
                        line
                            .trimEnd()
                            .endsWith(
                                "calling init: " + path.join(directory, lib),
                            ),
                    )
            )
                throw new Error("Bundled certutil did not load private " + lib);
        }
    } finally {
        await rm(sandbox, { force: true, recursive: true });
    }
}

// The same Rust lifecycle tests run against the extracted AppImage tool on
// Linux CI. Only test code consumes this path. Production resolves current_exe.
export async function verifyPackagedBrowserTrust(directory) {
    await probeBrowserTrustTool(directory);
    await runRedactedCommand(
        "cargo",
        [
            "test",
            "--locked",
            "--manifest-path",
            DESKTOP_CARGO_PROJECTS.RuntimeIdentity.manifestPath,
            "--test",
            "lifecycle",
        ],
        {
            cwd: root,
            env: {
                ...process.env,
                ARTGOD_TEST_APPIMAGE_USR: path.resolve(directory, "../.."),
            },
            stream: true,
        },
    );
}
