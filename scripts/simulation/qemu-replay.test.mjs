import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
    mkdir,
    mkdtemp,
    readFile,
    readdir,
    stat,
    writeFile,
} from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
    QUALIFICATION_PROTOCOL,
    assertStandaloneImage,
    executeCommand,
    preflight,
    preflightManifest,
    qemuArguments,
    qualify,
    validateManifest,
    EXECUTION_INTERRUPTED_CODE,
    isExecutionInterrupted,
} from "./qemu-replay.mjs";
import {
    QUALIFICATION_CHECKS,
    SIMULATION_EVIDENCE_PREFIX,
    CLEAN_SHUTDOWN,
    assertGuestProbe,
} from "./qualification-protocol.mjs";
import { STORAGE_PROFILE, SCENARIO_DEVICE_ENV } from "./storage-profile.mjs";
import { CPU_MODEL } from "./cpu-model.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const TEST_ROOT = path.join(ROOT, "tmp", "simulation-qemu-tests");
const okay = (stdout = "") => ({
    code: 0,
    signal: null,
    timedOut: false,
    stdout,
    stderr: "",
});
const image = () => ({ format: "qcow2", "virtual-size": 1048576 });

async function fixture() {
    await mkdir(TEST_ROOT, { recursive: true });
    const directory = await mkdtemp(path.join(TEST_ROOT, "run-"));
    const pins = {};
    for (const name of [
        "qemu",
        "qemuImg",
        "firmware",
        "kernel",
        "guest",
        "scenario",
    ]) {
        const data = Buffer.from(`synthetic ${name} fixture; never executed`);
        const file = path.join(directory, name);
        await writeFile(file, data);
        pins[name] = {
            path: file,
            sizeBytes: data.length,
            sha256: createHash("sha256").update(data).digest("hex"),
            ...(["qemu", "qemuImg"].includes(name)
                ? { version: `${name} fixture version 1` }
                : {}),
        };
    }
    const manifest = {
        version: 1,
        sourceSha: "a".repeat(40),
        qualificationId: "test-substrate",
        expectedChecks: ["synthetic-test"],
        machine: "pc-i440fx-9.2",
        epoch: "2026-11-08T00:00:00Z",
        timeoutSeconds: 1,
        ...pins,
    };
    const manifestPath = path.join(directory, "manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest));
    const outputRoot = path.join(directory, "artifacts");
    const messages = [
        {
            version: 1,
            qualificationId: manifest.qualificationId,
            event: "ready",
        },
        {
            version: 1,
            qualificationId: manifest.qualificationId,
            event: "complete",
            status: "passed",
            checks: { "synthetic-test": true },
        },
    ];
    const serial = () =>
        messages
            .map(
                (message) =>
                    `${QUALIFICATION_PROTOCOL}${JSON.stringify(message)}\n`,
            )
            .join("") +
        (manifest.expectedChecks.includes(QUALIFICATION_CHECKS[0])
            ? [
                  {
                      probe: {
                          now: Date.parse(manifest.epoch),
                          later: Date.parse(manifest.epoch) + 10,
                          elapsedMs: 10,
                          entropy: "0123456789abcdef0123456789abcdef",
                          nextEntropy: "abcdef0123456789abcdef0123456789",
                      },
                  },
                  messages[1].status === "passed"
                      ? {
                            result: {
                                checks: messages[1].checks,
                                evidence: { sqlite: {} },
                            },
                        }
                      : {
                            failure: {
                                error: "fixture",
                                checks: messages[1].checks,
                                coverage: Object.entries(
                                    messages[1].checks,
                                ).map(([check, passed]) => ({
                                    check,
                                    status: passed ? "passed" : "failed",
                                })),
                            },
                        },
              ]
                  .map(
                      (event) =>
                          SIMULATION_EVIDENCE_PREFIX +
                          JSON.stringify(event) +
                          "\n",
                  )
                  .join("") +
              CLEAN_SHUTDOWN +
              "\n"
            : "");
    const calls = [];
    const execute = async (file, args, options = {}) => {
        calls.push({ file, args, options });
        if (args[0] === "--version")
            return okay(
                `${file === pins.qemu.path ? pins.qemu.version : pins.qemuImg.version}\n`,
            );
        if (args[0] === "-machine")
            return okay("Supported machines are:\npc-i440fx-9.2 Standard PC\n");
        if (args[0] === "info")
            return okay(
                JSON.stringify({
                    ...image(),
                    ...(/(?:record|replay)\.qcow2$/.test(args.at(-1))
                        ? {
                              "backing-filename": pins.guest.path,
                              "full-backing-filename": pins.guest.path,
                              "backing-filename-format": "qcow2",
                          }
                        : {}),
                }),
            );
        if (args[0] === "compare") return okay();
        if (args[0] === "create") {
            await writeFile(args.at(-1), "synthetic overlay");
            return okay();
        }
        const clock = args[args.indexOf("-icount") + 1];
        if (clock.includes("rr=record"))
            await writeFile(
                clock.split("rrfile=")[1],
                "synthetic replay events",
            );
        await writeFile(options.stdoutPath, serial());
        await writeFile(options.stderrPath, "synthetic emulator diagnostic\n");
        return okay();
    };
    return {
        directory,
        manifest,
        manifestPath,
        outputRoot,
        execute,
        calls,
        messages,
        serial,
    };
}

test("manifest rejects unknown options, unversioned machine, invalid epoch and missing pins", async () => {
    const f = await fixture();
    assert.equal(
        validateManifest(f.manifest, f.manifestPath).kernel.path,
        f.manifest.kernel.path,
    );
    for (const change of [
        { extraArgs: [] },
        { machine: "pc" },
        { epoch: "2026-02-30T00:00:00Z" },
        { expectedChecks: [] },
        { timeoutSeconds: 0 },
    ])
        assert.throws(() =>
            validateManifest({ ...f.manifest, ...change }, f.manifestPath),
        );
    const { firmware, ...missing } = f.manifest;
    assert.throws(
        () => validateManifest(missing, f.manifestPath),
        /requires exactly/,
    );
    assert.throws(
        () =>
            validateManifest(
                { ...f.manifest, guest: { ...f.manifest.guest, extra: true } },
                f.manifestPath,
            ),
        /requires exactly/,
    );
});

test("standalone image rejects backing, external data, encryption and dirty/corrupt state", () => {
    assertStandaloneImage(image());
    for (const bad of [
        { ...image(), format: "raw" },
        { ...image(), "backing-filename": "base" },
        {
            ...image(),
            "format-specific": { data: { "data-file": "external" } },
        },
        {
            ...image(),
            "format-specific": { data: { encrypt: { format: "luks" } } },
        },
        { ...image(), encrypted: true },
        { ...image(), "dirty-flag": true },
        { ...image(), corrupt: true },
    ])
        assert.throws(() => assertStandaloneImage(bad));
});

test("preflight is read-only and checks pinned versions plus available machine", async () => {
    const f = await fixture();
    await preflight(f.manifestPath, { execute: f.execute });
    assert.equal(f.calls.length, 4);
    assert.ok(
        !f.calls.some(
            ({ args }) => args.includes("create") || args.includes("-icount"),
        ),
    );
    assert.ok(!(await readdir(f.directory)).includes("artifacts"));
    await assert.rejects(
        preflight(f.manifestPath, {
            execute: async () => okay("wrong version"),
        }),
        /version output/,
    );
    await assert.rejects(
        preflight(f.manifestPath, {
            execute: async (file, args, options) =>
                args[0] === "-machine"
                    ? okay("pc alias\n")
                    : f.execute(file, args, options),
        }),
        /does not provide/,
    );
});

test("changed pinned inputs fail admission before any execution or output creation", async () => {
    const f = await fixture();
    await writeFile(f.manifest.kernel.path, "changed kernel");
    await assert.rejects(qualify(f.manifestPath, f), /Pinned kernel/);
    assert.equal(f.calls.length, 0);
    assert.ok(!(await readdir(f.directory)).includes("artifacts"));
});

test("in-memory admission shares file preflight guards without publishing a candidate", async () => {
    const f = await fixture();
    const candidatePath = path.join(f.directory, "unpublished.json");
    const memory = await preflightManifest(f.manifest, candidatePath, {
        execute: f.execute,
    });
    const calls = [...f.calls];
    f.calls.length = 0;
    const exactBytes = Buffer.from(
        `\n${JSON.stringify(f.manifest, null, 2)}\n`,
    );
    await writeFile(f.manifestPath, exactBytes);
    const file = await preflight(f.manifestPath, { execute: f.execute });
    assert.deepEqual(memory.manifest, file.manifest);
    assert.deepEqual(f.calls, calls);
    assert.equal(
        file.manifestSha256,
        createHash("sha256").update(exactBytes).digest("hex"),
    );
    assert.ok(!(await readdir(f.directory)).includes("unpublished.json"));
    f.calls.length = 0;
    await writeFile(f.manifest.kernel.path, "changed after candidate assembly");
    await assert.rejects(
        preflightManifest(f.manifest, candidatePath, { execute: f.execute }),
        /Pinned kernel/,
    );
    assert.equal(f.calls.length, 0);
});

test("VM arguments enclose all devices, use fixed CPU/time, replay every disk and disable networking", async () => {
    const f = await fixture();
    const args = qemuArguments(
        f.manifest,
        "/fixture/disk,one.qcow2",
        "/fixture/event,one.bin",
        "record",
    );
    assert.equal(args[args.indexOf("-smp") + 1], "1");
    assert.equal(args[args.indexOf("-accel") + 1], "tcg,thread=single");
    assert.equal(args[args.indexOf("-cpu") + 1], "Nehalem");
    assert.equal(args[args.indexOf("-nic") + 1], "none");
    const kernel = args[args.indexOf("-append") + 1].split(" ");
    for (const parameter of [
        "root=/dev/vda",
        "rw",
        "console=ttyS0",
        "init=/workbench/init",
        "panic=1",
    ])
        assert.ok(kernel.includes(parameter));
    assert.ok(
        !args.some((arg) =>
            /virtfs|fsdev|netdev|hostfwd|kvm|clock=host/.test(arg),
        ),
    );
    const drives = args.flatMap((arg, index) =>
        arg === "-drive" ? [args[index + 1]] : [],
    );
    assert.deepEqual(drives, [
        "file=/fixture/disk,,one.qcow2,format=qcow2,if=none,id=image",
        "driver=blkreplay,if=none,image=image,id=replay-disk",
        `file=${f.manifest.scenario.path.replaceAll(",", ",,")},format=raw,if=none,readonly=on,id=scenario`,
        "driver=blkreplay,if=none,image=scenario,id=scenario-replay,readonly=on",
    ]);
    assert.ok(args.includes("virtio-blk-pci,drive=replay-disk,ioeventfd=off"));
    assert.ok(
        args.includes("virtio-blk-pci,drive=scenario-replay,ioeventfd=off"),
    );
    assert.equal(
        args[args.indexOf("-icount") + 1],
        "shift=0,align=off,sleep=on,rr=record,rrfile=/fixture/event,,one.bin",
    );
    assert.ok(
        args[args.indexOf("-icount") + 1].endsWith(
            "rrfile=/fixture/event,,one.bin",
        ),
    );
});

test("explicit CPU pins change only the model while legacy manifests retain exact Nehalem arguments", async () => {
    const f = await fixture();
    const legacy = validateManifest(f.manifest, f.manifestPath);
    assert.equal(Object.hasOwn(legacy, "cpu"), false);
    for (const mode of ["record", "replay"]) {
        const original = qemuArguments(legacy, "overlay", "log", mode);
        const index = original.indexOf("-cpu") + 1;
        assert.equal(original[index], CPU_MODEL.Nehalem);
        for (const cpu of Object.values(CPU_MODEL)) {
            const manifest = validateManifest(
                { ...legacy, cpu },
                f.manifestPath,
            );
            const args = qemuArguments(manifest, "overlay", "log", mode);
            const expected = [...original];
            expected[index] = cpu;
            assert.deepEqual(args, expected);
            assert.equal(args[args.indexOf("-accel") + 1], "tcg,thread=single");
        }
    }
    for (const cpu of ["host", "max,+bmi2", "", null, undefined, {}]) {
        assert.throws(
            () => validateManifest({ ...legacy, cpu }, f.manifestPath),
            /cpu model/,
        );
        assert.throws(
            () => qemuArguments({ ...legacy, cpu }, "overlay", "log", "record"),
            /cpu model/,
        );
    }
    assert.equal(Object.hasOwn(f.manifest, "cpu"), false);
});

test("explicit PIO and virtio storage profiles pin devices while absent profiles retain the recorded legacy layout", async () => {
    const f = await fixture();
    const legacy = qemuArguments(f.manifest, "overlay", "log", "record");
    assert.ok(
        !legacy[legacy.indexOf("-append") + 1].includes(SCENARIO_DEVICE_ENV),
    );
    for (const [profile, root, scenario, controller] of [
        [
            STORAGE_PROFILE.Virtio,
            "/dev/vda",
            "/dev/vdb",
            "virtio-blk-pci,drive=replay-disk,ioeventfd=off",
        ],
        [
            STORAGE_PROFILE.IdePio,
            "/dev/sda",
            "/dev/vda",
            "ide-hd,drive=replay-disk,bus=ide.0,unit=0",
        ],
        [
            STORAGE_PROFILE.VirtioBounce,
            "/dev/vda",
            "/dev/vdb",
            "virtio-blk-pci,drive=replay-disk,ioeventfd=off,iommu_platform=on,disable-legacy=on",
        ],
    ]) {
        const manifest = validateManifest(
            { ...f.manifest, storageProfile: profile },
            f.manifestPath,
        );
        const args = qemuArguments(manifest, "overlay", "log", "record");
        const command = args[args.indexOf("-append") + 1];
        assert.ok(command.includes(`root=${root}`));
        assert.ok(command.includes(`${SCENARIO_DEVICE_ENV}=${scenario}`));
        assert.equal(
            command.includes("libata.dma=0"),
            profile === STORAGE_PROFILE.IdePio,
        );
        assert.equal(
            command.includes("iommu=soft"),
            profile === STORAGE_PROFILE.VirtioBounce,
        );
        assert.equal(
            command.includes("swiotlb=force"),
            profile === STORAGE_PROFILE.VirtioBounce,
        );
        assert.ok(args.includes(controller));
        assert.ok(
            args.includes("virtio-blk-pci,drive=scenario-replay,ioeventfd=off"),
        );
        assert.equal(
            args[args.indexOf("-icount") + 1],
            legacy[legacy.indexOf("-icount") + 1],
        );
    }
    assert.throws(
        () =>
            validateManifest(
                { ...f.manifest, storageProfile: "automatic" },
                f.manifestPath,
            ),
        /explicit supported/,
    );
});

test("qualification keeps distinct overlays and records narrow evidence with exact raw serial parity", async () => {
    const f = await fixture();
    const report = await qualify(f.manifestPath, f);
    assert.equal(report.status, "passed");
    assert.equal(report.engineReplayStatus, "passed");
    assert.equal(report.guestDiskParityStatus, "passed");
    assert.equal(report.propertyStatus, "passed");
    assert.equal(report.substrateQualificationStatus, "not-run");
    assert.equal(report.evidence, "whole-machine-record-replay");
    assert.match(report.limitations.join(" "), /No claim.*ArtGod correctness/);
    assert.deepEqual(
        f.calls
            .filter(({ args }) => args[0] === "create")
            .map(({ args }) => path.basename(args.at(-1))),
        ["record.qcow2", "replay.qcow2"],
    );
    assert.equal(
        JSON.parse(
            await readFile(path.join(report.directory, "report.json"), "utf8"),
        ).status,
        "passed",
    );
    assert.ok((await stat(path.join(report.directory, "replay.bin"))).size > 0);
});

test("identical serial output cannot qualify divergent final guest disk state", async () => {
    const f = await fixture();
    await assert.rejects(
        qualify(f.manifestPath, {
            ...f,
            execute: (file, args, options) =>
                args[0] === "compare"
                    ? { ...okay(), code: 1 }
                    : f.execute(file, args, options),
        }),
        (error) => {
            assert.equal(error.report.guestDiskParityStatus, "failed");
            assert.equal(error.report.engineReplayStatus, "failed");
            return /failed/.test(error.message);
        },
    );
});

test("zero-only trailing sectors cannot hide a changed guest-visible disk size", async () => {
    const f = await fixture();
    await assert.rejects(
        qualify(f.manifestPath, {
            ...f,
            execute: async (file, args, options) => {
                const result = await f.execute(file, args, options);
                if (
                    args[0] === "info" &&
                    args.at(-1).endsWith("replay.qcow2")
                ) {
                    const info = JSON.parse(result.stdout);
                    info["virtual-size"] += 512;
                    return okay(JSON.stringify(info));
                }
                return result;
            },
        }),
        /guest-visible disk sizes differ/,
    );
    assert.ok(!f.calls.some(({ args }) => args[0] === "compare"));
});

test("interruption survives cleanup causes into the retained run report while timeouts remain ordinary failures", async () => {
    const f = await fixture();
    const interrupted = Object.assign(new Error("synthetic interrupt"), {
        code: EXECUTION_INTERRUPTED_CODE,
        signal: "SIGTERM",
    });
    const wrapped = new AggregateError([
        new Error("cleanup error"),
        new Error("container stopped", { cause: interrupted }),
    ]);
    assert.ok(isExecutionInterrupted(wrapped));
    await assert.rejects(
        qualify(f.manifestPath, {
            ...f,
            execute: (file, args, options) => {
                if (args.includes("-icount")) throw wrapped;
                return f.execute(file, args, options);
            },
        }),
        (error) => {
            assert.equal(error.code, EXECUTION_INTERRUPTED_CODE);
            assert.equal(error.report.errorCode, EXECUTION_INTERRUPTED_CODE);
            return isExecutionInterrupted(error);
        },
    );
    assert.equal(isExecutionInterrupted(new Error("timeout")), false);
});

test("real SIGINT and SIGTERM cancellation produce the shared interruption code", async () => {
    for (const signal of ["SIGINT", "SIGTERM"]) {
        const source = `import {executeCommand} from ${JSON.stringify(new URL("./qemu-replay.mjs", import.meta.url).href)}; const run=executeCommand(process.execPath,["-e","setTimeout(()=>process.exit(0),3000)"],{timeoutMs:5000}); console.log("ready"); try {await run; process.exitCode=2;} catch(error) {console.log(JSON.stringify({code:error.code,signal:error.signal}));}`;
        const child = spawn(
            process.execPath,
            ["--input-type=module", "--eval", source],
            { stdio: ["ignore", "pipe", "pipe"] },
        );
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => child.kill("SIGKILL"), 6000);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
            if (stdout === "ready\n") child.kill(signal);
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        const code = await new Promise((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", resolve);
        });
        clearTimeout(timer);
        assert.equal(code, 0, stderr);
        assert.deepEqual(JSON.parse(stdout.trim().split("\n").at(-1)), {
            code: EXECUTION_INTERRUPTED_CODE,
            signal,
        });
    }
});

