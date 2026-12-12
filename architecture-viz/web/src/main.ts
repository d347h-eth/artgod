import "./styles.css";
import type { TimelineDocument, TimelineFrame } from "./protocol/timeline";
import {
    CAMERA_PRESETS,
    MotherboardEngine,
    type LabelMode,
} from "./scene/motherboard-engine";

const SPEEDS = [1, 2, 4, 8] as const; // frames per second base * speed
const BASE_STEP_MS = 1100;
const LABEL_MODES: LabelMode[] = ["hover", "all", "off"];

interface StudioDebugHandle {
    setFrame: (idx: number, immediate?: boolean) => void;
    getFrame: () => number;
    selectComponent: (id: string | null) => void;
    setLabelMode: (mode: LabelMode) => void;
    flyToPreset: (presetId: string, immediate?: boolean) => void;
    getState: () => {
        frameIndex: number;
        frameCount: number;
        date: string;
        title: string;
        selectedId: string | null;
        labelMode: LabelMode;
        activeComponentCount: number;
        activeEdgeCount: number;
        camera: { pos: number[]; target: number[]; fov: number };
    };
}

declare global {
    interface Window {
        __ARTGOD_STUDIO__?: StudioDebugHandle;
    }
}

function el<T extends HTMLElement>(id: string): T {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing DOM element #${id}`);
    return node as T;
}

