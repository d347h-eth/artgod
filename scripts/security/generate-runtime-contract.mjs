import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
);
const source = path.join(root, "shared/security/runtime-contract.json");
const target = path.join(root, "shared/security/runtime-contract-data.ts");

/** Rust consumes the JSON directly; browser/Node bindings retain literal types without JSON loaders. */
export async function generateRuntimeContract({ check = false } = {}) {
    const contract = JSON.parse(await readFile(source, "utf8"));
    const output =
        "// Generated from runtime-contract.json. Run yarn security:generate; do not edit.\n// prettier-ignore\n" +
        `export const runtimeContract = ${JSON.stringify(contract, null, 4)} as const;\n`;
    if (check) {
        if ((await readFile(target, "utf8").catch(() => "")) !== output) {
            throw new Error(
                "Runtime security bindings are stale. Run yarn security:generate.",
            );
        }
    } else {
        await writeFile(target, output);
    }
}

if (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
    await generateRuntimeContract({ check: process.argv.includes("--check") });
}
