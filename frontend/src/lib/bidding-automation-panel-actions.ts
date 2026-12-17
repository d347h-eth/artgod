import {
	TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND,
	TRADING_BIDDING_JOB_PRICING_SOURCE_KIND,
	TRADING_JOB_STATUS,
	TRADING_JOB_TARGET_KIND,
	type TraitFilter
} from '@artgod/shared/types';
import type {
	ApiBiddingJob,
	ApiBiddingJobPricingSource,
	ApiChain,
	ApiCollection
} from '$lib/api-types';
import {
	archiveBiddingJob,
	lookupBatchTokenBiddingJobs,
	lookupBiddingJobTarget,
	upsertBatchTokenBiddingJobs,
	upsertCollectionBiddingJob,
	upsertTokenBiddingJob,
	upsertTraitBiddingJob,
	type BatchTokenBiddingJobSelectionRequest
} from '$lib/backend-api';
import {
	BIDDING_AUTOMATION_DRAFT_TARGET_TYPE,
	BIDDING_AUTOMATION_FILTER_SELECTION_STATE,
	BIDDING_AUTOMATION_JOB_QUANTITY,
	BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE,
	BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE,
	biddingSelectionCatalogScope,
	buildBiddingJobTargetLookupRequestBody,
	buildTokenBiddingJobTargetLookupRequestBody,
	canSubmitFilteredTokenBatch,
	type BiddingAutomationDraft,
	type BiddingAutomationTraitAttribute,
	type BiddingJobTargetLookupRequestBody
} from '$lib/bidding-automation';
import {
	BIDDING_SELECTION_JOB_ACTION,
	type BiddingSelectionJobAction
} from '$lib/bidding-selection-actions';
import type { EditableBiddingJobStatus } from '$lib/bidding-automation-panel-state';
export type { EditableBiddingJobStatus } from '$lib/bidding-automation-panel-state';

export type BiddingAutomationPricingRequest =
	| {
			priceTierId: string;
			deltaEth: string;
	  }
	| {
			floorEth: string;
			ceilingEth: string;
			deltaEth: string;
			priceTierId: null;
	  };

export type SaveBiddingAutomationDraftJobsInput = {
	fetchFn: typeof fetch;
	chainRef: string;
	collectionRef: string;
	draft: BiddingAutomationDraft | null;
	targetTokenId: string | null;
	observedJob?: ApiBiddingJob | null;
	nextStatus: EditableBiddingJobStatus;
	pricing: BiddingAutomationPricingRequest;
	competitionPresetVersionId?: string | null;
};

export type ApplyBiddingSelectionJobActionInput = {
	fetchFn: typeof fetch;
	chainRef: string;
	collectionRef: string;
	draft: BiddingAutomationDraft | null;
	action: BiddingSelectionJobAction;
};

export type LookupBiddingSelectionJobsInput = {
	fetchFn: typeof fetch;
	chainRef: string;
	collectionRef: string;
	draft: BiddingAutomationDraft | null;
};

export type LookupBiddingSelectionJobsResult = {
	jobs: ApiBiddingJob[];
	targetCount: number;
	existingTargetCount: number;
	missingTargetCount: number;
};

// Keep a multi-job action within the browser's pending-command budget while
// leaving room for unrelated edits. The UI may select thousands of jobs.
const SELECTION_WRITE_CONCURRENCY = 16;

export type ApplyBiddingSelectionJobActionResult = {
	jobs: ApiBiddingJob[];
	targetCount: number;
	incomplete?: { attemptedWithoutConfirmation: number; skipped: number; message: string };
};

