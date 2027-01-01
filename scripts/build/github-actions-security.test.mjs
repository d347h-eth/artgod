import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
    TAURI_LINUX_BUNDLE_BUILD_SCRIPT_NAME,
    TAURI_LINUX_BUNDLER_TARGET,
} from "./prepare-tauri-linux-bundler-tools.mjs";
import { ENV_DESKTOP_RELEASE_NOTES_PATH } from "./desktop-release-notes.mjs";
import { DESKTOP_CARGO_PROJECTS } from "./cargo-projects.mjs";
import { projectYarnCommand } from "./project-yarn-command.mjs";
import {
    LINUX_RELEASE_BUILD_CHECKS,
    LINUX_RELEASE_BUILD_PHASE,
    LINUX_RELEASE_BUILD_SCRIPT_NAME,
} from "./verify-linux-release-build.mjs";
import { NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES } from "./native-runtime-dependencies.mjs";
import { TAURI_BUILD_SCRIPT_NAMES } from "./build-tauri.mjs";
import { MACOS_CODE_SIGNING_MODE } from "./macos-code-signing.mjs";
import { ENV_GITHUB_TOKEN } from "./github-api.mjs";
import {
    DESKTOP_LISTENER_BOUNDARY_TESTS,
    runExactCargoTest,
} from "./test-desktop-listener-boundaries.mjs";
import {
    DESKTOP_NODE_DIST_TARGET,
    DESKTOP_RUST_TARGET,
    MACOS_UNIVERSAL_NATIVE_ARCHITECTURES,
} from "./native-runtime-dependencies.mjs";

const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../..",
);
const packageManifestPath = path.join(rootDir, "package.json");
const workflowsDirectory = path.join(rootDir, ".github", "workflows");
const fullCommitActionReferencePattern = /^[^\s@]+@[a-f0-9]{40}$/;
const webviewShellAclTestCommand =
    "cargo test --manifest-path src-tauri/Cargo.toml --locked --test webview_capability_security";
const linuxRuntimeResourceLayoutTestCommand =
    "cargo test --manifest-path src-tauri/Cargo.toml --locked --test linux_runtime_resource_layout";
const sensitiveProcessTestCommand = "yarn test:desktop:sensitive-process";
const sensitiveProcessBuildStepName = "Test sensitive process hardening";
const sensitiveProcessReleaseStepName =
    "Test release sensitive process hardening";
const sensitiveProcessGateScriptName = "test:desktop:sensitive-process";
const sensitiveProcessGateCommands = [
    "yarn build:desktop-sidecars --profile release",
    "node ./scripts/build/node-sensitive-process.test.mjs",
    "cargo test --manifest-path src-tauri/crates/artgod-sensitive-process/Cargo.toml --locked",
    "cargo test --manifest-path src-tauri/sidecars/artgod-secret-prompt/Cargo.toml --locked",
    "runtime::supervisor::tests::trading_bot_node_args_disable_signal_started_inspection_exactly_once",
    "runtime::supervisor::tests::key_bearing_bot_environment_is_rebuilt_from_frozen_config",
];
const desktopListenerBoundaryTestCommand =
    "yarn test:desktop:listener-boundaries";
const desktopListenerBoundaryStepName = "Test desktop listener boundaries";
const desktopListenerBoundaryGateScriptName =
    "test:desktop:listener-boundaries";
const desktopListenerBoundaryGateCommand =
    "node ./scripts/build/verify-staged-desktop-nats-loopback.test.mjs && node ./scripts/build/test-desktop-listener-boundaries.mjs && yarn tsx ./scripts/build/verify-desktop-backend-loopback.ts";
const desktopBackendListenerBoundaryProbePath = path.join(
    rootDir,
    "scripts",
    "build",
    "verify-desktop-backend-loopback.ts",
);
const stagedNatsListenerBoundaryProbePath = path.join(
    rootDir,
    "scripts",
    "build",
    "verify-staged-desktop-nats-loopback.mjs",
);
const stagedNatsListenerBoundaryTestPath = path.join(
    rootDir,
    "scripts",
    "build",
    "verify-staged-desktop-nats-loopback.test.mjs",
);
const secretPromptParentContainmentTestCommand =
    "yarn test:desktop:secret-prompt-parent-containment";
const secretPromptParentContainmentGateScriptName =
    "test:desktop:secret-prompt-parent-containment";
const secretPromptParentContainmentGateCommands = [
    "cargo test --manifest-path src-tauri/Cargo.toml --locked --offline wallet::infra::prompt::secret_prompt_sidecar::tests --lib",
    "cargo test --manifest-path src-tauri/Cargo.toml --locked --offline wallet::infra::prompt::secret_prompt_sidecar::tests::export_reveal_fixture_never_survives_hard_parent_death --lib -- --ignored --exact",
    "cargo test --manifest-path src-tauri/sidecars/artgod-secret-prompt/Cargo.toml --locked --offline",
];
const desktopParentContainmentTestCommand =
    "yarn test:desktop:parent-containment";
const desktopParentContainmentGateScriptName =
    "test:desktop:parent-containment";
const desktopParentContainmentBuildStepName = "Test desktop parent containment";
const desktopParentContainmentReleaseStepName =
    "Test release desktop parent containment";
const macosPromptContainmentJobName = "macos-prompt-containment-check";
const macosUniversalSqliteBuildStepName =
    "Build universal macOS SQLite dependency";
const macosUniversalSqliteBuildCommand =
    "yarn node ./scripts/build/verify-macos-universal-sqlite-build.mjs";
const yarnArtifactCacheStepName = "Cache Yarn local artifacts";
const macosRuntimeCachePaths = [
    ".yarn/cache",
    ".yarn/unplugged",
    ".cache/desktop-node-runtime",
    ".cache/desktop-nats-runtime",
];
const workspaceInstallStepName = "Install workspace dependencies";
const macosWorkspaceInstallCommand =
    "yarn install --immutable --mode=skip-build";
const macosRootCargoFetchStepName = "Fetch macOS root Cargo dependencies";
const macosRootCargoFetchCommand =
    "cargo fetch --manifest-path src-tauri/Cargo.toml --locked";
const macosUserlandBuildStepName = "Build macOS userland frontend";
const macosUserlandBuildCommand = "yarn build:userland";
const macosDesktopRuntimeBuildStepName = "Build macOS desktop runtime";
const macosDesktopRuntimeBuildCommand = "yarn build:desktop-runtime";
const macosDesktopRuntimeStagingStepName =
    "Stage macOS desktop runtime resources";
const macosDesktopRuntimeStagingCommand =
    "yarn build:desktop-runtime-resources";
const macosPromptSidecarPrepareStepName = "Prepare macOS secret prompt sidecar";
const macosPromptSidecarPrepareCommand =
    "node ./scripts/build/prepare-desktop-sidecars.mjs --profile debug";
const macosPromptContainmentStepName = "Test secret prompt parent containment";
const windowsContainmentTarget = "x86_64-pc-windows-msvc";
const windowsSidecarPrepareCommand =
    "node ./scripts/build/prepare-desktop-sidecars.mjs --profile debug";
const windowsContainmentCheckCommand =
    "cargo check --manifest-path src-tauri/Cargo.toml --locked --lib";
const desktopNoBundleBuildScriptName = TAURI_BUILD_SCRIPT_NAMES.NoBundle;
const desktopNoBundleBuildCommand = "yarn build:desktop:no-bundle --debug";
const tauriNoBundleBuildStepName = "Tauri no-bundle build check";
const stagedRuntimeVerificationStepName =
    "Verify staged desktop runtime resources";
