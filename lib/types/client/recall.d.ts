/**
 * Pure composer-history state machine: draft recall over the current
 * session's user messages, plus the history extraction, the interception
 * gates, and the logical edge predicates. Zero DOM, zero cordis — every
 * dependency arrives through method arguments, so the whole behavior matrix
 * is unit-testable without a browser.
 *
 * State:
 * - IDLE: not browsing; the composer behaves normally.
 * - BROWSING { index, savedDraft, savedCaret, history }: index points into
 *   the history array (newest last); savedDraft/savedCaret are the draft and
 *   caret stashed when browsing started. Returning to the newest entry (or
 *   Escape) restores exactly that pair, so a half-typed draft survives the
 *   detour instead of being cleared like a plain terminal recall.
 */
/** How a non-empty draft interacts with the first recall. */
export type RecallMode = 'save' | 'gate';
/** Which edge predicate picks the takeover boundary. */
export type EdgeMode = 'logical' | 'visual';
/** Tunables the machine honors; the plugin Config resolves into this shape. */
export interface RecallOptions {
    /** 'save': a non-empty draft is stashed before the first recall; 'gate': only an empty draft recalls. */
    readonly recallWithDraft: RecallMode;
    /** Escape while browsing restores the stashed draft. */
    readonly restoreOnEscape: boolean;
    /** 'logical' reasons over '\n' characters; 'visual' over measured wrapped lines. */
    readonly edgeMode: EdgeMode;
    /** Ctrl+ArrowUp/Down behaves like the bare arrow. */
    readonly enableCtrlAlias: boolean;
    /** Returning to the newest entry / Escape restores the stashed caret too. */
    readonly restoreCaret: boolean;
}
/** Projected view of one conversation node (the wiring layer maps the runtime snapshot). */
export interface HistoryNodeView {
    readonly kind: string;
    /** Text block payloads in source order. */
    readonly texts: readonly string[];
}
/** Extraction tunables: which node kinds to read and how many entries to keep. */
export interface HistoryExtractOptions {
    /** Node kinds admitted into the history (default ['user']). */
    readonly kinds: readonly string[];
    /** Maximum entries kept, newest last; 0 means unlimited. */
    readonly max: number;
}
/** Node kind of the harness's sliding-context checkpoint markers. */
export declare const COMPACTION_KIND = "compaction";
/**
 * Effective kinds for recall/search: the configured kinds plus the
 * compaction kind when compaction summaries are admitted. Returns the
 * configured list untouched when it already contains the compaction kind
 * (no duplicates) or when summaries are disabled.
 * @param includeKinds - configured node kinds.
 * @param includeCompactionSummaries - whether `[compacted]` summary entries join the history.
 * @returns the kinds one extraction should admit.
 */
export declare function effectiveKinds(includeKinds: readonly string[], includeCompactionSummaries: boolean): readonly string[];
/**
 * Extract the recall history from a session's nodes in time order (newest
 * last): admitted node kinds only, text blocks joined per node, blank
 * entries dropped, adjacent duplicates merged, bounded to `max` newest
 * entries. One entry per submitted message.
 * @param nodes - projected conversation nodes in seq order.
 * @param options - partial extraction tunables; defaults read user nodes
 *   unbounded (the historical behavior).
 * @returns non-blank entries, oldest first.
 */
export declare function extractHistory(nodes: readonly HistoryNodeView[], options?: Partial<HistoryExtractOptions>): string[];
/**
 * Compose the recall order from supplemental entries (persisted history,
 * other sessions) followed by the current session's entries. Supplemental
 * texts already present in the current session are dropped (the newest
 * occurrence wins), kept supplementals are adjacent-deduplicated, and the
 * current-session list is appended untouched — its internal dedupe already
 * happened at extraction.
 * @param supplemental - extra entries in oldest-first order.
 * @param current - current-session entries in oldest-first order.
 * @returns the merged history, newest last.
 */
export declare function composeHistory(supplemental: readonly string[], current: readonly string[]): string[];
/** Machine state; 'browsing' carries the snapshot the restore path needs. */
export type RecallState = {
    readonly kind: 'idle';
} | {
    readonly kind: 'browsing';
    readonly index: number;
    readonly savedDraft: string;
    readonly savedCaret: number;
    readonly history: readonly string[];
};
/**
 * What the caller must do after a key.
 * - pass: leave the event alone (zero side effects).
 * - hold: intercept without any mutation (at the oldest entry).
 * - fill: write the entry into the draft, then move the caret to its end.
 * - restore: write the stashed draft back; caret present exactly when
 *   restoreCaret is on and the stashed caret should be re-applied.
 * - openSearch: open the reverse-search overlay for the merged history
 *   (browsing already ended; the event is consumed).
 */
