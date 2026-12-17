#!/usr/bin/env node
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectYarnCommand } from "./project-yarn-command.mjs";
import { generateRuntimeContract } from "../security/generate-runtime-contract.mjs";

await generateRuntimeContract({ check: true });

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, "../..");

const rawTarget = process.argv[2]?.trim() || "web";
const target = normalizeTarget(rawTarget);
if (!target) {
    console.error(
        `Unsupported frontend build target "${rawTarget}". Expected one of: web, userland, admin, desktop.`,
    );
    process.exit(1);
}

const env = {
    ...process.env,
    FRONTEND_BUILD_TARGET: target,
    VITE_FRONTEND_BUILD_TARGET: target,
};

const yarn = projectYarnCommand([
    "workspace",
    "@artgod/frontend",
    "run",
    "build",
]);
runCommand(yarn.command, yarn.args, {
    cwd: rootDir,
    env,
})
    .then(() => {
        process.exit(0);
    })
    .catch((error) => {
        console.error(String(error));
        process.exit(1);
    });

function normalizeTarget(rawTarget) {
    if (rawTarget === "desktop") {
        // Legacy alias retained for backward compatibility with existing local scripts.
        return "admin";
    }
    if (
        rawTarget === "web" ||
        rawTarget === "userland" ||
        rawTarget === "admin"
    ) {
        return rawTarget;
    }
    return null;
}

function runCommand(command, args, options) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            stdio: "inherit",
            ...options,
        });
        child.on("error", (error) => {
            reject(
                new Error(
                    `Failed to execute "${command} ${args.join(" ")}": ${String(error)}`,
                ),
            );
        });
        child.on("exit", (code) => {
            if (code === 0) {
                resolve();
                return;
            }
            reject(
                new Error(
                    `Command "${command} ${args.join(" ")}" exited with code ${code ?? "unknown"}`,
                ),
            );
        });
    });
}
