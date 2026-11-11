#!/usr/bin/env node
import { chmod, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    assertWorktreeTemporaryPath,
    createArtifactRunDirectory,
    hashFile,
    pinFile,
} from "./artifacts.mjs";
import { runOwnedContainer, withOwnedContainer } from "./docker.mjs";
import { readInputPins } from "./input-pins.mjs";
import { executeCommand, preflight, QEMU_ENVIRONMENT } from "./qemu-replay.mjs";
import { inspectToolImageArchive } from "./tool-image-archive.mjs";

const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));
// Package acquisition has its own bounded startup budget, separate from execution.
const TOOL_IMAGE_BUILD_TIMEOUT_MS = 30 * 60_000;
const TOOL_IMAGE_ARCHIVE = "tool-image.tar";
export const CAPSULE_TOOL_PATHS = Object.freeze({
    qemu: "/usr/bin/qemu-system-x86_64",
    qemuImg: "/usr/bin/qemu-img",
    firmware: "/usr/share/qemu/qboot.rom",
});
export const TOOL_IMAGE_ADDRESSING = Object.freeze({
    Recorded: "recorded-image-id",
    SavedManifest: "saved-oci-manifest",
});
const TOOL_NAMES = Object.keys(CAPSULE_TOOL_PATHS);

function exact(value, keys, label) {
    if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        Object.keys(value).sort().join(",") !== [...keys].sort().join(",")
    )
        throw new Error(`${label} requires exactly ${keys.join(", ")}`);
}

function assertPin(pin, label, version = false) {
    exact(
        pin,
        ["path", "sha256", "sizeBytes", ...(version ? ["version"] : [])],
        label,
    );
    if (
        typeof pin.path !== "string" ||
        !pin.path ||
        /[\x00-\x1f]/.test(pin.path) ||
        !/^[a-f0-9]{64}$/.test(pin.sha256 ?? "") ||
        !Number.isSafeInteger(pin.sizeBytes) ||
        pin.sizeBytes <= 0 ||
        (version &&
            (typeof pin.version !== "string" ||
                !pin.version ||
                /[\r\n]/.test(pin.version)))
    )
        throw new Error(`Invalid ${label} byte pin`);
}

export function validateToolCapsule(value, filename) {
    exact(
        value,
        ["version", "architecture", "imageId", "archive", "tools", "build"],
        "Tool capsule",
    );
    if (
        value.version !== 1 ||
        value.architecture !== "amd64" ||
        !/^sha256:[a-f0-9]{64}$/.test(value.imageId ?? "")
    )
        throw new Error(
            "Tool capsule requires version 1, amd64 and an immutable image ID",
        );
    exact(value.tools, TOOL_NAMES, "Capsule tools");
    exact(value.build, ["baseImage", "dockerfileSha256"], "Capsule build");
    if (
        !/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(
            value.build.baseImage ?? "",
        ) ||
        !/^[a-f0-9]{64}$/.test(value.build.dockerfileSha256 ?? "")
    )
        throw new Error(
            "Capsule build provenance must pin its base and Dockerfile",
        );
    const result = structuredClone(value);
    assertPin(value.archive, "Capsule archive");
    result.archive.path = path.resolve(
        path.dirname(filename),
        value.archive.path,
    );
    for (const name of TOOL_NAMES) {
        assertPin(value.tools[name], name, name !== "firmware");
        result.tools[name].path = path.resolve(
            path.dirname(filename),
            value.tools[name].path,
        );
    }
    return result;
}

function assertSuccess(result, operation) {
    if (
        !result ||
        result.code !== 0 ||
        result.signal ||
        result.timedOut ||
        result.outputLimit
    )
        throw new Error(
            `${operation} failed: ${result?.timedOut ? "timeout" : result?.outputLimit ? "output limit" : (result?.signal ?? result?.code)}${result?.stderr ? `; ${result.stderr.slice(-2000)}` : ""}`,
        );
    return result;
}