const stagedRuntimeVerificationCommand = "yarn check:desktop-runtime-resources";
const stagedRuntimeVerificationGateCommands = [
    "node ./scripts/build/verify-staged-desktop-runtime-dependencies.mjs",
    "node ./scripts/build/verify-staged-desktop-nats-loopback.mjs",
];
const noBundleRuntimeVerificationStepName =
    "Verify no-bundle desktop runtime output";
const noBundleRuntimeVerificationCommand =
    "yarn check:desktop-no-bundle-runtime";
const linuxBundledRuntimeVerificationStepName =
    "Verify Linux bundled runtime integrity";
const linuxBundledRuntimeVerificationCommand =
    'yarn check:linux-bundled-runtime "src-tauri/target/${{ matrix.target }}/release/bundle"';
const tauriRuntimeOutputReconciliationTestCommand =
    "cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --test tauri_runtime_output_reconciliation";
const tauriRuntimeOutputReconciliationStepName =
    "Test Tauri runtime output reconciliation";
const desktopAdminManifestTestScriptName = "test:desktop:admin-manifest";
const desktopAdminManifestTestCommand =
    "node --test ./scripts/build/frontend-build-metadata.test.mjs && node ./scripts/build/test-desktop-admin-manifest.mjs";
const desktopAdminManifestStepName = "Test desktop Admin manifest";
const desktopAdminManifestWorkflowCommand = "yarn test:desktop:admin-manifest";
const sqliteNativeBuildStepName = "Build trusted native SQLite dependency";
const macosUniversalVerificationJobName = "verify-macos-universal";
const macosRunnerArchitectureStepName = "Verify runner architecture";
const macosFinalArtifactDownloadStepName = "Download finalized macOS artifact";
const macosUniversalVerificationStepName = "Verify universal macOS runtime";
const macosUniversalVerificationCommand =
    'node ./scripts/build/macos-code-signing.mjs verify-dmg "$MACOS_RELEASE_ASSET_DIR"';
const macosPreNotarizationVerificationStepName =
    "Verify macOS signed runtime and build integrity";
const macosPreNotarizationVerificationCommand =
    'node ./scripts/build/macos-code-signing.mjs verify-dmg "src-tauri/target/${{ matrix.target }}/release/bundle/dmg" "src-tauri/target"';

test("pins every external GitHub Action to a full commit SHA", async () => {
    for (const workflow of await readWorkflows()) {
        const actionReferences = [
            ...workflow.source.matchAll(/^\s*uses:\s+([^\s#]+)/gm),
        ].map((match) => match[1]);
        assert.ok(
            actionReferences.length > 0,
            `${workflow.name} has no Action references to validate.`,
        );
        for (const actionReference of actionReferences) {
            if (actionReference.startsWith("./")) {
                continue;
            }
            assert.match(
                actionReference,
                fullCommitActionReferencePattern,
                `${workflow.name} uses mutable Action reference ${actionReference}.`,
            );
        }
    }
});

test("Tauri checks run on every PR and main push with platform selection only on dispatch", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    assert.equal(
        workflow.split("\njobs:\n")[0].trimEnd(),
        `name: Tauri Build Check

on:
    pull_request:
    push:
        branches:
            - main
    workflow_dispatch:
        inputs:
            platform:
                description: Platform to check (Windows runs checks only)
                type: choice
                default: All
                options:
                    - All
                    - macOS
                    - Linux
                    - Windows

permissions:
    contents: read`,
    );
    assert.doesNotMatch(
        workflow,
        /^ +(?:ref|permissions|continue-on-error):|secrets\./m,
    );
});

test("only successful manual builds upload the verified QA packages", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const release = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const uploadAction = extractWorkflowStep(
        release,
        "Upload Linux build artifacts",
    ).match(
        /^ {14}uses: (actions\/upload-artifact@[a-f0-9]{40}(?: # .*)?)$/m,
    )[1];
    const linuxBundle = `src-tauri/target/${TAURI_LINUX_BUNDLER_TARGET}/release/bundle`;
    const macosBundle = `src-tauri/target/${DESKTOP_RUST_TARGET.DarwinUniversal}/release/bundle`;
    const linux = extractWorkflowJob(workflow, "tauri-check");
    const macos = extractWorkflowJob(workflow, macosPromptContainmentJobName);
    assert.equal(countOccurrences(workflow, "actions/upload-artifact@"), 3);
    assertUpload(
        linux,
        "Build and verify Linux bundles",
        "Linux",
        "AppImage",
        `${linuxBundle}/appimage/*.AppImage`,
    );
    assertUpload(
        linux,
        "Build and verify Linux bundles",
        "Linux",
        "deb",
        `${linuxBundle}/deb/*.deb`,
    );
    assertUpload(
        macos,
        "Verify unsigned universal macOS DMG contents",
        "macOS",
        "DMG",
        `${macosBundle}/dmg/*.dmg`,
    );

    function assertUpload(job, verification, platform, format, packagePath) {
        const stepName = `Upload unsigned ${platform} ${format} for QA`;
        assertStepPrecedes(job, verification, stepName);
        assert.equal(
            extractWorkflowStep(job, stepName).trimEnd(),
            `            - name: ${stepName}
              if: success() && github.event_name == 'workflow_dispatch'
              uses: ${uploadAction}
              with:
                  name: ArtGod-QA-${platform}-${format}-\${{ github.sha }}-attempt-\${{ github.run_attempt }}
                  path: ${packagePath}
                  retention-days: 7
                  if-no-files-found: error`,
        );
    }
});

test("CI consumes the ordered Linux verification owner", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const job = extractWorkflowJob(workflow, "tauri-check");
    assertBuildCheckCondition(job, "Linux");
    assert.match(job, /runs-on: ubuntu-22\.04/);
    let previous = "Install workspace dependencies";
    for (const [stepName, phase] of [
        [
            "Test Linux desktop build prerequisites",
            LINUX_RELEASE_BUILD_PHASE.Prerequisites,
        ],
        ["Verify Linux no-bundle build", LINUX_RELEASE_BUILD_PHASE.NoBundle],
        ["Build and verify Linux bundles", LINUX_RELEASE_BUILD_PHASE.Bundle],
    ]) {
        assertRequiredCommandStepExactlyOnce(
            job,
            stepName,
            `yarn ${LINUX_RELEASE_BUILD_SCRIPT_NAME} --phase ${phase}`,
        );
        assertStepPrecedes(job, previous, stepName);
        previous = stepName;
    }
    const release = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    assert.ok(
        extractWorkflowStep(
            extractWorkflowJob(release, "build"),
            "Build Linux Tauri bundle",
        ).includes(`yarn ${TAURI_LINUX_BUNDLE_BUILD_SCRIPT_NAME}`),
    );
    const manifest = JSON.parse(await readFile(packageManifestPath, "utf8"));
    assert.equal(
        manifest.scripts[LINUX_RELEASE_BUILD_SCRIPT_NAME],
        "node ./scripts/build/verify-linux-release-build.mjs",
    );
    assert.equal(
        manifest.scripts[TAURI_LINUX_BUNDLE_BUILD_SCRIPT_NAME],
        "node ./scripts/build/prepare-tauri-linux-bundler-tools.mjs --build",
    );
    const bundle = LINUX_RELEASE_BUILD_CHECKS[LINUX_RELEASE_BUILD_PHASE.Bundle];
    assert.deepEqual(
        bundle.map((check) => check.args[0]),
        [
            TAURI_LINUX_BUNDLE_BUILD_SCRIPT_NAME,
            "check:desktop-runtime-resources",
            "check:linux-bundled-runtime",
        ],
    );
});

test("CI build steps authenticate pinned GitHub input requests", async () => {
    const stepsByWorkflow = {
        "tauri-build-check.yml": [
            "Verify Linux no-bundle build",
            "Build and verify Linux bundles",
            "Stage macOS desktop runtime resources",
            "Build unsigned universal macOS DMG",
        ],
        "tauri-release.yml": [
            "Build Linux Tauri bundle",
            "Build macOS Tauri bundle",
        ],
        "tauri-repro-check.yml": [
            "Build unsigned binary (pass A)",
            "Build unsigned binary (pass B)",
        ],
    };
    for (const [workflow, steps] of Object.entries(stepsByWorkflow)) {
        const source = await readFile(
            path.join(workflowsDirectory, workflow),
            "utf8",
        );
        for (const name of steps) {
            assert.match(
                extractWorkflowStep(source, name),
                new RegExp(
                    `${ENV_GITHUB_TOKEN}:\\s*${escapeRegExp("${{ github.token }}")}`,
                ),
            );
        }
    }
});

test("keeps checkout credentials out of subsequent workflow steps", async () => {
    for (const workflow of await readWorkflows()) {
        const stepPattern =
            /^\s{12}- name: .+(?:\n(?!\s{12}- name: )[\s\S])*?(?=^\s{12}- name: |\s*$)/gm;
        const checkoutSteps = [...workflow.source.matchAll(stepPattern)]
            .map((match) => match[0])
            .filter((step) => step.includes("uses: actions/checkout@"));

        for (const checkoutStep of checkoutSteps) {
            assert.match(
                checkoutStep,
                /persist-credentials:\s*false/,
                `${workflow.name} persists checkout credentials.`,
            );
        }
    }
});

test("separates signing, attestation, and publication trust boundaries", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );

    assert.match(releaseWorkflow, /^permissions:\n\s{4}contents: read$/m);
    assert.match(releaseWorkflow, /^\s{4}assemble-release:$/m);
    assert.match(releaseWorkflow, /^\s{4}publish-release:$/m);
    assert.match(
        releaseWorkflow,
        /^\s{12}attestations: write\n\s{12}contents: write\n\s{12}id-token: write$/m,
    );

    const cleanupIndex = releaseWorkflow.indexOf(
        "Remove temporary macOS signing credentials",
    );
    const firstArtifactActionIndex = releaseWorkflow.indexOf(
        "Preserve macOS notarization input",
    );
    const attestationIndex = releaseWorkflow.indexOf(
        "Attest release artifacts",
    );
    const releaseKeyIndex = releaseWorkflow.indexOf(
        "Include release verification key",
    );
    const checksumIndex = releaseWorkflow.indexOf("Generate checksums");
    const releaseStagingIndex = releaseWorkflow.indexOf(
        "Stage GitHub release assets",
    );
    const publicationIndex = releaseWorkflow.indexOf(
        "Publish staged GitHub release",
    );
    assert.ok(cleanupIndex >= 0 && cleanupIndex < firstArtifactActionIndex);
    assert.ok(releaseKeyIndex >= 0 && releaseKeyIndex < checksumIndex);
    assert.ok(
        attestationIndex >= 0 &&
            attestationIndex < releaseStagingIndex &&
            releaseStagingIndex < publicationIndex,
    );
    const publishJob = extractWorkflowJob(releaseWorkflow, "publish-release");
    const releaseActionReferences = publishJob.match(
        /uses: softprops\/action-gh-release@/g,
    );
    assert.equal(releaseActionReferences?.length, 1);
    assert.match(
        publishJob,
        /Stage GitHub release assets\n\s+id: staged-release[\s\S]*draft:\s*true/,
    );
    assert.match(
        publishJob,
        /Publish staged GitHub release\n\s+run: node \.\/scripts\/build\/github-release-publication\.mjs publish/,
    );
    assert.match(
        publishJob,
        /STAGED_GITHUB_RELEASE_ID:\s*\$\{\{ steps\.staged-release\.outputs\.id \}\}/,
    );
    assert.match(publishJob, /GITHUB_TOKEN:\s*\$\{\{ github\.token \}\}/);
    assert.match(
        releaseWorkflow,
        /DESKTOP_RELEASE_PUBLIC_KEY_FILE_NAME:\s*artgod-release-public\.asc/,
    );
    assert.doesNotMatch(releaseWorkflow, /APPLE_API_KEY_PATH=/);
    assert.doesNotMatch(releaseWorkflow, /MACOS_NOTARIZATION_KEY_FILE_NAME/);
});