test("exit zero cannot pass without complete, unique and correctly identified guest protocol", async () => {
    const variants = [
        (f) => f.messages.splice(1),
        (f) => f.messages.push(f.messages[1]),
        (f) => f.messages.unshift(f.messages[1]),
        (f) => {
            f.messages[0].qualificationId = "wrong";
        },
        (f) => {
            f.messages[1].checks = {};
        },
        (f) => {
            f.messages[1].checks["synthetic-test"] = false;
        },
        (f) => {
            f.messages[1].unexpected = true;
        },
    ];
    for (const change of variants) {
        const f = await fixture();
        change(f);
        await assert.rejects(
            qualify(f.manifestPath, f),
            /protocol|Guest checks|disagrees|booleans/,
        );
    }
});

test("a completed product failure is replayed and preserved independently of engine replay success", async () => {
    const f = await fixture();
    f.messages[1].status = "failed";
    f.messages[1].checks["synthetic-test"] = false;
    const report = await qualify(f.manifestPath, f);
    assert.equal(
        f.calls.filter(({ args }) => args.includes("-icount")).length,
        2,
    );
    assert.equal(report.engineReplayStatus, "passed");
    assert.equal(report.propertyStatus, "failed");
    assert.equal(report.status, "failed");
    assert.equal(report.substrateQualificationStatus, "not-run");
    assert.deepEqual(report.guestReportedChecks, { "synthetic-test": false });
    assert.ok((await stat(path.join(report.directory, "replay.bin"))).size > 0);
});

