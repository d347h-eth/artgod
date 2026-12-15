import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
    mkdir,
    mkdtemp,
    readFile,
    rename,
    rm,
    writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CASE_STATUS } from "./campaign.mjs";
import { CI_RUN_ENV, planCiLanes } from "./ci.mjs";
import { renderSummary, summarizeLane } from "./ci-summary.mjs";

const options = {
    jobs: "success",
    runUrl: "https://example.org/actions/runs/1",
};
const success = { substrate: "success", artifact: "42" };
const passed = CASE_STATUS.Passed;
const failed = CASE_STATUS.Failed;
const matrix = await planCiLanes();

function report(lane) {
    return {
        ciLane: lane,
        specified: lane.caseIds.length,
        executed: lane.caseIds.length,
        engineReplayStatus: passed,
        propertyStatus: passed,
        cases: lane.caseIds.map((caseId) => ({
            caseId,
            status: passed,
            engineReplayStatus: passed,
            propertyStatus: passed,
        })),
    };
}

function resultsFor(plan = matrix) {
    return new Map(
        plan.include.map((lane) => [
            lane.id,
            summarizeLane(report(lane), success),
        ]),
    );
}

test("a reproduced failure remains first, separate from a replay failure and an interrupted case", () => {
    const results = resultsFor();
    const lane = matrix.include[0];
    const result = report(lane);
    Object.assign(result.cases[0], {
        status: failed,
        propertyStatus: failed,
        directory: "/tmp/run-first",
        evidence: {
            failedProperty: "production-runtime-liveness",
            error: "Sync exited (SIGSEGV)\n`\n::error::" + "x".repeat(400),
            stack: "private stack",
        },
    });
    Object.assign(result.cases[1], {
        status: CASE_STATUS.Unqualified,
        engineReplayStatus: failed,
        error: "Record/replay serial bytes differ",
    });
    Object.assign(result.cases[2], {
        status: CASE_STATUS.Missing,
        engineReplayStatus: CASE_STATUS.Unqualified,
    });
    results.set(lane.id, summarizeLane(result, success));
    const { markdown, passed: ok } = renderSummary(matrix, results, options);
    assert.equal(ok, false);
    assert.match(markdown, /2 failed · 1 incomplete/);
    assert.match(
        markdown,
        /scenario failed.*production-runtime-liveness.*SIGSEGV.*replay matched.*run-first.*artifacts\/42/,
    );
    assert.match(markdown, /replay failed.*serial bytes differ/);
    assert.match(markdown, /not run/);
    assert.doesNotMatch(markdown, /private stack|\n::error::|x{140}/);
    assert.ok(markdown.indexOf("SIGSEGV") < markdown.indexOf("**Passed**"));
});

test("a failed prerequisite or absent shard is incomplete, never a failed application assertion", () => {
    const [first, second] = matrix.include;
    const results = resultsFor();
    results.set(
        first.id,
        summarizeLane(
            { ...report(first), blocker: "Guest build failed" },
            { substrate: "skipped" },
        ),
    );
    results.delete(second.id);
    const summary = renderSummary(matrix, results, options);
    assert.equal(summary.passed, false);
    assert.match(summary.markdown, /0 failed/);
    assert.match(summary.markdown, /0\/2/);
    assert.match(summary.markdown, /blocked.*Guest build failed/);
    assert.match(summary.markdown, /results unavailable/);
});

test("duplicate, displaced and missing case results cannot make the report green", () => {
    const [first, second] = matrix.include;
    for (const mutate of [
        (result) => result.cases.pop(),
        (result) => {
            result.cases[1] = result.cases[0];
        },
        (result) => {
            result.lane = second;
        },
    ]) {
        const results = resultsFor();
        mutate(results.get(first.id));
        const summary = renderSummary(matrix, results, options);
        assert.equal(summary.passed, false);
        assert.match(summary.markdown, /results unavailable/);
    }
    assert.equal(
        renderSummary(matrix, resultsFor(), { ...options, jobs: "failure" })
            .passed,
        false,
    );
    const results = resultsFor();
    results.get(first.id).passed = false;
    assert.equal(renderSummary(matrix, results, options).passed, false);
});

test("the expanded manual run summary accounts for the campaign owner's result shape and missing coverage", async () => {
    const plan = await planCiLanes({ includeCampaign: true });
    const results = resultsFor(plan);
    const lane = plan.include.at(-1);
    const raw = report(lane);
    raw.cases = raw.cases.map(({ caseId, ...rest }) => ({
        id: caseId,
        ...rest,
    }));
    raw.cases[0].status = CASE_STATUS.Unreached;
    raw.cases[0].gaps = ["Missing command"];
    results.set(lane.id, summarizeLane(raw, success));
    const summary = renderSummary(plan, results, options);
    assert.equal(summary.passed, false);
    assert.match(summary.markdown, /0 failed · 1 incomplete/);
    assert.match(summary.markdown, /Missing command/);
    assert.ok(summary.markdown.includes(lane.faultModelId));
});

test("bare Node writes a single job summary and returns failure if a result disappears", async (t) => {
    const cwd = await mkdtemp(path.join(os.tmpdir(), "dst-summary-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const summary = path.join(cwd, "summary.md");
    const runner = fileURLToPath(new URL("./ci-summary.mjs", import.meta.url));
    const invoke = (arg) =>
        spawnSync(process.execPath, [runner, arg], {
            cwd,
            encoding: "utf8",
            env: {
                RUNNER_TEMP: cwd,
                GITHUB_STEP_SUMMARY: summary,
                EVIDENCE_ID: success.artifact,
                SUBSTRATE: success.substrate,
                GITHUB_SERVER_URL: "https://example.org",
                GITHUB_REPOSITORY: "owner/repo",
                GITHUB_RUN_ID: "1",
                [CI_RUN_ENV.Matrix]: JSON.stringify(matrix),
                JOBS: options.jobs,
            },
        });
    const outputs = [];
    for (const lane of matrix.include) {
        const dir = path.join(
            cwd,
            "tmp/dst-results",
            `system-simulation-result-${lane.id}`,
        );
        await mkdir(dir, { recursive: true });
        await writeFile(
            path.join(cwd, "dst-report.json"),
            JSON.stringify(report(lane)),
        );
        const result = invoke("lane");
        assert.equal(result.status, 0, result.stderr);
        outputs.push(path.join(dir, "simulation-ci-result.json"));
        await rename(
            path.join(cwd, "tmp/simulation-ci-result.json"),
            outputs.at(-1),
        );
    }
    const result = invoke("report");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(await readFile(summary, "utf8"), result.stdout);
    assert.match(result.stdout, /System simulation · Passed/);
    assert.match(result.stdout, /0 failed · 0 incomplete/);
    assert.ok(result.stdout.length < 1600);
    await rm(outputs[0]);
    const incomplete = invoke("report");
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stdout, /results unavailable/);
});
