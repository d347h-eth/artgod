import type {
    BootstrapInventoryPage,
    BootstrapInventoryPages,
    BootstrapInventoryPosition,
    BootstrapInventoryToken,
} from "../../src/application/bootstrap-inventory.js";

export class MemoryInventoryPages implements BootstrapInventoryPages {
    readonly tokens: BootstrapInventoryToken[] = [];
    readonly candidates = new Set<string>();
    readonly progress: { resolved: number; total: number | null }[] = [];
    readonly position: BootstrapInventoryPosition = {
        revision: 0,
        checked: 0,
        total: null,
        present: 0,
        firstTokenId: null,
        nextBlock: null,
        afterTokenId: null,
    };
    constructor(
        readonly pageSize = 200,
        readonly concurrency = 1,
    ) {}
    assertActive() {}
    saveTokens(page: BootstrapInventoryPage) {
        this.tokens.push(...page.tokens);
        Object.assign(this.position, {
            checked: page.checked,
            total: page.total,
            revision: this.position.revision + 1,
            present: this.tokens.length,
            firstTokenId: this.tokens[0]?.tokenId ?? null,
            afterTokenId: page.afterTokenId ?? null,
        });
        this.progress.push({ resolved: page.checked, total: page.total });
    }
    saveCandidates(nextBlock: number, ids: string[]) {
        for (const id of ids) this.candidates.add(id);
        this.position.nextBlock = nextBlock;
        this.position.revision++;
    }
    candidateCount() {
        return this.candidates.size;
    }
    listCandidates(after: string | null, limit: number) {
        return [...this.candidates]
            .sort((a, b) => a.length - b.length || a.localeCompare(b))
            .filter((id) => after === null || BigInt(id) > BigInt(after))
            .slice(0, limit);
    }
}
