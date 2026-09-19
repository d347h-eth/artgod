/** Commits the desired state, durable commands, and returned result together. */
export interface MutationUnitOfWorkPort {
    run<T>(operation: () => T): T;
}

/** Isolated use-case doubles need no persistence; production injects its transaction. */
export const DIRECT_MUTATION_UNIT: MutationUnitOfWorkPort = {
    run: (operation) => operation(),
};