async function assertToolBytes(name, pin) {
    const metadata = await stat(pin.path);
    if (
        !metadata.isFile() ||
        metadata.size !== pin.sizeBytes ||
        (await hashFile(pin.path)) !== pin.sha256
    )
        throw new Error(`Pinned capsule ${name} bytes changed`);
}

async function assertCapsuleBytes(capsule) {
    for (const [name, pin] of Object.entries({
        archive: capsule.archive,
        ...capsule.tools,
    })) {
        await assertToolBytes(name, pin);
    }
}

async function resolveLoadedToolImage(capsule, execute) {
    const inspect = (image) =>
        execute(
            "docker",
            ["image", "inspect", "--format", "{{json .}}", image],
            { cwd: ROOT, env: process.env, timeoutMs: 15_000 },
        );
    let inspected = await inspect(capsule.imageId);
    let graph;
    // Permission, timeout and malformed inspection failures are not evidence
    // that another address is needed. Admission never searches other images.
    if (
        inspected?.code === 1 &&
        !inspected?.signal &&
        !inspected?.timedOut &&
        !inspected?.outputLimit &&
        /No such image/i.test(inspected?.stderr ?? "")
    ) {
        try {
            graph = await inspectToolImageArchive({
                archive: capsule.archive,
                recordedImageId: capsule.imageId,
            });
        } catch (cause) {
            throw new Error(
                `Capsule image inspection failed: ${inspected.stderr.slice(-2000)}; saved OCI addressing is unqualified: ${cause.message}`,
                { cause },
            );
        }
        inspected = await inspect(graph.runtimeImageId);
    }
    assertSuccess(inspected, "Capsule image inspection");
    const image = JSON.parse(inspected.stdout);
    const runtimeImageId = graph?.runtimeImageId ?? capsule.imageId;
    if (
        image.Id !== runtimeImageId ||
        image.Architecture !== "amd64" ||
        image.Os !== "linux"
    )
        throw new Error(
            "Loaded tool image identity/platform differs from its capsule",
        );
    if (
        graph &&
        (image.Descriptor?.digest !== graph.manifest.digest ||
            image.Descriptor?.size !== graph.manifest.size ||
            image.Descriptor?.mediaType !== graph.manifest.mediaType ||
            image.RootFS?.Type !== "layers" ||
            !isDeepStrictEqual(image.RootFS.Layers, graph.rootfsDiffIds))
    )
        throw new Error("Loaded tool image differs from its saved OCI graph");
    return {
        version: 1,
        recordedImageId: capsule.imageId,
        runtimeImageId,
        addressing: graph
            ? TOOL_IMAGE_ADDRESSING.SavedManifest
            : TOOL_IMAGE_ADDRESSING.Recorded,
        archive: capsule.archive,
        tools: capsule.tools,
        ...(graph ? { graph } : {}),
    };
}

/** Resolve a daemon address without changing the recorded capsule or image.
 * A saved config digest can identify the same image by its proven OCI manifest
 * on a different Docker image store. Only that exact archive graph is eligible.
 */
export async function admitToolCapsuleExecution(
    filename,
    { execute = executeCommand, manifest } = {},
) {
    const absolute = path.resolve(filename);
    const capsule = validateToolCapsule(
        JSON.parse(await readFile(absolute, "utf8")),
        absolute,
    );
    await assertCapsuleBytes(capsule);
    if (manifest)
        for (const name of TOOL_NAMES) {
            if (
                manifest[name].sha256 !== capsule.tools[name].sha256 ||
                manifest[name].sizeBytes !== capsule.tools[name].sizeBytes ||
                (name !== "firmware" &&
                    manifest[name].version !== capsule.tools[name].version)
            )
                throw new Error(
                    `Manifest ${name} does not match the tool capsule`,
                );
        }
    const identity = await resolveLoadedToolImage(capsule, execute);
    await assertCapsuleBytes(capsule);
    return { capsule, identity };
}

