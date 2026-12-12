export type Vec3Tuple = [number, number, number];

export interface ZoneSpec {
    id: string;
    name: string;
    color: string;
    description: string;
}

export type ComponentArchetype =
    | "chassis"
    | "edge_connector"
    | "sqlite_monolith"
    | "media_vault"
    | "nats_spine"
    | "worker_die"
    | "hypercastle"
    | "ext_crystal"
    | "hex_backend"
    | "cache_buffer"
    | "userland_deck"
    | "hosted_deck"
    | "admin_deck"
    | "obs_gantry"
    | "rust_vault"
    | "prompt_cube"
    | "secret_bridge"
    | "bidding_bot"
    | "dormant_dock";

export interface ComponentSpec {
    id: string;
    label: string;
    shortLabel: string;
    zone: string;
    port: string;
    bay: Vec3Tuple;
    archetype: ComponentArchetype;
    color: string;
    role: string;
    invariants: string[];
    firstSeenFrame: number;
}

export interface EdgeSpec {
    id: string;
    from: string;
    to: string;
    kind: string;
    color: string;
    label: string;
}

export interface ComponentRuntimeState {
    active: boolean;
    scale: number;
    count?: number;
    files?: number;
    variant?: string;
    detail?: string;
}

export interface FrameMetrics {
    prodFiles: number;
    testFiles: number;
    migrations: number;
    tables?: number;
    queues: number;
    workers: number;
    httpRoutes: number;
    useCases: number;
    extensions: number;
}

export interface TimelineFrame {
    index: number;
    sha: string;
    shortSha: string;
    date: string;
    subject: string;
    title: string;
    isMerge: boolean;
    era: "foundation" | "merge";
    version: string;
    releaseTag: string | null;
    milestoneId?: string;
    changedIds: string[];
    metrics: FrameMetrics;
    components: Record<string, ComponentRuntimeState>;
    edges: string[];
}

export interface Milestone {
    id: string;
    label: string;
    frameIndex: number;
    date: string;
    shortSha: string;
}

export interface TimelineDocument {
    schemaVersion: 1;
    project: {
        name: string;
        version: string;
        license: string;
        dateStart: string;
        dateEnd: string;
        totalCommitsScanned: number;
        frameCount: number;
        finalTableCount: number;
    };
    hypercastleDimensions: number[];
    catalog: {
        zones: ZoneSpec[];
        components: Record<string, ComponentSpec>;
        edges: Record<string, EdgeSpec>;
    };
    milestones: Milestone[];
    frames: TimelineFrame[];
}