test("the substrate qualification claim requires every current owned check to pass", async () => {
    for (const pass of [true, false]) {
        const f = await fixture();
        f.manifest.expectedChecks = [...QUALIFICATION_CHECKS];
        f.messages[1].checks = Object.fromEntries(
            QUALIFICATION_CHECKS.map((check) => [check, true]),
        );
        f.messages[1].checks[QUALIFICATION_CHECKS[0]] = pass;
        f.messages[1].status = pass ? "passed" : "failed";
        await writeFile(f.manifestPath, JSON.stringify(f.manifest));
        const report = await qualify(f.manifestPath, f);
        assert.equal(report.engineReplayStatus, "passed");
        assert.equal(
            report.substrateQualificationStatus,
            pass ? "passed" : "failed",
        );
        assert.equal(report.status, pass ? "passed" : "failed");
    }
});

test("empty serial, empty replay log, mismatched serial, failed child and timeout cannot pass", async () => {
    for (const problem of [
        "serial",
        "replay-log",
        "parity",
        "exit",
        "timeout",
    ]) {
        const f = await fixture();
        const execute = async (file, args, options) => {
            const result = await f.execute(file, args, options);
            if (!args.includes("-icount")) return result;
            if (problem === "exit") return { ...result, code: 2 };
            if (problem === "timeout") return { ...result, timedOut: true };
            if (problem === "serial") await writeFile(options.stdoutPath, "");
            if (problem === "replay-log")
                await writeFile(
                    args[args.indexOf("-icount") + 1].split("rrfile=")[1],
                    "",
                );
            if (
                problem === "parity" &&
                args.some((arg) => arg.includes("rr=replay"))
            )
                await writeFile(
                    options.stdoutPath,
                    `changed ordinary log\n${f.serial()}`,
                );
            return result;
        };
        await assert.rejects(
            qualify(f.manifestPath, { ...f, execute }),
            /empty|differ|failed/,
        );
    }
});

