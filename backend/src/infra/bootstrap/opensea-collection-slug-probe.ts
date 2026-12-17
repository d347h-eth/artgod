import type { OpenSeaContractLookupPort } from "@artgod/shared/network/opensea-contract-lookup";
import {
    BOOTSTRAP_OUTPUT_STEP,
    type BootstrapOutputReporter,
} from "@artgod/shared/bootstrap/operation-output";
import { bootstrapResourceObserver } from "./resource-output.js";
import {
    OpenSeaCollectionVerificationTimeoutError,
    type OpenSeaCollectionIdentityLookupPort,
} from "../../application/open-sea/open-sea-collection-identity-verifier.js";

// Adapts shared OpenSea REST lookups to the backend collection identity boundary.
export class OpenSeaCollectionSlugProbeAdapter implements OpenSeaCollectionIdentityLookupPort {
    constructor(
        private readonly contractLookup: Pick<
            OpenSeaContractLookupPort,
            "resolveCollectionByToken"
        >,
        private readonly timeoutMs: number,
    ) {}

    async resolveCollectionSlugByToken(
        input: {
            address: string;
            tokenId: string;
        },
        report?: BootstrapOutputReporter,
    ): Promise<string | null> {
        // Race the read only. Its caller can enter the write transaction only
        // after this promise succeeds, even if a late provider ignores abort.
        const controller = new AbortController();
        const deadline = performance.now() + this.timeoutMs;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                const error = new OpenSeaCollectionVerificationTimeoutError();
                reject(error);
                controller.abort(error);
            }, this.timeoutMs);
        });
        try {
            const collection = await Promise.race([
                this.contractLookup.resolveCollectionByToken(
                    { ...input, signal: controller.signal },
                    bootstrapResourceObserver(
                        report,
                        BOOTSTRAP_OUTPUT_STEP.OpenSea,
                    ),
                ),
                timeout,
            ]);
            if (performance.now() >= deadline)
                throw new OpenSeaCollectionVerificationTimeoutError();
            return collection?.slug ?? null;
        } finally {
            clearTimeout(timer);
        }
    }
}
