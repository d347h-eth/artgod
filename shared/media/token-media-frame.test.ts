import { describe, expect, it } from "vitest";
import { isAllowedTokenMediaUrl } from "./token-media-frame.js";

describe("token artwork navigation", () => {
    it("retains HTTPS and data artwork while rejecting authority-bearing navigation schemes", () => {
        for (const url of ["https://example.test/art.html", "data:text/html;base64,PHNjcmlwdD4=", "data:image/svg+xml,%3Csvg%3E"]) {
            expect(isAllowedTokenMediaUrl(url)).toBe(true);
        }
        for (const url of ["javascript:alert(1)", "file:///secret", "http://example.test/", "https://user:pass@example.test/", "data:application/javascript,alert(1)", "/api/write", "about:blank"]) {
            expect(isAllowedTokenMediaUrl(url)).toBe(false);
        }
    });
});
