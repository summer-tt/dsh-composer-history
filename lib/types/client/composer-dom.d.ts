/**
 * Contenteditable composer DOM face: the identity, text, and caret helpers
 * the wiring (index.ts) and the interception core (interceptor.ts) share.
 *
 * Only the Lexical contenteditable inside the input scrollport owns recall.
 *
 * Text reads prefer `innerText` (rendered text: `<br>` line breaks count as
 * '\n') and fall back to a deterministic node walk where innerText is
 * unavailable (jsdom). Caret math walks text nodes and `<br>` elements in
 * document order so offsets line up with the text face; the same walk
 * writes carets back, so both faces round-trip in either environment.
 */
/** Editable surface of the Lexical composer. */
export type ComposerElement = HTMLElement;
/**
 * The composer behind an event target, or undefined when the target is not
 * a composer. Matches the contenteditable surface anchored on
 * `[data-composer-input]` inside `[data-input-scroll]`. Other targets such as
 * textareas, inert `[data-composer-input]` surfaces
 * (contenteditable="false", the no-session workspace-trigger state),
 * contenteditable elements without the anchor, and targets without the
 * scrollport ancestor pass through.
 * @param target - the keyboard/input event target.
 * @returns the composer element, or undefined.
 */
export declare function composerOf(target: EventTarget | null): ComposerElement | undefined;
/**
 * The draft text of a composer surface.
 * @param composer - the composer element.
 * @returns the rendered contenteditable text.
 */
export declare function composerText(composer: ComposerElement): string;
/**
 * The collapsed caret offset into the composer text, or undefined when no
 * collapsed caret sits inside the composer (no selection, a non-collapsed
 * selection, or a caret owned by another element — all pass-through cases).
 * @param composer - the composer element.
 * @returns the character offset, or undefined.
 */
export declare function composerCaret(composer: ComposerElement): number | undefined;
/**
 * Place a collapsed caret at a character offset into the composer text.
 * Offsets clamp to the text bounds; the walk mirrors {@link composerCaret},
 * so a written caret reads back as the same offset.
 * @param composer - the composer element.
 * @param offset - the character offset (clamped).
 */
export declare function setComposerCaret(composer: ComposerElement, offset: number): void;
//# sourceMappingURL=composer-dom.d.ts.map