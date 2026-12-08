/** SQLite diagnostics expose the primary or extended result code on the error. */
export function getSqliteErrorCode(error: unknown): string | undefined {
    if (typeof error !== "object" || error === null || !("code" in error))
        return undefined;
    return typeof error.code === "string" && error.code.startsWith("SQLITE_")
        ? error.code
        : undefined;
}
