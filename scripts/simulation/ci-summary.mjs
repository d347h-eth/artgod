import { appendFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import { CASE_STATUS } from "./campaign.mjs";
import { CI_RUN_ENV, ciLanePassed, planCiLanes } from "./ci.mjs";
import { readArtifactJson } from "./run-evidence.mjs";

// Keep free text inside one inline code span, including remote error messages.
function brief(text, limit = 140) {
    if (typeof text !== "string") return "";
    const value = stripVTControlCharacters(text)
        .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
        .replaceAll("`", "'")
        .trim();
    return value.length > limit ? value.slice(0, limit - 1) + "…" : value;
}

function summarizeCase(entry) {
    const result = {
        id: entry.caseId ?? entry.id,
        status: entry.status,
        replay: entry.engineReplayStatus,
    };
    if (entry.status === CASE_STATUS.Passed) return result;
    const evidence = entry.evidence;
    const check =
        evidence?.failedProperty ??
        evidence?.failedCheck ??
        entry.checks?.find((item) => item.status === CASE_STATUS.Failed)?.check;
    return {
        ...result,
        check: brief(check, 64),
        reason: brief(
            entry.error ??
                entry.evidenceError ??
                evidence?.error ??
                entry.gaps?.[0],
        ),
        run: entry.directory && path.basename(entry.directory),
    };
}

/** Preserve the execution owner's verdict. This view never upgrades missing work. */
export function summarizeLane(report, { substrate, artifact }) {
    return {
        lane: report?.ciLane,
        passed: Boolean(report && ciLanePassed(report)),
        substrate,
        artifact,
        blocker: brief(report?.blocker),
        cases: report?.cases.map(summarizeCase) ?? [],
    };
}

const nameOf = (id) =>
    id
        .replace(/^artgod-(?:runtime-)?/, "")
        .replace(/-v\d+$/, "")
        .replace(/^fork-external-v\d+-/, "");
const code = (value) => "`" + brief(value) + "`";
const matched = (entry) => entry.replay === CASE_STATUS.Passed;

export function renderSummary(matrix, results, { jobs, runUrl }) {
    const total = matrix.include.flatMap((lane) => lane.caseIds).length;
    const passes = [],
        issues = [],
        artifacts = [];
    let failed = 0,
        qualified = 0,
        replays = 0;
    for (const lane of matrix.include) {
        const result = results.get(lane.id);
        const label = code(lane.id);
        const link = /^\d+$/.test(result?.artifact)
            ? `${runUrl}/artifacts/${result.artifact}`
            : null;
        if (link) artifacts.push(`[${lane.id}](${link})`);
        if (result?.substrate === "success") qualified++;
        if (
            !result ||
            !isDeepStrictEqual(result.lane, lane) ||
            !Array.isArray(result.cases) ||
            !isDeepStrictEqual(
                result.cases.map((item) => item?.id),
                lane.caseIds,
            )
        ) {
            issues.push(
                `- ${label} · ${lane.caseIds.length} results unavailable · ${code(result?.blocker || "Missing or invalid lane report")}`,
            );
            continue;
        }
        if (result.blocker || result.substrate !== "success") {
            issues.push(
                `- ${label} · ${lane.caseIds.length} blocked · ${code(result.blocker || "VM qualification did not pass")}`,
            );
            continue;
        }
        const laneIssues = issues.length;
        for (const entry of result.cases) {
            if (matched(entry)) replays++;
            const name = code(nameOf(entry.id));
            if (entry.status === CASE_STATUS.Passed && matched(entry)) {
                passes.push(name);
                continue;
            }
            const didFail =
                entry.status === CASE_STATUS.Failed ||
                entry.replay === CASE_STATUS.Failed;
            if (didFail) failed++;
            const status =
                entry.status === CASE_STATUS.Failed
                    ? "scenario failed"
                    : entry.replay === CASE_STATUS.Failed
                      ? "replay failed"
                      : entry.status === CASE_STATUS.Missing
                        ? "not run"
                        : "incomplete";
            issues.push(
                "- " +
                    [
                        name,
                        `**${status}**`,
                        entry.check && code(entry.check),
                        entry.reason && code(entry.reason),
                        matched(entry) && "replay matched",
                        entry.run && code(entry.run),
                        link ? `[Evidence](${link})` : label,
                    ]
                        .filter(Boolean)
                        .join(" · "),
            );
        }
        if (!result.passed && issues.length === laneIssues)
            issues.push(`- ${label} · the lane gate did not pass`);
    }
    if (jobs !== "success" && !issues.length)
        issues.push(
            "- Scenario checks passed. Inspect the failed workflow steps, including evidence upload.",
        );
    const passed = issues.length === 0 && total > 0 && passes.length === total;
    const missing = total - failed - passes.length;
    const lines = [
        `## System simulation · ${passed ? "Passed" : "Needs attention"}`,
        `**${passes.length}/${total} passed** · ${failed} failed · ${missing} incomplete`,
        `VM qualification ${qualified}/${matrix.include.length} · Exact replay and disk match ${replays}/${total}`,
    ];
    if (issues.length) lines.push(issues.join("\n"));
    if (passes.length) lines.push(`**Passed** ${passes.sort().join(", ")}`);
    if (artifacts.length) lines.push(`**Evidence** ${artifacts.join(" · ")}`);
    return { passed, markdown: lines.join("\n\n") + "\n" };
}

async function optionalJson(filename, maxBytes) {
    try {
        return await readArtifactJson(filename, maxBytes);
    } catch (error) {
        console.error(
            `Unable to read ${path.basename(filename)} · ${brief(error.message)}`,
        );
        return null;
    }
}

async function main(command, env) {
    if (command === "lane") {
        const report = await optionalJson(
            path.join(env.RUNNER_TEMP, "dst-report.json"),
            64 * 1024 * 1024,
        );
        const result = summarizeLane(report, {
            substrate: env.SUBSTRATE,
            artifact: env.EVIDENCE_ID,
        });
        await writeFile(
            "tmp/simulation-ci-result.json",
            JSON.stringify(result),
        );
        return;
    }
    if (command !== "report") throw new Error("Expected lane or report");
    const matrix = await planCiLanes({
        includeCampaign: env.INCLUDE_CAMPAIGNS === "true",
    });
    if (
        !isDeepStrictEqual(matrix, JSON.parse(env[CI_RUN_ENV.Matrix] || "null"))
    )
        throw new Error(
            "CI plan is missing or differs from the declared corpus",
        );
    const results = new Map();
    for (const { id } of matrix.include) {
        const result = await optionalJson(
            path.join(
                "tmp/dst-results",
                `system-simulation-result-${id}`,
                "simulation-ci-result.json",
            ),
            128 * 1024,
        );
        results.set(id, result);
    }
    const summary = renderSummary(matrix, results, {
        jobs: env.JOBS,
        runUrl: `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
    });
    await appendFile(env.GITHUB_STEP_SUMMARY, summary.markdown);
    process.stdout.write(summary.markdown);
    if (!summary.passed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    await main(process.argv[2], process.env);