test("pins are rechecked after recording and a changed manifest cannot start replay", async () => {
    const f = await fixture();
    const execute = async (file, args, options) => {
        const result = await f.execute(file, args, options);
        if (args.some((arg) => arg.includes("rr=record")))
            await writeFile(f.manifestPath, "{}");
        return result;
    };
    await assert.rejects(
        qualify(f.manifestPath, { ...f, execute }),
        /Manifest changed/,
    );
    assert.equal(
        f.calls.filter(({ args }) =>
            args.some((arg) => arg.includes("rr=replay")),
        ).length,
        0,
    );
});

test("output roots outside worktree tmp are rejected without creating them", async () => {
    const f = await fixture();
    await assert.rejects(
        qualify(f.manifestPath, {
            ...f,
            outputRoot: path.join(ROOT, "forbidden-output"),
        }),
        /worktree tmp/,
    );
    await assert.rejects(stat(path.join(ROOT, "forbidden-output")), {
        code: "ENOENT",
    });
});

test("real executor captures a nonzero harmless fixture and kills a hung fixture at its deadline", async () => {
    const failed = await executeCommand(
        process.execPath,
        ["-e", "process.stderr.write('fixture failed'); process.exit(3)"],
        { timeoutMs: 3000 },
    );
    assert.equal(failed.code, 3);
    assert.equal(failed.stderr, "fixture failed");
    const hung = await executeCommand(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { timeoutMs: 50 },
    );
    assert.equal(hung.timedOut, true);
    assert.notEqual(hung.code, 0);
});