// Routes the current bidding draft to the one backend mutation matching its target shape.
export async function saveBiddingAutomationDraftJobs(
	input: SaveBiddingAutomationDraftJobsInput
): Promise<ApiBiddingJob[]> {
	const { fetchFn, chainRef, collectionRef, draft, targetTokenId, nextStatus, pricing } = input;
	const observedJob = input.observedJob ?? draft?.existingJob;
	if (!draft) {
		if (!targetTokenId) {
			throw new Error('target token is required');
		}
		const response = await upsertTokenBiddingJob(
			fetchFn,
			chainRef,
			collectionRef,
			targetTokenId,
			{
				status: nextStatus,
				...pricing
			},
			observedJob
		);
		return [response.job];
	}

	const batchSelection = batchTokenSelectionRequestFromDraft(draft);
	if (batchSelection) {
		const response = await upsertBatchTokenBiddingJobs(
			fetchFn,
			chainRef,
			collectionRef,
			{ status: nextStatus, ...pricing, selection: batchSelection },
			observedJob
		);
		return response.jobs;
	}

	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch) {
		if (draft.target.tokenIds.length === 1) {
			const response = await upsertTokenBiddingJob(
				fetchFn,
				chainRef,
				collectionRef,
				draft.target.tokenIds[0],
				{
					status: nextStatus,
					...pricing
				},
				observedJob
			);
			return [response.job];
		}
		const response = await upsertBatchTokenBiddingJobs(fetchFn, chainRef, collectionRef, {
			status: nextStatus,
			...pricing,
			selection: {
				type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
				tokenIds: draft.target.tokenIds
			}
		});
		return response.jobs;
	}

	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.FilteredTokenBatch) {
		throw new Error('filtered token selection is not available for submit');
	}

	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob) {
		const response = await upsertTraitBiddingJob(
			fetchFn,
			chainRef,
			collectionRef,
			{
				status: nextStatus,
				...pricing,
				quantity: BIDDING_AUTOMATION_JOB_QUANTITY,
				...(input.competitionPresetVersionId === undefined
					? {}
					: { competitionPresetVersionId: input.competitionPresetVersionId }),
				targetTraits: draft.target.traits.map((trait) => ({
					type: trait.key,
					value: trait.value
				}))
			},
			observedJob
		);
		return [response.job];
	}

	const response = await upsertCollectionBiddingJob(
		fetchFn,
		chainRef,
		collectionRef,
		{
			status: nextStatus,
			...pricing,
			quantity: BIDDING_AUTOMATION_JOB_QUANTITY
		},
		observedJob
	);
	return [response.job];
}

export type LookupBiddingAutomationDraftTargetJobInput = {
	fetchFn: typeof fetch;
	chain: ApiChain | null;
	collection: ApiCollection | null;
	draft: BiddingAutomationDraft | null;
};

// Builds a stable lookup key before any network request so repeated effects can be deduped.
export function resolveBiddingAutomationDraftTargetLookupKey(
	input: Omit<LookupBiddingAutomationDraftTargetJobInput, 'fetchFn'>
): string {
	const { chain, collection, draft } = input;
	if (!chain || !collection || !draft || draft.existingJob) {
		return '';
	}

	const body = buildBiddingJobTargetLookupRequestBody(draft);
	if (!body) return '';
	return `${chain.slug}:${collection.slug}:${JSON.stringify(batchTokenSelectionRequestFromDraft(draft) ?? body)}`;
}

// Looks up an existing declared job for a draft before the form decides between create/modify.
export async function lookupBiddingAutomationDraftTargetJob(
	input: LookupBiddingAutomationDraftTargetJobInput
): Promise<ApiBiddingJob | null> {
	const { fetchFn, chain, collection, draft } = input;
	if (!chain || !collection || !draft || draft.existingJob) {
		return null;
	}

	const body = buildBiddingJobTargetLookupRequestBody(draft);
	if (!body) {
		return null;
	}

	const selection = batchTokenSelectionRequestFromDraft(draft);
	if (selection) {
		const response = await lookupBatchTokenBiddingJobs(fetchFn, chain.slug, collection.slug, {
			selection
		});
		return response.jobs[0] ?? null;
	}
	const response = await lookupBiddingJobTarget(fetchFn, chain.slug, collection.slug, body);
	return response.job;
}