test("admits signed mainline tags before initial or resumed release work", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const admissionCommand =
        "node ./scripts/build/desktop-release-admission.mjs validate";

    for (const jobName of [
        "dependency-security",
        "resume-macos-notarization",
    ]) {
        const job = extractWorkflowJob(releaseWorkflow, jobName);
        assert.match(job, /fetch-depth:\s*0/);
        assert.match(job, new RegExp(admissionCommand.replaceAll(".", "\\.")));
        assert.match(job, /GITHUB_TOKEN:\s*\$\{\{ github\.token \}\}/);
    }

    const assembleJob = extractWorkflowJob(releaseWorkflow, "assemble-release");
    assert.match(assembleJob, /desktop-release-admission\.mjs metadata/);
    assert.doesNotMatch(releaseWorkflow, /contains\(github\.ref_name/);
    assert.doesNotMatch(
        releaseWorkflow,
        /macos-notarization\.mjs validate-ref/,
    );
});

test("suppresses keychain attributes while retaining setup errors and failure status", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const setup = extractWorkflowStep(
        extractWorkflowJob(workflow, "build"),
        "Prepare macOS signing keychain",
    );
    const partitionCommands = [
        ...setup.matchAll(/^\s*security set-key-partition-list[^\n]*$/gm),
    ];
    assert.equal(partitionCommands.length, 1);
    // Execute the workflow's actual redirection with a shell fixture. Never
    // invoke the host security tool or operate on an actual signing keychain.
    const script = [
        "set -euo pipefail",
        "security() {",
        "  printf '%s\\n' 'keychain attribute fixture'",
        "  printf '%s\\n' 'keychain diagnostic fixture' >&2",
        '  return "$SECURITY_STATUS_FIXTURE"',
        "}",
        partitionCommands[0][0].trim(),
        "printf '%s\\n' 'setup continued'",
    ].join("\n");

    for (const status of [0, 23]) {
        const result = spawnSync(
            "bash",
            ["--noprofile", "--norc", "-c", script],
            {
                env: {
                    SECURITY_STATUS_FIXTURE: String(status),
                    KEYCHAIN_PASSWORD: "keychain-password-fixture",
                    KEYCHAIN_PATH: "/fixture/keychain",
                },
                encoding: "utf8",
                timeout: 5000,
            },
        );
        assert.equal(result.error, undefined);
        assert.equal(result.status, status);
        assert.equal(result.stdout, status === 0 ? "setup continued\n" : "");
        assert.equal(result.stderr, "keychain diagnostic fixture\n");
    }
});

test("publishes only after successful release assembly", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const assembleJob = extractWorkflowJob(releaseWorkflow, "assemble-release");
    const publishJob = extractWorkflowJob(releaseWorkflow, "publish-release");

    assert.match(assembleJob, /!cancelled\(\)/);
    assert.doesNotMatch(assembleJob, /always\(\)/);
    assert.match(
        assembleJob,
        /needs\['verify-macos-universal'\]\.result == 'success'/,
    );
    assert.match(publishJob, /!cancelled\(\)/);
    assert.match(publishJob, /needs\.assemble-release\.result == 'success'/);
});