test("M0 rejects wall-clock, stalled, drifting and degenerate probe samples", () => {
    const epoch = "2026-11-08T00:00:00Z";
    const now = Date.parse(epoch);
    const probe = {
        now,
        later: now + 20,
        elapsedMs: 20,
        entropy: "0123456789abcdef0123456789abcdef",
        nextEntropy: "abcdef0123456789abcdef0123456789",
    };
    assertGuestProbe(probe, epoch);
    for (const change of [
        { now: now - 1 },
        { later: now },
        { later: now + 70000, elapsedMs: 70000 },
        { elapsedMs: 200 },
        { entropy: "0".repeat(32) },
        { entropy: probe.nextEntropy },
    ])
        assert.throws(() => assertGuestProbe({ ...probe, ...change }, epoch));
});

test("direct M0 qualification rejects a green completion with missing result, bad clock or missing shutdown receipt", async () => {
    for (const invalid of ["result", "probe", "shutdown"]) {
        const f = await fixture();
        f.manifest.expectedChecks = [...QUALIFICATION_CHECKS];
        f.messages[1].checks = Object.fromEntries(
            QUALIFICATION_CHECKS.map((key) => [key, true]),
        );
        await writeFile(f.manifestPath, JSON.stringify(f.manifest));
        const execute = async (file, args, options) => {
            const result = await f.execute(file, args, options);
            if (args.includes("-icount")) {
                let serial = f.serial();
                if (invalid === "result")
                    serial = serial
                        .split("\n")
                        .filter((line) => !line.includes('{"result":'))
                        .join("\n");
                if (invalid === "probe")
                    serial = serial.replace(/"now":\d+/, '"now":0');
                if (invalid === "shutdown")
                    serial = serial.replace(CLEAN_SHUTDOWN, "");
                await writeFile(options.stdoutPath, serial);
            }
            return result;
        };
        await assert.rejects(
            qualify(f.manifestPath, { ...f, execute }),
            /result evidence frame|clock|remounted/,
        );
    }
});