// Archives a declared bidding job through the target-agnostic backend route.
export async function archiveBiddingAutomationJob(input: {
	fetchFn: typeof fetch;
	chainRef: string;
	collectionRef: string;
	jobId: string;
	target: ApiBiddingJob['target'];
	revision: number;
}): Promise<ApiBiddingJob> {
	const response = await archiveBiddingJob(
		input.fetchFn,
		input.chainRef,
		input.collectionRef,
		input.jobId,
		input.target,
		{ jobId: input.jobId, revision: input.revision }
	);
	return response.job;
}

// Applies status/archive actions to exact selected targets while preserving each job's pricing.
export async function applyBiddingSelectionJobAction(
	input: ApplyBiddingSelectionJobActionInput
): Promise<ApplyBiddingSelectionJobActionResult> {
	const result = await lookupBiddingSelectionJobs(input);
	const jobs = filterBiddingSelectionJobsForAction(result.jobs, input.action);
	if (jobs.length === 0) {
		throw new Error('no selected bidding jobs can be updated');
	}

	const nextStatus =
		input.action === BIDDING_SELECTION_JOB_ACTION.Pause
			? TRADING_JOB_STATUS.Paused
			: TRADING_JOB_STATUS.Enabled;
	const { fetchFn, chainRef, collectionRef } = input;
	const changedJobs: ApiBiddingJob[] = [];
	// A selection can contain thousands of independent commands. Keep the
	// active group bounded, and settle its siblings before releasing the panel.
	for (let i = 0; i < jobs.length; i += SELECTION_WRITE_CONCURRENCY) {
		const results = await Promise.allSettled(
			jobs.slice(i, i + SELECTION_WRITE_CONCURRENCY).map((job) =>
				input.action === BIDDING_SELECTION_JOB_ACTION.Archive
					? archiveBiddingAutomationJob({
							fetchFn,
							chainRef,
							collectionRef,
							jobId: job.jobId,
							target: job.target,
							revision: job.revision
						})
					: saveExistingBiddingJobStatus({ fetchFn, chainRef, collectionRef, job, nextStatus })
			)
		);
		for (const item of results) {
			if (item.status === 'fulfilled') changedJobs.push(item.value);
		}
		const failed = results.find((item) => item.status === 'rejected');
		if (failed) {
			const attempted = i + results.length;
			return {
				jobs: changedJobs,
				targetCount: result.targetCount,
				incomplete: {
					attemptedWithoutConfirmation: attempted - changedJobs.length,
					skipped: jobs.length - attempted,
					message:
						failed.reason instanceof Error
							? failed.reason.message
							: 'Check job status before retrying.'
				}
			};
		}
	}
	return { jobs: changedJobs, targetCount: result.targetCount };
}

// Looks up declared jobs for exact selected targets before deriving mass-action availability.
export async function lookupBiddingSelectionJobs(
	input: LookupBiddingSelectionJobsInput
): Promise<LookupBiddingSelectionJobsResult> {
	const batchSelection = batchTokenSelectionRequestFromDraft(input.draft);
	if (batchSelection) {
		const response = await lookupBatchTokenBiddingJobs(
			input.fetchFn,
			input.chainRef,
			input.collectionRef,
			{ selection: batchSelection }
		);
		return biddingSelectionJobsResult(response.jobs, response.targetCount);
	}

	const lookupBodies = biddingSelectionJobLookupBodies(input.draft);
	if (lookupBodies.length === 0) {
		throw new Error('select exact bidding targets first');
	}

	const lookupResponses = await Promise.all(
		lookupBodies.map((body) =>
			lookupBiddingJobTarget(input.fetchFn, input.chainRef, input.collectionRef, body)
		)
	);
	const jobs = uniqueBiddingJobs(lookupResponses.flatMap((response) => response.job ?? []));
	return biddingSelectionJobsResult(jobs, lookupBodies.length);
}

// Keeps mass-action visibility and execution on the same declared-job lifecycle rules.
export function filterBiddingSelectionJobsForAction(
	jobs: ApiBiddingJob[],
	action: BiddingSelectionJobAction
): ApiBiddingJob[] {
	if (action === BIDDING_SELECTION_JOB_ACTION.Activate) {
		return jobs.filter((job) => job.status === TRADING_JOB_STATUS.Paused);
	}
	if (action === BIDDING_SELECTION_JOB_ACTION.Pause) {
		return jobs.filter((job) => job.status === TRADING_JOB_STATUS.Enabled);
	}
	return jobs.filter(
		(job) => job.status === TRADING_JOB_STATUS.Enabled || job.status === TRADING_JOB_STATUS.Paused
	);
}