/** Read-only admission never pulls, loads or rebuilds an absent tool image. */
export async function admitToolCapsule(filename, options = {}) {
    return (await admitToolCapsuleExecution(filename, options)).capsule;
}

/** Keep the original function-only adapter contract for existing consumers. */
export async function createToolCapsuleExecutor(options) {
    return (await createToolCapsuleExecution(options)).execute;
}

/** Admit the executor and its separate, reportable image-address evidence. */
export async function createToolCapsuleExecution({
    filename,
    manifest,
    execute = executeCommand,
}) {
    const { capsule, identity } = await admitToolCapsuleExecution(filename, {
        execute,
        manifest,
    });
    for (const name of ["firmware", "kernel", "guest", "scenario"])
        if (
            manifest[name] &&
            !path.resolve(manifest[name].path).startsWith(`${ROOT}${path.sep}`)
        )
            throw new Error(
                `Capsule ${name} input must be inside the mounted worktree`,
            );
    const files = new Map(
        ["qemu", "qemuImg"].map((name) => [
            manifest[name].path,
            CAPSULE_TOOL_PATHS[name],
        ]),
    );
    const engineExecute = async (file, args, options = {}) => {
        if (
            !files.has(file) ||
            !Array.isArray(args) ||
            args.some(
                (arg) => typeof arg !== "string" || /[\x00-\x1f]/.test(arg),
            )
        )
            throw new Error(
                "Capsule executor accepts only the admitted engine binaries and argument strings",
            );
        if (options.env && !isDeepStrictEqual(options.env, QEMU_ENVIRONMENT))
            throw new Error(
                "Capsule engine environment must match the fixed replay profile",
            );
        const cwd = path.resolve(options.cwd ?? ROOT);
        if (cwd !== ROOT) await assertWorktreeTemporaryPath(cwd);
        for (const target of [options.stdoutPath, options.stderrPath])
            if (target) await assertWorktreeTemporaryPath(target);
        await assertCapsuleBytes(capsule);
        const workload = [
            "/usr/bin/env",
            "-i",
            ...Object.entries(QEMU_ENVIRONMENT).map(
                ([key, value]) => `${key}=${value}`,
            ),
            files.get(file),
            ...args,
        ];
        const { value, artifactsDirectory } = await withOwnedContainer(
            {
                image: identity.runtimeImageId,
                command: workload,
                mounts: [
                    { source: ROOT, target: ROOT },
                    ...(cwd === ROOT
                        ? []
                        : [{ source: cwd, target: cwd, readOnly: false }]),
                ],
                workdir: cwd,
                timeoutMs: options.timeoutMs ?? 15_000,
                execute: async (binary, dockerArgs, dockerOptions) =>
                    execute(binary, dockerArgs, {
                        ...dockerOptions,
                        ...(dockerArgs[0] === "start"
                            ? {
                                  ...(options.stdoutPath
                                      ? { stdoutPath: options.stdoutPath }
                                      : {}),
                                  ...(options.stderrPath
                                      ? { stderrPath: options.stderrPath }
                                      : {}),
                              }
                            : {}),
                    }),
            },
            async (container) => {
                // Derived runtime addressing is separate evidence. Keep the
                // original capsule/imageId bytes and recorded QEMU argv intact.
                await writeFile(
                    path.join(
                        container.artifactsDirectory,
                        "tool-image-admission.json",
                    ),
                    `${JSON.stringify(identity, null, 2)}\n`,
                    { flag: "wx" },
                );
                return container.start();
            },
        );
        await assertCapsuleBytes(capsule);
        return { ...value, dockerArtifacts: artifactsDirectory };
    };
    // Do not expose the object captured by the executor: callers may retain or
    // project their receipt without being able to change its admitted address.
    return { execute: engineExecute, identity: structuredClone(identity) };
}

