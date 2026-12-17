import type { FastifyRequest } from "fastify";
import { ReadModelBadRequestError } from "@artgod/shared/read-models/errors";
import {
    normalizeExtraCompetitionTraits,
    normalizeCompetitionPresetTarget,
    TraitCompetitionValidationError,
} from "@artgod/shared/trading/trait-competition";
import type { BiddingCompetitionPresetsUseCase } from "../../../application/use-cases/trading/bidding-competition-presets.js";
import {
    parseOptionalString,
    parseRequiredString,
    parsePositiveRevision,
} from "./trading-job-http.js";

export type CompetitionPresetsRoute = {
    Params: { chain_ref: string; collection_ref: string };
    Body: Record<string, unknown>;
};
export type ArchiveCompetitionPresetRoute = CompetitionPresetsRoute & {
    Params: CompetitionPresetsRoute["Params"] & { preset_id: string };
};
export type BiddingCompetitionPresetsPort = Pick<
    BiddingCompetitionPresetsUseCase,
    | "listCompetitionPresets"
    | "upsertCompetitionPreset"
    | "archiveCompetitionPreset"
>;

export class BiddingCompetitionPresetsHttpAdapter {
    constructor(
        readonly presets: {
            [K in keyof BiddingCompetitionPresetsPort]: (
                ...args: Parameters<BiddingCompetitionPresetsPort[K]>
            ) =>
                | ReturnType<BiddingCompetitionPresetsPort[K]>
                | Promise<ReturnType<BiddingCompetitionPresetsPort[K]>>;
        },
    ) {}
    readonly list = async (request: FastifyRequest<CompetitionPresetsRoute>) =>
        this.presets.listCompetitionPresets(this.scope(request));
    readonly upsert = async (
        request: FastifyRequest<CompetitionPresetsRoute>,
    ) => {
        const body = request.body ?? {};
        try {
            return await this.presets.upsertCompetitionPreset({
                ...this.scope(request),
                presetId: parseOptionalString(body.presetId, "presetId"),
                expectedRevision:
                    body.expectedRevision === undefined
                        ? undefined
                        : parsePositiveRevision(body.expectedRevision),
                targetTraits: normalizeCompetitionPresetTarget(
                    body.targetTraits,
                ),
                extraCompetitionTraits: normalizeExtraCompetitionTraits(
                    body.extraCompetitionTraits,
                ),
            });
        } catch (error) {
            if (error instanceof TraitCompetitionValidationError)
                throw new ReadModelBadRequestError(error.message);
            throw error;
        }
    };
    readonly archive = async (
        request: FastifyRequest<ArchiveCompetitionPresetRoute>,
    ) =>
        this.presets.archiveCompetitionPreset({
            ...this.scope(request),
            presetId: parseRequiredString(request.params.preset_id, "presetId"),
            expectedRevision: parsePositiveRevision(
                request.body?.expectedRevision,
            ),
        });

    private scope(request: FastifyRequest<CompetitionPresetsRoute>) {
        return {
            chainRef: request.params.chain_ref,
            collectionRef: request.params.collection_ref,
        };
    }
}