// Identifies the exact selected targets whose declared jobs back panel mass actions.
export function resolveBiddingSelectionJobsLookupKey(input: {
	chain: ApiChain | null;
	collection: ApiCollection | null;
	draft: BiddingAutomationDraft | null;
}): string {
	if (
		!input.chain ||
		!input.collection ||
		(input.draft?.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch &&
			input.draft.target.tokenIds.length === 1)
	) {
		return '';
	}
	const batchSelection = batchTokenSelectionRequestFromDraft(input.draft);
	if (batchSelection) {
		return `${input.chain.slug}:${input.collection.slug}:${JSON.stringify(batchSelection)}`;
	}
	const lookupBodies = biddingSelectionJobLookupBodies(input.draft);
	return lookupBodies.length > 1
		? `${input.chain.slug}:${input.collection.slug}:${JSON.stringify(lookupBodies)}`
		: '';
}

export function hasSubmittableBiddingTarget(input: {
	draft: BiddingAutomationDraft | null;
	targetTokenId: string | null;
}): boolean {
	const { draft, targetTokenId } = input;
	if (!draft) {
		return !!targetTokenId;
	}
	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch) {
		return draft.target.tokenIds.length > 0;
	}
	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.FilteredTokenBatch) {
		return (
			draft.source.type === BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.FilteredTokens &&
			draft.source.state.kind === BIDDING_AUTOMATION_FILTER_SELECTION_STATE.Clean &&
			canSubmitFilteredTokenBatch(draft)
		);
	}
	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TraitJob) {
		return draft.target.traits.length > 0;
	}
	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.UnsupportedTraitJob) {
		return false;
	}
	return true;
}

export function resolveBiddingSaveMessage(
	count: number,
	wasExistingJob: boolean,
	appliedBatch = false
): string {
	if (appliedBatch) {
		return count <= 1 ? 'job saved' : `${count} jobs saved`;
	}
	if (count <= 1) {
		return wasExistingJob ? 'modified' : 'created';
	}
	return `${count} jobs saved`;
}

function batchTokenSelectionRequestFromDraft(
	draft: BiddingAutomationDraft | null
): BatchTokenBiddingJobSelectionRequest | null {
	if (draft?.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch) {
		const scope = biddingSelectionCatalogScope(draft.source);
		return scope
			? {
					type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenIds,
					tokenIds: draft.target.tokenIds,
					catalogScope: scope
				}
			: null;
	}
	if (
		!draft ||
		draft.target.type !== BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.FilteredTokenBatch ||
		draft.source.type !== BIDDING_AUTOMATION_SELECTION_SOURCE_TYPE.FilteredTokens ||
		!canSubmitFilteredTokenBatch(draft)
	) {
		return null;
	}
	if (draft.source.filter.source === BIDDING_AUTOMATION_TOKEN_FILTER_SOURCE.TokenOffers) {
		return {
			type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenOfferFilter,
			...(draft.source.filter.catalogScope
				? { catalogScope: draft.source.filter.catalogScope }
				: {}),
			traits: batchTokenSelectionTraits(draft.source.filter.selectedTraits),
			traitRanges: draft.source.filter.selectedTraitRanges,
			traitJoinMode: draft.source.filter.traitJoinMode,
			makerAddress: draft.source.filter.makerAddress,
			ownershipFilter: draft.source.filter.ownershipFilter,
			ownStateFilter: draft.source.filter.ownStateFilter,
			priceTierFilter: draft.source.filter.priceTierFilter
		};
	}
	const tokenStatus = draft.source.filter.tokenStatus;
	if (!tokenStatus) {
		throw new Error('filtered token selection is missing token status');
	}
	return {
		type: TRADING_BATCH_TOKEN_BIDDING_JOB_SELECTION_KIND.TokenBrowserFilter,
		...(draft.source.filter.catalogScope ? { catalogScope: draft.source.filter.catalogScope } : {}),
		tokenStatus,
		traits: batchTokenSelectionTraits(draft.source.filter.selectedTraits),
		traitRanges: draft.source.filter.selectedTraitRanges,
		ownerAddress: draft.source.filter.ownerAddress
	};
}