/** Explicit provisioning builds packages inside a disposable image, never on the host. */
export async function prepareToolCapsule({
    outputRoot = path.join(ROOT, "tmp/simulation-tools"),
    execute = executeCommand,
} = {}) {
    const pins = await readInputPins();
    const directory = await createArtifactRunDirectory(outputRoot, "tools-");
    const context = path.join(directory, "context");
    await mkdir(context);
    const dockerfile = `FROM ${pins.toolBaseImage}\nRUN apt-get update && apt-get install -y --no-install-recommends qemu-system-x86 qemu-system-data qemu-utils && rm -rf /var/lib/apt/lists/*\nENV LANG=C LC_ALL=C TZ=UTC\nENTRYPOINT []\nCMD ["/usr/bin/true"]\n`;
    const dockerfilePath = path.join(context, "Dockerfile");
    await writeFile(dockerfilePath, dockerfile);
    let sequence = 0;
    const command = async (args, timeoutMs = 600_000) => {
        const prefix = path.join(directory, `docker-${++sequence}`);
        const result = await execute("docker", args, {
            cwd: ROOT,
            env: process.env,
            timeoutMs,
            stdoutPath: `${prefix}.stdout`,
            stderrPath: `${prefix}.stderr`,
        });
        return assertSuccess(result, `Docker ${args[0]}`);
    };
    const iid = path.join(directory, "image.id");
    await command(
        [
            "build",
            "--platform",
            "linux/amd64",
            "--network",
            "default",
            "--iidfile",
            iid,
            "--file",
            dockerfilePath,
            context,
        ],
        TOOL_IMAGE_BUILD_TIMEOUT_MS,
    );
    const imageId = (await readFile(iid, "utf8")).trim();
    if (!/^sha256:[a-f0-9]{64}$/.test(imageId))
        throw new Error("Docker returned an invalid tool image ID");
    const archive = path.join(directory, TOOL_IMAGE_ARCHIVE);
    await command(["image", "save", "--output", archive, imageId]);
    const tools = await extractToolFiles(directory, imageId, execute);
    const capsule = {
        version: 1,
        architecture: "amd64",
        imageId,
        archive: await pinFile(archive, directory),
        tools,
        build: {
            baseImage: pins.toolBaseImage,
            dockerfileSha256: await hashFile(dockerfilePath),
        },
    };
    return publishCapsule(directory, capsule, execute);
}

async function extractToolFiles(directory, imageId, execute) {
    const tools = {};
    await withOwnedContainer(
        {
            image: imageId,
            artifactParent: path.join(directory, "containers"),
            execute,
        },
        async (container) => {
            for (const name of TOOL_NAMES) {
                const destination = path.join(
                    directory,
                    path.basename(CAPSULE_TOOL_PATHS[name]),
                );
                await container.copyFrom(CAPSULE_TOOL_PATHS[name], destination);
                await chmod(destination, name === "firmware" ? 0o444 : 0o555);
                tools[name] = await pinFile(destination, directory);
            }
        },
    );
    for (const name of ["qemu", "qemuImg"]) {
        const version = await runOwnedContainer({
            image: imageId,
            command: [CAPSULE_TOOL_PATHS[name], "--version"],
            artifactParent: path.join(directory, "containers"),
            execute,
        });
        tools[name].version = version.stdout.split(/\r?\n/, 1)[0];
    }
    return tools;
}

async function publishCapsule(directory, capsule, execute) {
    const filename = path.join(directory, "tool-capsule.json");
    const resolved = validateToolCapsule(capsule, filename);
    await assertCapsuleBytes(resolved);
    await resolveLoadedToolImage(resolved, execute);
    await assertCapsuleBytes(resolved);
    await writeFile(filename, `${JSON.stringify(capsule, null, 2)}\n`, {
        flag: "wx",
    });
    return { directory, filename, capsule };
}

