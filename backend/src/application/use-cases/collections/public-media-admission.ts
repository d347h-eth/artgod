import type { PublicCollectionScope } from "@artgod/shared/config/deployment";
import { ReadModelNotFoundError } from "@artgod/shared/read-models/errors";

export type PublicMediaAdmissionPort = {
    isPublished(chainId: number, collectionId: number): boolean;
};

/** Resolve current numeric storage identities without publishing every stored collection.
 * Resolution is per read so deletion/recreation cannot leave an old ID admitted.
 */
export class PublicMediaAdmission implements PublicMediaAdmissionPort {
    constructor(
        private readonly scopes: readonly PublicCollectionScope[],
        private readonly defaultChainId: number,
        private readonly chains: {
            resolveChainRef(
                ref: string,
                defaultChainId: number,
            ): { publicChainId: number };
        },
        private readonly collections: {
            resolveCollectionRef(
                chainId: number,
                ref: string,
            ): { collectionId: number };
        },
    ) {}

    isPublished(chainId: number, collectionId: number): boolean {
        return this.scopes.some((scope) => {
            try {
                const chain = this.chains.resolveChainRef(
                    scope.chainRef,
                    this.defaultChainId,
                );
                return (
                    chain.publicChainId === chainId &&
                    this.collections.resolveCollectionRef(
                        chainId,
                        scope.collectionRef,
                    ).collectionId === collectionId
                );
            } catch (error) {
                if (error instanceof ReadModelNotFoundError) return false;
                throw error;
            }
        });
    }
}
