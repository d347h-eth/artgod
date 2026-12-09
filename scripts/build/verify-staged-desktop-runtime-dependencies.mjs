import { lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { DESKTOP_RUNTIME_DEPENDENCY_ROOTS } from "./native-runtime-dependencies.mjs";
import { runRedactedCommand } from "./secret-output-redaction.mjs";

const probePath = fileURLToPath(
    new URL("./probe-staged-desktop-runtime.mjs", import.meta.url),
);
const nativeSmokeTimeoutMs = 60_000;

// Loads and executes each staged native package through its production issuer tree.
export async function verifyStagedDesktopRuntimeDependencies({
    resourcesRootDir,
    nodeBinaryPath,
    environment = process.env,
    orderbookBrowserCache,
    timeoutMs = nativeSmokeTimeoutMs,
}) {
    const childEnvironment = { ...environment };
    // Exercise normal node_modules resolution without inheriting the build's PnP hook.
    delete childEnvironment.NODE_OPTIONS;
    delete childEnvironment.NODE_PATH;
    await assertRegularFile(nodeBinaryPath, "bundled Node binary");

    for (const runtime of Object.values(DESKTOP_RUNTIME_DEPENDENCY_ROOTS)) {
        const issuerPath = path.join(
            resourcesRootDir,
            runtime.directoryName,
            runtime.issuerRelativePath,
        );
        await assertRegularFile(
            issuerPath,
            `${runtime.directoryName} desktop runtime artifact`,
        );
        const probe = {
            issuerPath,
            includeSharp: runtime.includeSharp,
            browserCache:
                runtime === DESKTOP_RUNTIME_DEPENDENCY_ROOTS.Indexer
                    ? orderbookBrowserCache
                    : undefined,
        };
        console.log(
            `Checking ${runtime.directoryName} staged native dependencies.`,
        );
        try {
            await runRedactedCommand(
                nodeBinaryPath,
                [probePath, JSON.stringify(probe)],
                {
                    cwd: resourcesRootDir,
                    env: childEnvironment,
                    timeoutMs,
                    stream: true,
                },
            );
        } catch (error) {
            throw new Error(
                `${runtime.directoryName} staged native dependency smoke failed: ${error.message}`,
                { cause: error },
            );
        }
    }
}

async function assertRegularFile(filePath, description) {
    let metadata;
    try {
        metadata = await lstat(filePath);
    } catch (error) {
        throw new Error(`${description} is unavailable: ${filePath}. ${error}`);
    }
    if (metadata.isSymbolicLink() || !metadata.isFile()) {
        throw new Error(`${description} is not a regular file: ${filePath}`);
    }
}

const invokedScriptPath = process.argv[1]
    ? path.resolve(process.argv[1])
    : undefined;
if (
    invokedScriptPath &&
    import.meta.url === pathToFileURL(invokedScriptPath).href
) {
    const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
    const rootDir = path.resolve(scriptDirectory, "../..");
    const resourcesRootDir = path.join(
        rootDir,
        "src-tauri",
        "resources",
        "runtime",
    );
    const nodeBinaryPath = path.join(
        resourcesRootDir,
        "node",
        process.platform === "win32" ? "node.exe" : "node",
    );
    await verifyStagedDesktopRuntimeDependencies({
        resourcesRootDir,
        nodeBinaryPath,
    });
    console.log("Verified staged desktop native runtime dependencies.");
}
