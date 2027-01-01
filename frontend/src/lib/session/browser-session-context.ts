import { getContext, setContext } from 'svelte';

const key = Symbol('browser session');

type Workspace = {
	scopes: () => readonly string[];
	active: () => boolean;
};

export function provideBrowserSession(workspace: Workspace): void {
	setContext(key, workspace);
}

// Keep the mounted draft's permissions while hidden. Only an active
// workspace may issue fresh reads, and the gateway authorizes every call.
export function useWorkspaceScopes(): () => readonly string[] | undefined {
	return getContext<Workspace | undefined>(key)?.scopes ?? (() => undefined);
}

// Public and development workspaces have no installed browser boundary.
export function useWorkspaceActive(): () => boolean {
	return getContext<Workspace | undefined>(key)?.active ?? (() => true);
}
