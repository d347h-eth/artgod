/** Public metadata only. Browser proofs, tickets and session cookies are never DTO fields. */
export type BrowserSession = {
    id: string;
    scopes: string[];
    expiresAt: string;
    idleExpiresAt: string;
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

export type BrowserTrustTarget = {
    id: string;
    label: string;
    available: boolean;
    enrolled: boolean;
    message: string | null;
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