test("carries generated summaries through assembly to draft staging on both release paths", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const notesPathReference = `\${{ env.${ENV_DESKTOP_RELEASE_NOTES_PATH} }}`;
    assert.match(
        releaseWorkflow,
        new RegExp(`^ {4}${ENV_DESKTOP_RELEASE_NOTES_PATH}: tmp/\\S+$`, "m"),
    );
    const assembleJob = extractWorkflowJob(releaseWorkflow, "assemble-release");
    const metadataStep = extractWorkflowStep(
        assembleJob,
        "Prepare release metadata",
    );
    assertStepRunsCommand(
        metadataStep,
        "node ./scripts/build/desktop-release-admission.mjs metadata",
    );
    assertStepIsRequired(metadataStep);
    const preserveStep = extractWorkflowStep(
        assembleJob,
        "Preserve release-ready artifacts",
    );
    assert.ok(preserveStep.includes(notesPathReference));
    assertStepIsRequired(preserveStep);
    assertStepPrecedes(
        assembleJob,
        "Prepare release metadata",
        "Preserve release-ready artifacts",
    );

    const publishJob = extractWorkflowJob(releaseWorkflow, "publish-release");
    const stageStep = extractWorkflowStep(
        publishJob,
        "Stage GitHub release assets",
    );
    assert.ok(stageStep.includes(`body_path: ${notesPathReference}`));
    assert.match(stageStep, /append_body:\s*false/);
    assert.match(stageStep, /generate_release_notes:\s*false/);
    assertStepIsRequired(stageStep);
    assertStepPrecedes(
        publishJob,
        "Download release-ready artifacts",
        "Stage GitHub release assets",
    );
    const manifest = JSON.parse(await readFile(packageManifestPath, "utf8"));
    assert.ok(
        manifest.scripts["test:desktop:release-inputs"].includes(
            "desktop-release-notes.test.mjs",
        ),
    );
});

test("executes the finalized macOS runtime on Apple Silicon and Intel", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const verificationJob = extractWorkflowJob(
        releaseWorkflow,
        macosUniversalVerificationJobName,
    );
    const verificationStep = extractWorkflowStep(
        verificationJob,
        macosUniversalVerificationStepName,
    );
    const runnerArchitectureStep = extractWorkflowStep(
        verificationJob,
        macosRunnerArchitectureStepName,
    );
    const artifactDownloadStep = extractWorkflowStep(
        verificationJob,
        macosFinalArtifactDownloadStepName,
    );

    assert.match(verificationJob, /^ {20}- os: macos-15$/m);
    assert.match(verificationJob, /^ {22}architecture: arm64$/m);
    assert.match(verificationJob, /^ {20}- os: macos-15-intel$/m);
    assert.match(verificationJob, /^ {22}architecture: x64$/m);
    assert.match(verificationJob, /needs\.build\.result == 'success'/);
    assert.match(
        verificationJob,
        /needs\['resume-macos-notarization'\]\.result == 'success'/,
    );
    assert.doesNotMatch(verificationJob, /^ {8}continue-on-error:/m);
    assert.match(runnerArchitectureStep, /process\.arch/);
    assert.match(runnerArchitectureStep, /\$\{\{ matrix\.architecture \}\}/);
    assert.match(
        artifactDownloadStep,
        /uses: actions\/download-artifact@[a-f0-9]{40}/,
    );
    assert.match(
        artifactDownloadStep,
        /name: \$\{\{ env\.DESKTOP_MACOS_ARTIFACT_NAME \}\}/,
    );
    assert.match(
        artifactDownloadStep,
        /path: \$\{\{ env\.MACOS_RELEASE_ASSET_DIR \}\}/,
    );
    assert.ok(
        verificationJob.indexOf(macosFinalArtifactDownloadStepName) <
            verificationJob.indexOf(macosUniversalVerificationStepName),
    );
    assertStepRunsCommand(verificationStep, macosUniversalVerificationCommand);
    assertStepIsRequired(verificationStep);
});

test("builds native SQLite for the selected release target", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const buildJob = extractWorkflowJob(releaseWorkflow, "build");
    const sqliteBuildStep = extractWorkflowStep(
        buildJob,
        sqliteNativeBuildStepName,
    );

    assert.match(
        sqliteBuildStep,
        /DESKTOP_NODE_DIST_TARGET: \$\{\{ matrix\.node_dist_target \}\}/,
    );
    assertStepRunsCommand(sqliteBuildStep, "yarn build:sqlite-native");
    assertStepIsRequired(sqliteBuildStep);
});

test("cross-builds the universal SQLite binding before release tags", async () => {
    const buildCheckWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const macosJob = extractWorkflowJob(
        buildCheckWorkflow,
        macosPromptContainmentJobName,
    );
    const sqliteBuildStep = extractWorkflowStep(
        macosJob,
        macosUniversalSqliteBuildStepName,
    );

    assert.match(macosJob, /^ {8}runs-on: macos-latest$/m);
    assertStepRunsCommand(sqliteBuildStep, macosUniversalSqliteBuildCommand);
    assertStepIsRequired(sqliteBuildStep);
});

test("the macOS workflow launcher loads the real locked SQLite installation", async () => {
    const source = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const step = extractWorkflowStep(
        extractWorkflowJob(source, macosPromptContainmentJobName),
        macosUniversalSqliteBuildStepName,
    );
    const tokens = step
        .match(/^ {14}run: (.+)$/m)[1]
        .trim()
        .split(/\s+/);
    tokens.pop(); // Substitute a read-only probe for native macOS compilation.
    const probe = "./scripts/build/fixtures/resolve-installed-sqlite.mjs";
    const launch =
        tokens[0] === "yarn"
            ? projectYarnCommand([...tokens.slice(1), probe])
            : { command: process.execPath, args: [...tokens.slice(1), probe] };
    const environment = {
        ...process.env,
        YARN_ENABLE_NETWORK: "0",
        COREPACK_ENABLE_NETWORK: "0",
    };
    // The child must obtain its loader from the workflow invocation itself.
    delete environment.NODE_OPTIONS;
    delete environment.NODE_PATH;
    const result = spawnSync(launch.command, launch.args, {
        cwd: rootDir,
        env: environment,
        encoding: "utf8",
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr);
    const resolved = JSON.parse(result.stdout.trim());
    const manifest = JSON.parse(await readFile(packageManifestPath, "utf8"));
    const packageName = NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3;
    assert.equal(resolved.name, packageName);
    assert.equal(resolved.version, manifest.dependencies[packageName]);
    assert.equal(resolved.pnp, true);

    const withoutLoader = spawnSync(process.execPath, [probe], {
        cwd: rootDir,
        env: environment,
        encoding: "utf8",
    });
    assert.notEqual(withoutLoader.status, 0);
    assert.match(withoutLoader.stderr, /requires the locked Yarn PnP install/);
});

test("builds and verifies a secret-free universal DMG after macOS containment", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const macosJob = extractWorkflowJob(
        workflow,
        macosPromptContainmentJobName,
    );
    const buildStepName = "Build unsigned universal macOS DMG";
    const verificationStepName = "Verify unsigned universal macOS DMG contents";
    const buildStep = extractWorkflowStep(macosJob, buildStepName);
    const verificationStep = extractWorkflowStep(
        macosJob,
        verificationStepName,
    );
    const rustStep = extractWorkflowStep(macosJob, "Setup Rust");
    for (const { rustTarget } of MACOS_UNIVERSAL_NATIVE_ARCHITECTURES) {
        assert.ok(rustStep.includes(rustTarget));
    }
    assertStepRunsCommand(
        buildStep,
        `yarn node ./scripts/build/build-tauri.mjs --ci --target ${DESKTOP_RUST_TARGET.DarwinUniversal} --bundles dmg --no-sign`,
    );
    assert.ok(
        buildStep.includes(
            `DESKTOP_NODE_DIST_TARGET: ${DESKTOP_NODE_DIST_TARGET.DarwinUniversal}`,
        ),
    );
    assert.ok(
        buildStep.includes(
            `DESKTOP_NATS_DIST_TARGET: ${DESKTOP_NODE_DIST_TARGET.DarwinUniversal}`,
        ),
    );
    assertStepRunsCommand(
        verificationStep,
        `node ./scripts/build/macos-code-signing.mjs ${MACOS_CODE_SIGNING_MODE.VerifyUnsignedDmg} "src-tauri/target/${DESKTOP_RUST_TARGET.DarwinUniversal}/release/bundle/dmg" "src-tauri/target"`,
    );
    assertStepIsRequired(buildStep);
    assertStepIsRequired(verificationStep);
    assertStepPrecedes(macosJob, macosPromptContainmentStepName, buildStepName);
    assertStepPrecedes(macosJob, buildStepName, verificationStepName);
    assert.doesNotMatch(
        macosJob,
        /secrets\.|environment: desktop-release-signing/,
    );
});