function batchTokenSelectionTraits(traits: BiddingAutomationTraitAttribute[]): TraitFilter[] {
	return traits.map((trait) => ({
		key: trait.key,
		value: trait.value
	}));
}

function biddingSelectionJobLookupBodies(
	draft: BiddingAutomationDraft | null
): BiddingJobTargetLookupRequestBody[] {
	if (!draft) {
		return [];
	}
	if (draft.target.type === BIDDING_AUTOMATION_DRAFT_TARGET_TYPE.TokenBatch) {
		return draft.target.tokenIds.map((tokenId) =>
			buildTokenBiddingJobTargetLookupRequestBody(tokenId)
		);
	}
	const body = buildBiddingJobTargetLookupRequestBody(draft);
	return body ? [body] : [];
}

function uniqueBiddingJobs(jobs: ApiBiddingJob[]): ApiBiddingJob[] {
	const seen = new Set<string>();
	const unique: ApiBiddingJob[] = [];
	for (const job of jobs) {
		if (seen.has(job.jobId)) {
			continue;
		}
		seen.add(job.jobId);
		unique.push(job);
	}
	return unique;
}

function biddingSelectionJobsResult(
	jobs: ApiBiddingJob[],
	targetCount: number
): LookupBiddingSelectionJobsResult {
	const existingTargetCount = jobs.length;
	return {
		jobs,
		targetCount,
		existingTargetCount,
		missingTargetCount: Math.max(0, targetCount - existingTargetCount)
	};
}

async function saveExistingBiddingJobStatus(input: {
	fetchFn: typeof fetch;
	chainRef: string;
	collectionRef: string;
	job: ApiBiddingJob;
	nextStatus: EditableBiddingJobStatus;
}): Promise<ApiBiddingJob> {
	const pricing = existingJobPricingRequest(input.job.config);
	if (input.job.target.type === TRADING_JOB_TARGET_KIND.Token) {
		const response = await upsertTokenBiddingJob(
			input.fetchFn,
			input.chainRef,
			input.collectionRef,
			input.job.target.tokenId,
			{
				status: input.nextStatus,
				...pricing
			},
			input.job
		);
		return response.job;
	}
	if (
		input.job.target.type === TRADING_JOB_TARGET_KIND.Collection &&
		input.job.target.targetTraits.length > 0
	) {
		const response = await upsertTraitBiddingJob(
			input.fetchFn,
			input.chainRef,
			input.collectionRef,
			{
				status: input.nextStatus,
				...pricing,
				quantity: input.job.target.quantity,
				targetTraits: input.job.target.targetTraits
			},
			input.job
		);
		return response.job;
	}
	if (input.job.target.type === TRADING_JOB_TARGET_KIND.Collection) {
		const response = await upsertCollectionBiddingJob(
			input.fetchFn,
			input.chainRef,
			input.collectionRef,
			{
				status: input.nextStatus,
				...pricing,
				quantity: input.job.target.quantity
			},
			input.job
		);
		return response.job;
	}
	throw new Error('selected job target cannot be updated from this view');
}

function existingJobPricingRequest(
	config: ApiBiddingJob['config']
): BiddingAutomationPricingRequest {
	const source: ApiBiddingJobPricingSource | null = config.pricingSource;
	if (source?.kind === TRADING_BIDDING_JOB_PRICING_SOURCE_KIND.PriceTier) {
		return {
			priceTierId: source.tierId,
			deltaEth: config.deltaEth
		};
	}
	return {
		floorEth: config.floorEth,
		ceilingEth: config.ceilingEth,
		deltaEth: config.deltaEth,
		priceTierId: null
	};
}
