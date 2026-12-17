// Types for word-diff.js, a plain JavaScript module shared by the page and the server's tests.
export type Piece = ['=' | '-' | '+', string];
export const MENTION: RegExp;
export const tokens: (s: string) => string[];
export function visible(s: string): string;
export const count: (s: string) => number;
export function diff(a: unknown, b: unknown): { pieces: Piece[]; added: number; removed: number };
