/**
 * Conservative secret-shape detection for the composer-history automatic
 * stores. It errs toward skipping persistence of a candidate entry rather
 * than writing a credential to plaintext localStorage. Users who need to
 * persist such text can opt in with Config.persistSensitive.
 * @module dsh-composer-history/client/sensitive
 */
/**
 * Whether a text looks like it contains a credential that should not be
 * written to automatic plaintext storage by default.
 * @param text - candidate prompt/history text.
 * @returns true when any high-confidence credential shape matches.
 */
export declare function isSensitiveText(text: string): boolean;
//# sourceMappingURL=sensitive.d.ts.map