test("binds and starts the final macOS runtime before notarization", async () => {
    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const buildJob = extractWorkflowJob(releaseWorkflow, "build");
    const verificationStep = extractWorkflowStep(
        buildJob,
        macosPreNotarizationVerificationStepName,
    );
    const runtimeVerificationIndex = buildJob.indexOf(
        macosPreNotarizationVerificationStepName,
    );
    const notarizationInputIndex = buildJob.indexOf(
        "Prepare macOS notarization input",
    );

    assert.ok(runtimeVerificationIndex >= 0);
    assert.ok(runtimeVerificationIndex < notarizationInputIndex);
    assertStepRunsCommand(
        verificationStep,
        macosPreNotarizationVerificationCommand,
    );
    assert.match(verificationStep, /if: runner\.os == 'macOS'/);
    assert.doesNotMatch(verificationStep, /continue-on-error:/);
});

test("checks synchronized project versions on ordinary desktop builds", async () => {
    const buildCheckWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    assert.match(
        buildCheckWorkflow,
        /run:\s*node \.\/scripts\/build\/sync-version\.mjs --check/,
    );
    assert.doesNotMatch(buildCheckWorkflow, /run:\s*yarn check:version/);
});

test("tests reconciliation and final output around one no-bundle build", async () => {
    const manifest = JSON.parse(await readFile(packageManifestPath, "utf8"));
    assert.equal(
        manifest.scripts[desktopNoBundleBuildScriptName],
        "node ./scripts/build/build-tauri.mjs --no-bundle --ci",
    );
    const checks =
        LINUX_RELEASE_BUILD_CHECKS[LINUX_RELEASE_BUILD_PHASE.NoBundle];
    assert.equal(
        checks.filter(
            (check) => check.args[0] === desktopNoBundleBuildScriptName,
        ).length,
        1,
    );
    assert.equal(
        checks[0].args.join(" "),
        tauriRuntimeOutputReconciliationTestCommand.slice("cargo ".length),
    );
    assert.deepEqual(
        checks.slice(1).map((check) => check.args[0]),
        [
            desktopNoBundleBuildScriptName,
            "check:desktop-runtime-resources",
            "test:desktop:runtime-environment",
            "check:desktop-no-bundle-runtime",
        ],
    );
});

test("gates desktop Admin observability removal in Tauri jobs", async () => {
    const packageManifest = JSON.parse(
        await readFile(packageManifestPath, "utf8"),
    );
    assert.equal(
        packageManifest.scripts?.[desktopAdminManifestTestScriptName],
        desktopAdminManifestTestCommand,
    );
    assert.doesNotMatch(
        packageManifest.scripts?.["test:desktop:release-inputs"] ?? "",
        new RegExp(
            `(?:^|&& )yarn ${desktopAdminManifestTestScriptName}(?: |&&|$)`,
        ),
    );

    assertLinuxPrerequisiteCommand(desktopAdminManifestWorkflowCommand);
    assertLinuxPrerequisitePrecedes(
        desktopAdminManifestStepName,
        sensitiveProcessBuildStepName,
    );

    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const releaseBuildJob = extractWorkflowJob(releaseWorkflow, "build");
    const releaseBuildStep = extractWorkflowStep(
        releaseBuildJob,
        desktopAdminManifestStepName,
    );
    assertStepRunsCommand(
        releaseBuildStep,
        desktopAdminManifestWorkflowCommand,
    );
    assert.match(releaseBuildStep, /^ {14}if: runner\.os == 'Linux'$/m);
    assert.doesNotMatch(releaseBuildStep, /^ {14}continue-on-error:/m);
    assertStepPrecedes(
        releaseBuildJob,
        desktopAdminManifestStepName,
        sensitiveProcessReleaseStepName,
    );
});

test("verifies staged and final runtime bytes after release packaging", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const buildJob = extractWorkflowJob(workflow, "build");
    const stagedVerificationStep = extractWorkflowStep(
        buildJob,
        stagedRuntimeVerificationStepName,
    );
    const linuxBundleVerificationStep = extractWorkflowStep(
        buildJob,
        linuxBundledRuntimeVerificationStepName,
    );

    assertStepRunsCommand(
        stagedVerificationStep,
        stagedRuntimeVerificationCommand,
    );
    assertStepIsRequired(stagedVerificationStep);
    assertStepRunsCommand(
        linuxBundleVerificationStep,
        linuxBundledRuntimeVerificationCommand,
    );
    assert.match(
        linuxBundleVerificationStep,
        /^ {14}if: runner\.os == 'Linux'$/m,
    );
    assert.doesNotMatch(
        linuxBundleVerificationStep,
        /^ {14}continue-on-error:/m,
    );

    for (const buildStepName of [
        "Build Linux Tauri bundle",
        "Build macOS Tauri bundle",
    ]) {
        assertStepPrecedes(
            buildJob,
            buildStepName,
            stagedRuntimeVerificationStepName,
        );
    }
    assertStepPrecedes(
        buildJob,
        stagedRuntimeVerificationStepName,
        linuxBundledRuntimeVerificationStepName,
    );
    assertStepPrecedes(
        buildJob,
        linuxBundledRuntimeVerificationStepName,
        "Collect release artifacts",
    );
});

test("runs the resolved WebView shell ACL test in build and release lanes", async () => {
    assertLinuxPrerequisiteCommand(webviewShellAclTestCommand);
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    assert.ok(workflow.includes(webviewShellAclTestCommand));
});

test("build and release require the browser identity tests on macOS", async () => {
    for (const [file, job] of [
        ["tauri-build-check.yml", macosPromptContainmentJobName],
        ["tauri-release.yml", "build"],
    ]) {
        const workflow = await readFile(
            path.join(workflowsDirectory, file),
            "utf8",
        );
        assertRequiredCommandStepExactlyOnce(
            extractWorkflowJob(workflow, job),
            "Test browser trust and identity",
            `cargo test --manifest-path ${DESKTOP_CARGO_PROJECTS.RuntimeIdentity.manifestPath} --locked`,
        );
    }
});

