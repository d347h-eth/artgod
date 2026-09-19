import type {
	BrowserSessionAdmission,
	NativeBrowserSessionStatus
} from '@artgod/shared/security/browser-session';

export interface AdminSessionPort {
	status(): Promise<NativeBrowserSessionStatus>;
	admit(input: BrowserSessionAdmission): Promise<NativeBrowserSessionStatus>;
	revoke(sessionId: string): Promise<void>;
	revokeAll(): Promise<void>;
	enrollTrust(target: string, expectedFingerprint: string): Promise<void>;
	repairTrust(target: string, expectedFingerprint: string): Promise<void>;
	removeTrust(target: string, expectedFingerprint: string): Promise<void>;
	replaceIdentity(expectedFingerprint: string): Promise<void>;
}
