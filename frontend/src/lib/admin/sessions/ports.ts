import type {
	BrowserSession,
	BrowserSessionAdmission,
	BrowserTrustStatus,
	NativeBrowserSessionStatus
} from '@artgod/shared/security/browser-session';

export interface AdminSessionPort {
	status(): Promise<NativeBrowserSessionStatus>;
	admit(input: BrowserSessionAdmission): Promise<BrowserSession[]>;
	revoke(sessionId: string): Promise<NativeBrowserSessionStatus>;
	revokeAll(): Promise<NativeBrowserSessionStatus>;
	enrollTrust(target: string, expectedFingerprint: string): Promise<BrowserTrustStatus>;
	repairTrust(target: string, expectedFingerprint: string): Promise<BrowserTrustStatus>;
	removeTrust(target: string, expectedFingerprint: string): Promise<BrowserTrustStatus>;
	replaceIdentity(expectedFingerprint: string): Promise<NativeBrowserSessionStatus>;
}