test("Linux build, reproduction and release check the browser trust dependency", async () => {
    const command =
        "cargo test --manifest-path " +
        DESKTOP_CARGO_PROJECTS.RuntimeIdentity.manifestPath +
        " --locked";
    assertLinuxPrerequisiteCommand(command);
    for (const file of ["tauri-build-check.yml", "tauri-release.yml"]) {
        const workflow = await readFile(
            path.join(workflowsDirectory, file),
            "utf8",
        );
        assert.ok(workflow.includes("libnss3-tools"));
        if (file === "tauri-release.yml") assert.ok(workflow.includes(command));
    }
    const recipe = await readFile(
        new URL("./linux-release-reproduction/Dockerfile", import.meta.url),
        "utf8",
    );
    assert.ok(recipe.includes("libnss3-tools"));
});

test("tests the Linux runtime resource layout in build and release lanes", async () => {
    assertLinuxPrerequisiteCommand(linuxRuntimeResourceLayoutTestCommand);
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    assert.ok(workflow.includes(linuxRuntimeResourceLayoutTestCommand));
});

test("runs desktop parent containment in the ordinary Linux Tauri build job", () => {
    assertLinuxPrerequisiteCommand(desktopParentContainmentTestCommand);
    assert.equal(
        LINUX_RELEASE_BUILD_CHECKS[LINUX_RELEASE_BUILD_PHASE.Prerequisites].at(
            -1,
        ).label,
        desktopParentContainmentBuildStepName,
    );
});

test("runs sensitive-process hardening before the ordinary Tauri build", () => {
    assertLinuxPrerequisiteCommand(sensitiveProcessTestCommand);
    assertLinuxPrerequisitePrecedes(
        sensitiveProcessBuildStepName,
        desktopParentContainmentBuildStepName,
    );
});

test("requires the requested exact native listener test to execute and pass", async () => {
    const selector = DESKTOP_LISTENER_BOUNDARY_TESTS[0];
    const calls = [];
    const output = {
        stdout: `running 1 test\ntest ${selector} ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 157 filtered out; finished in 0.00s\n`,
    };
    const result = await runExactCargoTest(selector, {
        runCommand: async (...args) => {
            calls.push(args);
            return output;
        },
    });
    assert.equal(result, output);
    assert.equal(calls.length, 1);
    const [command, args, options] = calls[0];
    assert.equal(command, "cargo");
    assert.ok(args.includes(selector));
    assert.ok(args.includes("--locked"));
    assert.ok(args.includes("--exact"));
    assert.equal(options.stream, true);
});

test("rejects successful Cargo exit when an exact listener selector matched nothing", async () => {
    const misspelled = `${DESKTOP_LISTENER_BOUNDARY_TESTS[0]}_missing`;
    await assert.rejects(
        runExactCargoTest(misspelled, {
            runCommand: async () => ({
                stdout: "running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 158 filtered out; finished in 0.00s\n",
            }),
        }),
        /did not execute and pass exactly once/,
    );
});

test("rejects ignored, different, incomplete and nonexact native listener results", async () => {
    const selector = DESKTOP_LISTENER_BOUNDARY_TESTS[0];
    for (const stdout of [
        `test ${selector} ... ignored\ntest result: ok. 0 passed; 0 failed; 1 ignored; 0 measured; 157 filtered out; finished in 0.00s\n`,
        `test ${selector}_other ... ok\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 157 filtered out; finished in 0.00s\n`,
        `test ${selector} ... ok\n`,
        `test ${selector} ... ok\ntest result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 156 filtered out; finished in 0.00s\n`,
    ]) {
        await assert.rejects(
            runExactCargoTest(selector, {
                runCommand: async () => ({ stdout }),
            }),
            /did not execute and pass exactly once/,
        );
    }
});

