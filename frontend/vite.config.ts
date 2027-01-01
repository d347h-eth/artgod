import svelteConfig, { isStaticBuild } from './sveltekit.config.js';
import { dependencyPrebundleOptions } from './vite-pnp-compat';
import { copyFileSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { resolveProjectPath } from '@artgod/shared/utils/paths';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite';
import { readFrontendBuildCommit } from '../scripts/build/frontend-build-metadata.mjs';
import {
	buildFrontendDevProxy,
	DEFAULT_FRONTEND_DEV_BACKEND_ORIGIN
} from './src/lib/dev-server-proxy';

const rootPackageJson = JSON.parse(readFileSync(resolveProjectPath('package.json'), 'utf8')) as {
	version?: string;
};
const rootVersion = rootPackageJson.version?.trim();

// SvelteKit discovers every directory under files.routes. Build from a fresh
// filtered tree so even lazy fixture modules stay outside the shipped graph.
function desktopRoutes() {
	const root = path.resolve('src/routes');
	const fixtures = path.join(root, 'e2e-harness');
	const staged = path.resolve('.svelte-kit/desktop/routes');
	rmSync(staged, { recursive: true, force: true });
	cpSync(root, staged, { recursive: true, filter: (source) => source !== fixtures });
	// The root layout resolves its stylesheet relative to the routes tree.
	copyFileSync('src/app.css', path.resolve(staged, '../app.css'));
	writeFileSync(
		path.resolve(staged, '../tsconfig.json'),
		JSON.stringify({
			extends: '../../tsconfig.json',
			include: ['routes']
		})
	);
	return { ...svelteConfig, files: { routes: staged } };
}

export default defineConfig(({ mode, command }) => {
	const workspaceRoot = searchForWorkspaceRoot(process.cwd());
	const fileEnv = loadEnv(mode, workspaceRoot, '');
	const resolvedEnv = {
		...fileEnv,
		...process.env
	};
	const appVersion = (rootVersion ? `v${rootVersion}` : 'v0.0.0-dev') as string;
	const frontendTarget = resolvedEnv.VITE_FRONTEND_BUILD_TARGET?.trim() || 'web';
	const desktop = command === 'build' && isStaticBuild;
	const appCommit = readFrontendBuildCommit(resolveProjectPath('.'), {
		required: frontendTarget === 'admin' || frontendTarget === 'desktop'
	});
	const publicBackendOrigin = resolvedEnv.PUBLIC_BACKEND_ORIGIN?.trim() || '';
	const internalBackendOrigin = resolvedEnv.INTERNAL_BACKEND_ORIGIN?.trim() || '';
	const publicDeploymentMode = resolvedEnv.PUBLIC_APP_DEPLOYMENT_MODE?.trim() || '';
	const publicChainRef = resolvedEnv.PUBLIC_APP_CHAIN_REF?.trim() || '';
	const publicCollectionRef = resolvedEnv.PUBLIC_APP_COLLECTION_REF?.trim() || '';
	const devBackendOrigin =
		internalBackendOrigin || publicBackendOrigin || DEFAULT_FRONTEND_DEV_BACKEND_ORIGIN;

	return {
		plugins: [
			tailwindcss(),
			sveltekit(desktop ? desktopRoutes() : svelteConfig),
			desktop && {
				name: 'desktop-route-check',
				generateBundle() {
					for (const id of this.getModuleIds()) {
						if (id.includes('/e2e-harness/') || id.includes('/src/lib/e2e/')) {
							this.error(`Development-only fixture in desktop build: ${id}`);
						}
					}
				}
			}
		],
		optimizeDeps: dependencyPrebundleOptions,
		environments: { ssr: { optimizeDeps: dependencyPrebundleOptions } },
		envDir: resolveProjectPath('.'),
		define: {
			__APP_VERSION__: JSON.stringify(appVersion),
			__APP_COMMIT__: JSON.stringify(appCommit),
			'import.meta.env.PUBLIC_BACKEND_ORIGIN': JSON.stringify(publicBackendOrigin),
			'import.meta.env.PUBLIC_APP_DEPLOYMENT_MODE': JSON.stringify(publicDeploymentMode),
			'import.meta.env.PUBLIC_APP_CHAIN_REF': JSON.stringify(publicChainRef),
			'import.meta.env.PUBLIC_APP_COLLECTION_REF': JSON.stringify(publicCollectionRef)
		},
		server: {
			fs: {
				allow: [workspaceRoot]
			},
			proxy: buildFrontendDevProxy(devBackendOrigin)
		}
	};
});