async function bootstrap(): Promise<void> {
    const loadingEl = el<HTMLDivElement>("loading");

    const res = await fetch("./data/timeline.json");
    if (!res.ok) {
        loadingEl.textContent = `FAILED TO LOAD TIMELINE (${res.status})`;
        return;
    }
    const timeline = (await res.json()) as TimelineDocument;

    const viewport = el<HTMLDivElement>("viewport");
    const hudVersion = el<HTMLSpanElement>("hud-version");
    const hudRelease = el<HTMLSpanElement>("hud-release");
    const hudEra = el<HTMLSpanElement>("hud-era");
    const hudDate = el<HTMLTimeElement>("hud-date");
    const hudSha = el<HTMLElement>("hud-sha");
    const hudCommitTitle = el<HTMLSpanElement>("hud-commit-title");
    const hudMetrics = el<HTMLDivElement>("hud-metrics");

    const presetsWrap = el<HTMLDivElement>("camera-presets");
    const btnLabels = el<HTMLButtonElement>("btn-labels");
    const btnFlow = el<HTMLButtonElement>("btn-flow");
    const btnBloom = el<HTMLButtonElement>("btn-bloom");
    const btnOrbit = el<HTMLButtonElement>("btn-orbit");

    const inspector = el<HTMLElement>("inspector");
    const insZone = el<HTMLDivElement>("ins-zone");
    const insTitle = el<HTMLHeadingElement>("ins-title");
    const insClose = el<HTMLButtonElement>("ins-close");
    const insMeta = el<HTMLDivElement>("ins-meta");
    const insRole = el<HTMLParagraphElement>("ins-role");
    const insInvariants = el<HTMLUListElement>("ins-invariants");
    const insLinks = el<HTMLDivElement>("ins-links");
    const insFocus = el<HTMLButtonElement>("ins-focus");
    const insJumpBirth = el<HTMLButtonElement>("ins-jump-birth");

    const btnPlay = el<HTMLButtonElement>("btn-play");
    const btnPrev = el<HTMLButtonElement>("btn-prev");
    const btnNext = el<HTMLButtonElement>("btn-next");
    const btnSpeed = el<HTMLButtonElement>("btn-speed");
    const btnGenesis = el<HTMLButtonElement>("btn-genesis");
    const btnNow = el<HTMLButtonElement>("btn-now");
    const changedStrip = el<HTMLDivElement>("changed-strip");
    const frameCounter = el<HTMLDivElement>("frame-counter");
    const milestonesBar = el<HTMLDivElement>("milestones-bar");
    const slider = el<HTMLInputElement>("timeline-slider");

    let frameIdx = timeline.frames.length - 1; // Start on latest complete architecture
    let selectedId: string | null = null;
    let labelModeIdx = 0; // "hover"
    let flowEnabled = true;
    let bloomEnabled = true;
    let orbitEnabled = false;
    let playing = false;
    let speedIdx = 1; // 2x default
    let playTimer: number | null = null;

    const engine = new MotherboardEngine(viewport, timeline, {
        onSelectChange(id) {
            selectedId = id;
            renderInspector();
        },
    });

    // Camera preset buttons
    const presetButtons = new Map<string, HTMLButtonElement>();
    for (const preset of CAMERA_PRESETS) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = preset.label;
        if (preset.id === "overview") b.classList.add("is-active");
        b.addEventListener("click", () => {
            engine.flyToPreset(preset.id);
            for (const [pid, btn] of presetButtons.entries()) {
                btn.classList.toggle("is-active", pid === preset.id);
            }
        });
        presetsWrap.appendChild(b);
        presetButtons.set(preset.id, b);
    }

    // Milestone quick-jump pins
    const msButtons: Array<{ frameIndex: number; btn: HTMLButtonElement }> = [];
    for (const ms of timeline.milestones) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "ms-btn";
        b.textContent = ms.label;
        b.title = `${ms.date} (${ms.shortSha})`;
        b.addEventListener("click", () => {
            stopPlayback();
            setFrame(ms.frameIndex);
        });
        milestonesBar.appendChild(b);
        msButtons.push({ frameIndex: ms.frameIndex, btn: b });
    }

    slider.max = String(timeline.frames.length - 1);

    function currentFrame(): TimelineFrame {
        return timeline.frames[frameIdx];
    }

    function renderInspector(): void {
        if (!selectedId) {
            inspector.hidden = true;
            return;
        }
        const spec = timeline.catalog.components[selectedId];
        const frame = currentFrame();
        const live = frame.components[selectedId];
        if (!spec || !live) {
            inspector.hidden = true;
            return;
        }

        const zone = timeline.catalog.zones.find((z) => z.id === spec.zone);
        inspector.hidden = false;
        inspector.style.borderLeftColor = spec.color;
        insZone.textContent = zone ? zone.name : spec.zone;
        insZone.style.color = zone?.color ?? spec.color;
        insTitle.textContent = spec.label;
        insTitle.style.color = spec.color;

        insMeta.innerHTML = "";
        const chips = [
            `PORT: ${spec.port}`,
            live.variant ? `STAGE: ${live.variant.replace(/_/g, " ")}` : null,
            live.detail ?? null,
        ].filter(Boolean) as string[];
        for (const text of chips) {
            const c = document.createElement("span");
            c.className = "meta-chip";
            c.textContent = text;
            insMeta.appendChild(c);
        }

        insRole.textContent = spec.role;

        insInvariants.innerHTML = "";
        for (const inv of spec.invariants) {
            const li = document.createElement("li");
            li.textContent = inv;
            insInvariants.appendChild(li);
        }

        // Active inbound/outbound connections in the current historical frame
        insLinks.innerHTML = "";
        const activeEdgeSet = new Set(frame.edges);
        for (const edge of Object.values(timeline.catalog.edges)) {
            if (!activeEdgeSet.has(edge.id)) continue;
            if (edge.from !== selectedId && edge.to !== selectedId) continue;
            const neighborId = edge.from === selectedId ? edge.to : edge.from;
            const neighbor = timeline.catalog.components[neighborId];
            if (!neighbor) continue;
            const arrow = edge.from === selectedId ? "→" : "←";
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "link-chip";
            btn.textContent = `${arrow} ${neighbor.shortLabel}`;
            btn.title = edge.label;
            btn.addEventListener("click", () => {
                engine.focusComponent(neighborId);
            });
            insLinks.appendChild(btn);
        }
        if (insLinks.childElementCount === 0) {
            const none = document.createElement("span");
            none.className = "changed-label";
            none.textContent = "NONE AT THIS STEP";
            insLinks.appendChild(none);
        }

        const birthFrame = timeline.frames[spec.firstSeenFrame];
        insJumpBirth.textContent = `INTRODUCED ${birthFrame?.date ?? ""}`;
        insJumpBirth.onclick = () => {
            stopPlayback();
            setFrame(spec.firstSeenFrame);
            engine.focusComponent(spec.id);
        };
        insFocus.onclick = () => {
            engine.focusComponent(spec.id);
        };
    }

    function renderFrameHud(frame: TimelineFrame): void {
        hudVersion.textContent = `v${frame.version}`;
        if (frame.releaseTag) {
            hudRelease.hidden = false;
            hudRelease.textContent = frame.releaseTag;
        } else {
            hudRelease.hidden = true;
        }
        hudEra.textContent =
            frame.era === "merge" ? "MERGE ERA" : "FOUNDATION";
        hudDate.textContent = frame.date;
        hudSha.textContent = frame.shortSha;
        hudCommitTitle.textContent = frame.title;

        const m = frame.metrics;
        const metricItems = [
            ["MIGRATIONS", String(m.migrations)],
            ["QUEUES", String(m.queues)],
            ["WORKERS", `${m.workers}/12`],
            ["ROUTES", String(m.httpRoutes)],
            ["USE CASES", String(m.useCases)],
            ["FILES", String(m.prodFiles)],
        ];
        hudMetrics.innerHTML = metricItems
            .map(
                ([k, v]) =>
                    `<span class="metric-item">${k}<strong>${v}</strong></span>`,
            )
            .join("");

        // Changed component chips for quick inspection
        changedStrip.innerHTML = "";
        const lbl = document.createElement("span");
        lbl.className = "changed-label";
        lbl.textContent = "CHANGED:";
        changedStrip.appendChild(lbl);
        for (const cid of frame.changedIds.slice(0, 6)) {
            const spec = timeline.catalog.components[cid];
            if (!spec) continue;
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "changed-chip";
            chip.style.borderColor = spec.color;
            chip.style.color = spec.color;
            chip.textContent = spec.shortLabel;
            chip.addEventListener("click", () => {
                engine.focusComponent(cid);
            });
            changedStrip.appendChild(chip);
        }

        frameCounter.textContent = `STEP ${frame.index + 1} / ${timeline.frames.length}`;
        slider.value = String(frame.index);

        for (const mItem of msButtons) {
            mItem.btn.classList.toggle(
                "is-current",
                mItem.frameIndex === frame.index,
            );
            mItem.btn.classList.toggle(
                "is-passed",
                mItem.frameIndex < frame.index,
            );
        }
    }

    function setFrame(nextIdx: number, immediate = false): void {
        frameIdx = Math.max(
            0,
            Math.min(timeline.frames.length - 1, Math.round(nextIdx)),
        );
        const frame = currentFrame();
        engine.applyFrame(frame, immediate);
        renderFrameHud(frame);
        renderInspector();
    }

    function stopPlayback(): void {
        playing = false;
        if (playTimer !== null) {
            window.clearInterval(playTimer);
            playTimer = null;
        }
        btnPlay.textContent = "PLAY";
        btnPlay.classList.remove("is-active");
    }

    function startPlayback(): void {
        if (frameIdx >= timeline.frames.length - 1) {
            setFrame(0);
        }
        playing = true;
        btnPlay.textContent = "PAUSE";
        btnPlay.classList.add("is-active");
        const intervalMs = Math.max(90, Math.round(BASE_STEP_MS / SPEEDS[speedIdx]));
        if (playTimer !== null) window.clearInterval(playTimer);
        playTimer = window.setInterval(() => {
            if (frameIdx >= timeline.frames.length - 1) {
                stopPlayback();
                return;
            }
            setFrame(frameIdx + 1);
        }, intervalMs);
    }

    // Wire UI controls
    btnPlay.addEventListener("click", () => {
        if (playing) stopPlayback();
        else startPlayback();
    });
    btnPrev.addEventListener("click", () => {
        stopPlayback();
        setFrame(frameIdx - 1);
    });
    btnNext.addEventListener("click", () => {
        stopPlayback();
        setFrame(frameIdx + 1);
    });
    btnSpeed.addEventListener("click", () => {
        speedIdx = (speedIdx + 1) % SPEEDS.length;
        btnSpeed.textContent = `SPEED: ${SPEEDS[speedIdx]}×`;
        if (playing) startPlayback();
    });
    btnGenesis.addEventListener("click", () => {
        stopPlayback();
        setFrame(0);
    });
    btnNow.addEventListener("click", () => {
        stopPlayback();
        setFrame(timeline.frames.length - 1);
    });
    slider.addEventListener("input", () => {
        stopPlayback();
        setFrame(Number(slider.value));
    });

    btnLabels.addEventListener("click", () => {
        labelModeIdx = (labelModeIdx + 1) % LABEL_MODES.length;
        const mode = LABEL_MODES[labelModeIdx];
        engine.setLabelMode(mode);
        btnLabels.textContent = `LABELS: ${mode.toUpperCase()}`;
        btnLabels.classList.toggle("is-active", mode === "all");
    });
    btnFlow.addEventListener("click", () => {
        flowEnabled = !flowEnabled;
        engine.setFlowEnabled(flowEnabled);
        btnFlow.classList.toggle("is-active", flowEnabled);
    });
    btnBloom.addEventListener("click", () => {
        bloomEnabled = !bloomEnabled;
        engine.setBloomEnabled(bloomEnabled);
        btnBloom.classList.toggle("is-active", bloomEnabled);
    });
    btnOrbit.addEventListener("click", () => {
        orbitEnabled = !orbitEnabled;
        engine.setAutoOrbit(orbitEnabled);
        btnOrbit.classList.toggle("is-active", orbitEnabled);
    });
    insClose.addEventListener("click", () => {
        engine.setSelected(null);
    });

    // Keyboard shortcuts: Space play/pause, Left/Right step, Escape close inspector, L cycle labels
    window.addEventListener("keydown", (e) => {
        if (
            e.target instanceof HTMLInputElement &&
            e.target.type !== "range"
        ) {
            return;
        }
        if (e.code === "Space") {
            e.preventDefault();
            if (playing) stopPlayback();
            else startPlayback();
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            stopPlayback();
            setFrame(frameIdx - 1);
        } else if (e.key === "ArrowRight") {
            e.preventDefault();
            stopPlayback();
            setFrame(frameIdx + 1);
        } else if (e.key === "Escape") {
            engine.setSelected(null);
        } else if (e.key === "l" || e.key === "L") {
            btnLabels.click();
        }
    });

    // Expose clean test/debug surface
    window.__ARTGOD_STUDIO__ = {
        setFrame(idx: number, immediate = false) {
            stopPlayback();
            setFrame(idx, immediate);
        },
        getFrame: () => frameIdx,
        selectComponent(id: string | null) {
            if (id) engine.focusComponent(id);
            else engine.setSelected(null);
        },
        setLabelMode(mode: LabelMode) {
            const idx = LABEL_MODES.indexOf(mode);
            if (idx >= 0) {
                labelModeIdx = idx;
                engine.setLabelMode(mode);
                btnLabels.textContent = `LABELS: ${mode.toUpperCase()}`;
                btnLabels.classList.toggle("is-active", mode === "all");
            }
        },
        flyToPreset(presetId: string, immediate = false) {
            engine.flyToPreset(presetId, immediate);
        },
        getState() {
            const f = currentFrame();
            return {
                frameIndex: frameIdx,
                frameCount: timeline.frames.length,
                date: f.date,
                title: f.title,
                selectedId,
                labelMode: LABEL_MODES[labelModeIdx],
                activeComponentCount: Object.keys(f.components).length,
                activeEdgeCount: f.edges.length,
                camera: engine.getCameraSnapshot(),
            };
        },
    };

    // Initial render
    setFrame(frameIdx);
    loadingEl.hidden = true;
}

void bootstrap();