export type RecallEffect = {
    readonly kind: 'pass';
} | {
    readonly kind: 'hold';
} | {
    readonly kind: 'fill';
    readonly text: string;
} | {
    readonly kind: 'restore';
    readonly text: string;
    readonly caret?: number;
} | {
    readonly kind: 'openSearch';
    readonly history: readonly string[];
};
/** Everything one intercepted key press can depend on (resolved by the caller). */
export interface RecallKeyFrame {
    readonly key: 'up' | 'down' | 'escape';
    readonly ctrlKey: boolean;
    readonly altKey: boolean;
    readonly metaKey: boolean;
    readonly shiftKey: boolean;
    readonly isComposing: boolean;
    readonly hasSelection: boolean;
    /** Input machine phase; only 'plain' admits interception. */
    readonly phase: string;
    /** A picker that owns the arrow keys is open (slash menu / command popup). */
    readonly menuOpen: boolean;
    readonly draft: string;
    readonly caret: number;
    /** Fresh extraction for this session at key time (newest last). */
    readonly history: readonly string[];
    /** Precomputed edge verdicts for the caret (logical or visual, per config). */
    readonly upEdge: boolean;
    readonly downEdge: boolean;
}
/**
 * Whether a live trigger token ('/' or '@' at a word boundary) sits at the
 * caret — the menu-open fallback when the inputTriggers service is missing.
 * Mirrors the slash pipeline's boundary rules: a trigger opens at
 * start-of-draft, after whitespace, or after punctuation; '/' additionally
 * stays dead directly after '/' and after a scheme separator (`https:/…`).
 * @param draft - composer draft text.
 * @param caret - caret offset into `draft`.
 */
export declare function hasActiveTriggerToken(draft: string, caret: number): boolean;
/** Logical ↑ edge: the caret sits on the first line (or the draft has one line). */
export declare function upAtLogicalEdge(draft: string, caret: number): boolean;
/** Logical ↓ edge: the caret sits on the last line. */
export declare function downAtLogicalEdge(draft: string, caret: number): boolean;
/**
 * Logical-mode verdict for a draft that has no hard newline but is rendered
 * as several visual rows (soft wrap). The plain logical predicates call a
 * one-line draft an edge everywhere, which is correct only when the whole
 * draft is one visual row; when it wraps, ↑/↓ must move the caret inside the
 * draft and only recall history at the absolute boundaries.
 * @param draft - the composer text.
 * @param caret - the caret offset.
 * @param wrapped - whether the single-line draft occupies more than one visual row.
 * @returns the up/down edge verdicts.
 */
export declare function logicalEdgeVerdict(draft: string, caret: number, wrapped: boolean): {
    upEdge: boolean;
    downEdge: boolean;
};
/**
 * The draft-recall machine. All mutation stays inside; every method is a
 * pure function of its arguments plus the internal state.
 */
export declare class DraftRecall {
    private readonly options;
    private state;
    /** @param options - resolved tunables (the plugin Config output). */
    constructor(options: RecallOptions);
    /** Current state (tests and diagnostics). */
    stateOf(): RecallState;
    /** Leave browsing without touching the draft (session switch, teardown). */
    reset(): void;
    /**
     * User edit guard: when browsing and the draft diverged from the browsed
     * entry, the edit becomes the new draft and browsing ends. Called on every
     * composer input event with the live DOM value (which already carries the
     * edit at capture time).
     * @param draft - the composer's current value.
     */
    noteDraftChange(draft: string): void;
    /**
     * ↑: in IDLE the first recall stashes {draft, caret} and fills the newest
     * entry (gated by recallWithDraft); while browsing an eligible ↑ walks one
     * entry older, stopping at index 0 with a hold.
     * @param frame - key facts plus the fresh history extraction.
     * @returns the effect to apply.
     */
    up(frame: RecallKeyFrame): RecallEffect;
    /**
     * ↓: IDLE always passes (plain caret movement). While browsing an eligible
     * ↓ walks one entry newer; at the newest entry it restores the stashed
     * draft (and caret, when restoreCaret) and returns to IDLE.
     * @param frame - key facts plus the fresh history extraction.
     * @returns the effect to apply.
     */
    down(frame: RecallKeyFrame): RecallEffect;
    /**
     * Esc: while browsing and restoreOnEscape is on, restore the stashed draft
     * (and caret) and return to IDLE, consuming the key. Every other Esc —
     * including while the menu or a popup owns it — passes untouched.
     * @param frame - key facts.
     * @returns the effect to apply.
     */
    escape(frame: RecallKeyFrame): RecallEffect;
}
//# sourceMappingURL=recall.d.ts.map