async function loadToolImage(archive, execute, directory) {
    await assertToolBytes("archive", archive);
    assertSuccess(
        await execute("docker", ["image", "load", "--input", archive.path], {
            cwd: ROOT,
            env: process.env,
            timeoutMs: 600_000,
            ...(directory
                ? {
                      stdoutPath: path.join(directory, "docker-load.stdout"),
                      stderrPath: path.join(directory, "docker-load.stderr"),
                  }
                : {}),
        }),
        "Capsule image load",
    );
}

/** Materialize the original complete image and its tools from explicit byte pins. */
export async function materializeToolCapsule({
    capsule,
    materializeArchive,
    outputRoot = path.join(ROOT, "tmp/simulation-tools"),
    execute = executeCommand,
}) {
    const directory = await createArtifactRunDirectory(outputRoot, "tools-");
    const filename = path.join(directory, "tool-capsule.json");
    const resolved = validateToolCapsule(capsule, filename);
    if (
        capsule.archive.path !== TOOL_IMAGE_ARCHIVE ||
        TOOL_NAMES.some(
            (name) =>
                capsule.tools[name].path !==
                path.basename(CAPSULE_TOOL_PATHS[name]),
        )
    )
        throw new Error(
            "Published capsule must use the standard local member names",
        );
    await materializeArchive(resolved.archive.path);
    // Require the portable archive form before importing it into the daemon.
    await inspectToolImageArchive({
        archive: resolved.archive,
        recordedImageId: resolved.imageId,
    });
    await loadToolImage(resolved.archive, execute, directory);
    const { runtimeImageId } = await resolveLoadedToolImage(resolved, execute);
    const tools = await extractToolFiles(directory, runtimeImageId, execute);
    if (!isDeepStrictEqual(tools, capsule.tools))
        throw new Error(
            "Extracted tools differ from the published capsule pins",
        );
    return publishCapsule(directory, capsule, execute);
}

/** Restore only an explicitly selected, byte-verified saved image. */
export async function restoreToolCapsule(
    filename,
    { execute = executeCommand } = {},
) {
    const absolute = path.resolve(filename);
    const capsule = validateToolCapsule(
        JSON.parse(await readFile(absolute, "utf8")),
        absolute,
    );
    await assertCapsuleBytes(capsule);
    await loadToolImage(capsule.archive, execute);
    return await admitToolCapsule(absolute, { execute });
}

/** Select a new engine for a new execution; this never modifies an existing run. */
export async function bindToolCapsule({
    manifestFile,
    capsuleFile,
    outputRoot = path.join(ROOT, "tmp/simulation-tools"),
    execute = executeCommand,
}) {
    const admitted = await preflight(manifestFile, { execute });
    const capsule = await admitToolCapsule(capsuleFile, { execute });
    const manifest = {
        ...admitted.manifest,
        ...Object.fromEntries(
            TOOL_NAMES.map((name) => [name, capsule.tools[name]]),
        ),
        toolCapsule: await pinFile(path.resolve(capsuleFile)),
    };
    const directory = await createArtifactRunDirectory(outputRoot, "bound-");
    const manifestPath = path.join(directory, "manifest.json");
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    await preflight(manifestPath, { execute });
    return { directory, manifestPath, manifest };
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
    const args = process.argv.slice(2);
    const run = () => {
        if (args.length === 1 && args[0] === "build")
            return prepareToolCapsule();
        if (args.length === 2 && args[0] === "restore")
            return restoreToolCapsule(args[1]);
        if (
            args.length === 5 &&
            args[0] === "bind" &&
            args[1] === "--manifest" &&
            args[3] === "--capsule"
        )
            return bindToolCapsule({
                manifestFile: args[2],
                capsuleFile: args[4],
            });
        throw new Error(
            "Usage: tool-capsule.mjs build | restore FILE | bind --manifest FILE --capsule FILE",
        );
    };
    Promise.resolve()
        .then(run)
        .then((result) => console.log(JSON.stringify(result, null, 2)))
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}
