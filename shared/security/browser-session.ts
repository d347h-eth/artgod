/** Public metadata only. Browser proofs and session cookies are never DTO fields. */
export type BrowserSession = {
    id: string;
    scopes: string[];
    expiresAt: string;
    /** No activity heartbeat is needed when idle expiry is disabled. */
    idleExpiresAt: string | null;
};

export type BrowserSessionStatus = {
    authenticated: boolean;
    origin: string;
    installationId: string;
    epoch: string;
    session: BrowserSession | null;
};

export type BrowserPairingChallenge = {
    challenge: string;
    expiresAt: string;
    origin: string;
    installationId: string;
    epoch: string;
};

export type BrowserSessionScope = { id: string; label: string };

export type BrowserSessionAdmission = {
    challenge: string;
    scopes: string[];
};

export type BrowserTrustConflict = {
    hostname: string;
    fingerprint: string;
    /** Unix seconds, from the certificate in the selected store. */
    expiresAt: number;
};

export type BrowserTrustResolution = {
    target: string;
    expectedFingerprint: string;
    previousFingerprint: string;
    installCurrent: boolean;
};

export type BrowserTrustTarget = {
    id: string;
    label: string;
    available: boolean;
    enrolled: boolean;
    /** The login Keychain can contain the CA without effective TLS trust. */
    certificatePresent?: boolean;
    message: string | null;
    conflicts: BrowserTrustConflict[];
    canReplace: boolean;
};

export type BrowserTrustStatus = {
    fingerprint: string;
    /** Unix seconds, as returned by the native certificate verifier. */
    expiresAt: number;
    targets: BrowserTrustTarget[];
};

export type NativeBrowserSessionStatus = {
    runtimeError?: string | null;
    origin: string;
    installationId: string;
    epoch: string;
    trust: BrowserTrustStatus;
    availableScopes: BrowserSessionScope[];
    absoluteLifetimeSeconds: number;
    idleTimeoutSeconds: number;
    sessions: BrowserSession[];
};