test("keeps desktop listener proofs in build, release, and reproducibility lanes", async () => {
    const packageManifest = JSON.parse(
        await readFile(packageManifestPath, "utf8"),
    );
    assert.equal(
        packageManifest.scripts?.[desktopListenerBoundaryGateScriptName],
        desktopListenerBoundaryGateCommand,
    );

    const listenerBoundarySource = await readFile(
        path.join(
            rootDir,
            "scripts",
            "build",
            "test-desktop-listener-boundaries.mjs",
        ),
        "utf8",
    );
    for (const selector of DESKTOP_LISTENER_BOUNDARY_TESTS) {
        assert.ok(
            listenerBoundarySource.includes(selector),
            `${desktopListenerBoundaryGateScriptName} omits ${selector}.`,
        );
    }
    assert.match(listenerBoundarySource, /"--exact"/);
    assert.match(listenerBoundarySource, /TAURI_CONFIG: testTauriConfig/);
    const backendListenerBoundarySource = await readFile(
        desktopBackendListenerBoundaryProbePath,
        "utf8",
    );
    assert.match(backendListenerBoundarySource, /startBackendServer\(config\)/);
    assert.match(backendListenerBoundarySource, /address\.address/);
    assert.match(backendListenerBoundarySource, /address\.family/);
    const stagedNatsListenerBoundarySource = await readFile(
        stagedNatsListenerBoundaryProbePath,
        "utf8",
    );
    assert.match(
        stagedNatsListenerBoundarySource,
        /const listener = await readNatsClientListener\(portsFilePath\)/,
    );
    assert.match(
        stagedNatsListenerBoundarySource,
        /await readAndValidateNatsInitialInfo\(\{/,
    );
    const stagedNatsListenerBoundaryTestSource = await readFile(
        stagedNatsListenerBoundaryTestPath,
        "utf8",
    );
    assert.match(
        stagedNatsListenerBoundaryTestSource,
        /parseAndValidateNatsInitialInfoLine\(/,
    );
    assert.match(
        stagedNatsListenerBoundaryTestSource,
        /readAndValidateNatsInitialInfo\(/,
    );

    const stagedRuntimeGate =
        packageManifest.scripts?.["check:desktop-runtime-resources"];
    assert.equal(typeof stagedRuntimeGate, "string");
    let previousCommandIndex = -1;
    for (const command of stagedRuntimeVerificationGateCommands) {
        const commandIndex = stagedRuntimeGate.indexOf(command);
        assert.ok(
            commandIndex >= 0,
            `check:desktop-runtime-resources omits ${command}.`,
        );
        assert.ok(
            commandIndex > previousCommandIndex,
            `check:desktop-runtime-resources runs ${command} out of order.`,
        );
        previousCommandIndex = commandIndex;
    }

    assertLinuxPrerequisiteCommand(desktopListenerBoundaryTestCommand);
    assertLinuxPrerequisitePrecedes(
        desktopListenerBoundaryStepName,
        sensitiveProcessBuildStepName,
    );

    const releaseWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const releaseBuildJob = extractWorkflowJob(releaseWorkflow, "build");
    const releaseStep = extractWorkflowStep(
        releaseBuildJob,
        desktopListenerBoundaryStepName,
    );
    assertStepRunsCommand(releaseStep, desktopListenerBoundaryTestCommand);
    assertStepIsRequired(releaseStep);
    for (const buildStepName of [
        "Build Linux Tauri bundle",
        "Build macOS Tauri bundle",
    ]) {
        assertStepPrecedes(
            releaseBuildJob,
            desktopListenerBoundaryStepName,
            buildStepName,
        );
    }

    const reproducibilityWorkflow = await readFile(
        path.join(workflowsDirectory, "tauri-repro-check.yml"),
        "utf8",
    );
    const reproducibilityJob = extractWorkflowJob(
        reproducibilityWorkflow,
        "linux-unsigned-parity",
    );
    const reproducibilityStep = extractWorkflowStep(
        reproducibilityJob,
        desktopListenerBoundaryStepName,
    );
    const reproducibilityStagedRuntimeStep = extractWorkflowStep(
        reproducibilityJob,
        stagedRuntimeVerificationStepName,
    );
    assertStepRunsCommand(
        reproducibilityStep,
        desktopListenerBoundaryTestCommand,
    );
    assertStepIsRequired(reproducibilityStep);
    assertStepPrecedes(
        reproducibilityJob,
        desktopListenerBoundaryStepName,
        "Build unsigned binary (pass A)",
    );
    assertStepRunsCommand(
        reproducibilityStagedRuntimeStep,
        stagedRuntimeVerificationCommand,
    );
    assertStepIsRequired(reproducibilityStagedRuntimeStep);
    assertStepPrecedes(
        reproducibilityJob,
        "Build unsigned binary (pass B)",
        stagedRuntimeVerificationStepName,
    );
    assertStepPrecedes(
        reproducibilityJob,
        stagedRuntimeVerificationStepName,
        "Compare unsigned build manifests",
    );
});

test("keeps every sensitive-process proof in the release gate alias", async () => {
    const packageManifest = JSON.parse(
        await readFile(packageManifestPath, "utf8"),
    );
    const gateScript =
        packageManifest.scripts?.[sensitiveProcessGateScriptName];
    assert.equal(typeof gateScript, "string");

    let previousCommandIndex = -1;
    for (const command of sensitiveProcessGateCommands) {
        const commandIndex = gateScript.indexOf(command);
        assert.ok(
            commandIndex >= 0,
            `${sensitiveProcessGateScriptName} omits ${command}.`,
        );
        assert.ok(
            commandIndex > previousCommandIndex,
            `${sensitiveProcessGateScriptName} runs ${command} out of order.`,
        );
        previousCommandIndex = commandIndex;
    }
});

test("keeps prompt lifecycle proofs in the combined parent-containment gate", async () => {
    const packageManifest = JSON.parse(
        await readFile(packageManifestPath, "utf8"),
    );
    const promptGateScript =
        packageManifest.scripts?.[secretPromptParentContainmentGateScriptName];
    assert.equal(typeof promptGateScript, "string");

    let previousCommandIndex = -1;
    for (const command of secretPromptParentContainmentGateCommands) {
        const commandIndex = promptGateScript.indexOf(command);
        assert.ok(
            commandIndex >= 0,
            `${secretPromptParentContainmentGateScriptName} omits ${command}.`,
        );
        assert.ok(
            commandIndex > previousCommandIndex,
            `${secretPromptParentContainmentGateScriptName} runs ${command} out of order.`,
        );
        previousCommandIndex = commandIndex;
    }

    const combinedGateScript =
        packageManifest.scripts?.[desktopParentContainmentGateScriptName];
    assert.equal(typeof combinedGateScript, "string");
    assert.ok(
        combinedGateScript.includes(secretPromptParentContainmentTestCommand),
        `${desktopParentContainmentGateScriptName} omits ${secretPromptParentContainmentTestCommand}.`,
    );
});

test("runs listener, runtime, and prompt proofs in an ordinary required macOS job", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const macosJob = extractWorkflowJob(
        workflow,
        macosPromptContainmentJobName,
    );
    const cacheStep = extractWorkflowStep(macosJob, yarnArtifactCacheStepName);

    assert.match(macosJob, /^ {8}runs-on: macos-latest$/m);
    assertBuildCheckCondition(macosJob, "macOS");
    assert.doesNotMatch(macosJob, /^ {8}continue-on-error:/m);
    assert.equal(
        countOccurrences(
            macosJob,
            `            - name: ${yarnArtifactCacheStepName}\n`,
        ),
        1,
    );
    assertStepIsRequired(cacheStep);
    for (const cachePath of macosRuntimeCachePaths) {
        assert.equal(countOccurrences(cacheStep, cachePath), 1);
    }

    const requiredCommandSteps = [
        [workspaceInstallStepName, macosWorkspaceInstallCommand],
        [macosUniversalSqliteBuildStepName, macosUniversalSqliteBuildCommand],
        [macosRootCargoFetchStepName, macosRootCargoFetchCommand],
        [desktopListenerBoundaryStepName, desktopListenerBoundaryTestCommand],
        [macosUserlandBuildStepName, macosUserlandBuildCommand],
        [macosDesktopRuntimeBuildStepName, macosDesktopRuntimeBuildCommand],
        [macosDesktopRuntimeStagingStepName, macosDesktopRuntimeStagingCommand],
        [stagedRuntimeVerificationStepName, stagedRuntimeVerificationCommand],
        [macosPromptSidecarPrepareStepName, macosPromptSidecarPrepareCommand],
        [
            macosPromptContainmentStepName,
            secretPromptParentContainmentTestCommand,
        ],
    ];
    for (const [stepName, command] of requiredCommandSteps) {
        assertRequiredCommandStepExactlyOnce(macosJob, stepName, command);
    }
    assertStepPrecedes(
        macosJob,
        yarnArtifactCacheStepName,
        workspaceInstallStepName,
    );
    for (let index = 1; index < requiredCommandSteps.length; index += 1) {
        assertStepPrecedes(
            macosJob,
            requiredCommandSteps[index - 1][0],
            requiredCommandSteps[index][0],
        );
    }
});

test("runs release containment on both build platforms before artifacts leave the job", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const buildJob = extractWorkflowJob(workflow, "build");
    const containmentStep = extractWorkflowStep(
        buildJob,
        desktopParentContainmentReleaseStepName,
    );

    assert.equal(
        countOccurrences(workflow, desktopParentContainmentTestCommand),
        1,
    );
    assert.match(buildJob, /^ {20}- os: ubuntu-22\.04$/m);
    assert.match(buildJob, /^ {20}- os: macos-latest$/m);
    assert.doesNotMatch(buildJob, /^ {8}continue-on-error:/m);
    assertStepRunsCommand(containmentStep, desktopParentContainmentTestCommand);
    assertStepIsRequired(containmentStep);

    for (const buildStepName of [
        "Build Linux Tauri bundle",
        "Build macOS Tauri bundle",
    ]) {
        assertStepPrecedes(
            buildJob,
            desktopParentContainmentReleaseStepName,
            buildStepName,
        );
    }
    for (const protectedStepName of [
        "Collect release artifacts",
        "Prepare macOS notarization input",
        "Preserve macOS notarization input",
        "Submit macOS DMG for notarization",
        "Preserve macOS notarization submission state",
        "Poll, verify, and staple macOS DMG",
        "Preserve macOS notarization diagnostics",
        "Upload Linux build artifacts",
        "Upload macOS build artifacts",
    ]) {
        assertStepPrecedes(
            buildJob,
            desktopParentContainmentReleaseStepName,
            protectedStepName,
        );
    }
});

test("runs release sensitive-process hardening on both platforms before packaging", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-release.yml"),
        "utf8",
    );
    const buildJob = extractWorkflowJob(workflow, "build");
    const hardeningStep = extractWorkflowStep(
        buildJob,
        sensitiveProcessReleaseStepName,
    );

    assert.equal(countOccurrences(workflow, sensitiveProcessTestCommand), 1);
    assert.match(buildJob, /^ {20}- os: ubuntu-22\.04$/m);
    assert.match(buildJob, /^ {20}- os: macos-latest$/m);
    assertStepRunsCommand(hardeningStep, sensitiveProcessTestCommand);
    assertStepIsRequired(hardeningStep);
    assertStepPrecedes(
        buildJob,
        sensitiveProcessReleaseStepName,
        desktopParentContainmentReleaseStepName,
    );
    for (const buildStepName of [
        "Build Linux Tauri bundle",
        "Build macOS Tauri bundle",
    ]) {
        assertStepPrecedes(
            buildJob,
            sensitiveProcessReleaseStepName,
            buildStepName,
        );
    }
});

