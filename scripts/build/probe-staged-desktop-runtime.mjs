// Executed by the bundled Node binary with the package resolution of one shipped runtime.
import { createRequire } from "node:module";
import { NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES } from "./native-runtime-dependencies.mjs";
import { verifySqliteRuntimeSecurity } from "./sqlite-runtime-security.mjs";

const { issuerPath, includeSharp, browserCache } = JSON.parse(process.argv[2]);
const require = createRequire(issuerPath);
const Database = require(NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.BetterSqlite3);
verifySqliteRuntimeSecurity(Database);
const database = new Database(":memory:");
try {
    if (database.prepare("SELECT 1 AS value").get()?.value !== 1)
        throw new Error(
            "better-sqlite3 returned an unexpected smoke-query result.",
        );
} finally {
    database.close();
}

if (includeSharp) {
    const sharp = require(NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.Sharp);
    const image = await sharp({
        create: {
            width: 1,
            height: 1,
            channels: 4,
            background: { r: 0, g: 0, b: 0, alpha: 1 },
        },
    })
        .png()
        .toBuffer();
    if (!Buffer.isBuffer(image) || image.length === 0)
        throw new Error("sharp returned an empty smoke image.");
}

if (browserCache) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = browserCache;
    delete process.env.PLAYWRIGHT_HOST_PLATFORM_OVERRIDE;
    if (process.env.RUNNER_DEBUG === "1") {
        process.env.DEBUG = [process.env.DEBUG, "pw:browser,pw:api"]
            .filter(Boolean)
            .join(",");
    }
    // On the verifier's deadline, run Playwright's synchronous exit hook. It
    // kills its own detached Chromium process group even if browser.close() hangs.
    process.once("SIGTERM", () => process.exit(1));
    const { chromium } = require(
        NATIVE_RUNTIME_DEPENDENCY_PACKAGE_NAMES.PlaywrightCore,
    );
    console.log("Launching packaged Chromium.");
    const browser = await chromium.launch({ headless: true });
    try {
        console.log("Creating a Chromium page.");
        const page = await browser.newPage();
        console.log("Evaluating JavaScript in the Chromium renderer.");
        if ((await page.evaluate(() => 21 * 2)) !== 42)
            throw new Error(
                "Packaged Chromium did not initialize its renderer.",
            );
    } finally {
        console.log("Closing packaged Chromium.");
        await browser.close();
    }
}
