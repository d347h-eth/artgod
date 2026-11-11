import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
    assertInputPublicationTimestamp,
    GITHUB_RELEASE_ASSET_URL_PATTERN,
    materializePinnedInput,
    verifyGithubReleaseInputProvenance,
} from "../build/pinned-build-inputs.mjs";
import {
    materializeToolCapsule,
    validateToolCapsule,
} from "./tool-capsule.mjs";

const DEFAULT_ENGINE_PIN = fileURLToPath(
    new URL("../../config/simulation-engine.json", import.meta.url),
);
const ASSET_FIELDS = [
    "assetName",
    "publishedAt",
    "releaseTag",
    "sourceRevision",
    "url",
];

export function validatePublishedEnginePin(pin, filename) {
    const { asset, capsule } = pin ?? {};
    if (
        !pin ||
        Object.keys(pin).sort().join(",") !== "asset,capsule,version" ||
        pin.version !== 1 ||
        !asset ||
        Object.keys(asset).sort().join(",") !== ASSET_FIELDS.join(",") ||
        typeof asset.url !== "string" ||
        !GITHUB_RELEASE_ASSET_URL_PATTERN.test(asset.url) ||
        typeof asset.assetName !== "string" ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(asset.assetName) ||
        typeof asset.releaseTag !== "string" ||
        !/^simulation-engine-[a-zA-Z0-9._-]+$/.test(asset.releaseTag) ||
        typeof asset.sourceRevision !== "string" ||
        !/^[a-f0-9]{40}$/.test(asset.sourceRevision)
    )
        throw new Error(
            "Published engine pin requires a specific release asset and source revision",
        );
    assertInputPublicationTimestamp(asset.publishedAt, asset.assetName);
    validateToolCapsule(capsule, filename);
    return structuredClone(pin);
}

/** Resolve the explicit release asset and install its verified saved image. */
export async function preparePublishedEngine({
    pinFile = DEFAULT_ENGINE_PIN,
    outputRoot,
    execute,
    fetchImplementation,
    environment,
} = {}) {
    const { asset, capsule } = validatePublishedEnginePin(
        JSON.parse(await readFile(pinFile, "utf8")),
        pinFile,
    );
    return materializeToolCapsule({
        capsule,
        outputRoot,
        execute,
        materializeArchive: (destinationPath) =>
            materializePinnedInput({
                input: {
                    ...asset,
                    fileName: capsule.archive.path,
                    sizeBytes: capsule.archive.sizeBytes,
                    sha256: capsule.archive.sha256,
                },
                destinationPath,
                temporaryDirectory: path.dirname(destinationPath),
                verifyProvenance: verifyGithubReleaseInputProvenance,
                fetchImplementation,
                environment,
            }),
    });
}

if (
    process.argv[1] &&
    import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
    const [pinFile, ...rest] = process.argv.slice(2);
    if (rest.length) {
        console.error("Usage: published-engine.mjs [PIN_FILE]");
        process.exitCode = 1;
    } else
        preparePublishedEngine({ pinFile })
            .then((result) => console.log(JSON.stringify(result, null, 2)))
            .catch((error) => {
                console.error(error.message);
                process.exitCode = 1;
            });
}