test("compiles the Windows sensitive-process hardening path", async () => {
    const workflow = await readFile(
        path.join(workflowsDirectory, "tauri-build-check.yml"),
        "utf8",
    );
    const windowsJob = extractWorkflowJob(
        workflow,
        "windows-containment-check",
    );
    const sidecarStep = extractWorkflowStep(
        windowsJob,
        "Prepare Windows secret prompt sidecar",
    );
    const checkStep = extractWorkflowStep(
        windowsJob,
        "Check Windows sensitive-process hardening",
    );

    assert.match(windowsJob, /^ {8}runs-on: windows-latest$/m);
    assertBuildCheckCondition(windowsJob, "Windows");
    let previousStep = "Setup Node";
    for (const [stepName, command] of [
        ["Enable Corepack", "corepack enable"],
        [
            "Install workspace dependencies",
            "yarn install --immutable --mode=skip-build",
        ],
        [
            "Test Windows package-manager and Tauri launchers",
            "yarn node --test ./scripts/build/project-yarn-command.test.mjs ./scripts/build/frontend-dev-process-tree.test.mjs ./scripts/build/build-tauri.test.mjs",
        ],
        ["Build trusted native SQLite dependency", "yarn build:sqlite-native"],
        ["Build Windows userland frontend", "yarn build:userland"],
    ]) {
        const step = extractWorkflowStep(windowsJob, stepName);
        assertStepRunsCommand(step, command);
        assertStepIsRequired(step);
        assertStepPrecedes(windowsJob, previousStep, stepName);
        previousStep = stepName;
    }
    assert.match(
        windowsJob,
        new RegExp(
            `^ {12}CARGO_BUILD_TARGET: ${escapeRegExp(windowsContainmentTarget)}$`,
            "m",
        ),
    );
    assert.match(
        windowsJob,
        /^ {18}targets: \$\{\{ env\.CARGO_BUILD_TARGET \}\}$/m,
    );
    assertStepRunsCommand(sidecarStep, windowsSidecarPrepareCommand);
    assertStepIsRequired(sidecarStep);
    assertStepRunsCommand(checkStep, windowsContainmentCheckCommand);
    assertStepIsRequired(checkStep);
    assertStepPrecedes(
        windowsJob,
        "Prepare Windows secret prompt sidecar",
        "Check Windows sensitive-process hardening",
    );
    assert.doesNotMatch(windowsJob, /^ {8}continue-on-error:/m);
});

test("the maintained desktop development alias uses the shared locked owner", async () => {
    const manifest = JSON.parse(await readFile(packageManifestPath, "utf8"));
    assert.equal(
        manifest.scripts["dev:desktop:pruned"],
        "node ./scripts/build/build-tauri.mjs dev --no-watch",
    );
    assert.equal(manifest.scripts["dev:desktop"], "yarn dev:desktop:pruned");
    assert.ok(
        manifest.scripts["dev:composition:pruned"].endsWith(
            "yarn dev:desktop:pruned",
        ),
    );
});

async function readWorkflows() {
    const workflowNames = (await readdir(workflowsDirectory))
        .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
        .sort();
    return await Promise.all(
        workflowNames.map(async (name) => ({
            name,
            source: await readFile(path.join(workflowsDirectory, name), "utf8"),
        })),
    );
}

function assertBuildCheckCondition(job, platform) {
    // Automatic events ignore inputs. Omitted and explicit All select every job.
    assert.deepEqual(job.match(/^ {8}if:.*(?:\n {9,}.+)*/gm), [
        `        if: github.event_name != 'workflow_dispatch' || inputs.platform == '' || inputs.platform == 'All' || inputs.platform == '${platform}'`,
    ]);
}

function extractWorkflowJob(source, jobName) {
    const marker = `    ${jobName}:\n`;
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, `Workflow job ${jobName} was not found.`);
    const remaining = source.slice(start + marker.length);
    const nextJob = remaining.match(/^    [a-z0-9_-]+:\n/m);
    return source.slice(
        start,
        nextJob ? start + marker.length + nextJob.index : source.length,
    );
}

function extractWorkflowStep(jobSource, stepName) {
    const marker = `            - name: ${stepName}\n`;
    const start = jobSource.indexOf(marker);
    assert.notEqual(start, -1, `Workflow step ${stepName} was not found.`);
    const remaining = jobSource.slice(start + marker.length);
    const nextStep = remaining.match(/^ {12}- name: /m);
    return jobSource.slice(
        start,
        nextStep ? start + marker.length + nextStep.index : jobSource.length,
    );
}

function assertStepRunsCommand(step, command) {
    assert.match(
        step,
        new RegExp(`^ {14}run: ${escapeRegExp(command)}\\s*$`, "m"),
    );
}

function assertRequiredCommandStepExactlyOnce(jobSource, stepName, command) {
    assert.equal(
        countOccurrences(jobSource, `            - name: ${stepName}\n`),
        1,
        `Workflow step ${stepName} must occur exactly once.`,
    );
    assert.equal(
        countOccurrences(jobSource, `              run: ${command}\n`),
        1,
        `Workflow command ${command} must occur exactly once.`,
    );
    const step = extractWorkflowStep(jobSource, stepName);
    assertStepRunsCommand(step, command);
    assertStepIsRequired(step);
}

function assertStepIsRequired(step) {
    assert.doesNotMatch(step, /^ {14}if:/m);
    assert.doesNotMatch(step, /^ {14}continue-on-error:/m);
}

function assertStepPrecedes(jobSource, firstStepName, secondStepName) {
    const firstIndex = jobSource.indexOf(`- name: ${firstStepName}`);
    const secondIndex = jobSource.indexOf(`- name: ${secondStepName}`);
    assert.ok(firstIndex >= 0, `Workflow step ${firstStepName} was not found.`);
    assert.ok(
        secondIndex >= 0,
        `Workflow step ${secondStepName} was not found.`,
    );
    assert.ok(
        firstIndex < secondIndex,
        `${firstStepName} must run before ${secondStepName}.`,
    );
}

function countOccurrences(source, value) {
    return source.split(value).length - 1;
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertLinuxPrerequisiteCommand(command) {
    const checks =
        LINUX_RELEASE_BUILD_CHECKS[LINUX_RELEASE_BUILD_PHASE.Prerequisites];
    assert.equal(
        checks.filter(
            (check) => [check.command, ...check.args].join(" ") === command,
        ).length,
        1,
        `Linux prerequisites must run ${command} exactly once.`,
    );
}

function assertLinuxPrerequisitePrecedes(before, after) {
    const labels = LINUX_RELEASE_BUILD_CHECKS[
        LINUX_RELEASE_BUILD_PHASE.Prerequisites
    ].map((check) => check.label);
    assert.ok(labels.indexOf(before) >= 0);
    assert.ok(labels.indexOf(after) > labels.indexOf(before));
}
