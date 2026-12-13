import { Film, paint, type Draw } from './showcase.tsx';
import './splitfilms.css';

/**
 * Films of particles for the key in two halves: what each kind of key is, on the screen where it is chosen, and
 * what the wallet waits for while a confirmation is asked through the card.
 */
type C = CanvasRenderingContext2D;
const { dot, ring, line, text, tick, box, arc } = paint;

/** A card: a box with rounded intent, a mark and a line of writing. */
const card = (c: C, x: number, y: number, w = 96, h = 60) => (box(c, x, y, w, h, 5), line(c, [x + 12, y + h - 16, x + w - 12, y + h - 16], 4), dot(c, x + 16, y + 16, 6));
/** A phone, upright. */
const phone = (c: C, x: number, y: number, w = 58, h = 108) => (box(c, x, y, w, h, 5), line(c, [x + w / 2 - 8, y + h - 10, x + w / 2 + 8, y + h - 10], 4));
/** The two halves of a ring, pushed apart by `gap`. */
const halves = (c: C, x: number, y: number, r: number, gap: number, width = 7) => (arc(c, x - gap, y, r, 0.25, 0.75, width), arc(c, x + gap, y, r, -0.25, 0.25, width));

/** The two kinds of key as circles: one whole; two halves that close only when the card says so. */
export const KIND_FILM: { whole: readonly Draw[]; split: readonly Draw[] } = {
  whole: [(c) => ring(c, 120, 75, 20, 6), (c) => ring(c, 120, 75, 50, 8), (c) => (ring(c, 120, 75, 50, 8), dot(c, 120, 75, 16))],
  split: [(c) => halves(c, 120, 75, 46, 40, 8), (c) => (halves(c, 120, 75, 46, 22, 8), card(c, 96, 55, 48, 40)), (c) => (ring(c, 120, 75, 50, 8), tick(c, 120, 75, 1.2))],
};

/**
 * What the hand does while the wallet waits, step by step: the notice comes; the card in Wallet and the three
 * dots above it that lead to the card's details; the word to press there.
 */
export const WAIT_FILM: readonly Draw[] = [
  (c) => (phone(c, 78, 8, 84, 136), box(c, 86, 20, 68, 30, 4), dot(c, 96, 35, 5), line(c, [108, 30, 144, 30], 3), line(c, [108, 40, 134, 40], 3)),
  (c) => (line(c, [24, 150, 24, 62, 176, 62, 176, 150], 5), text(c, 'me7', 100, 118, 34), ring(c, 208, 34, 20, 5), dot(c, 198, 34, 3.5), dot(c, 208, 34, 3.5), dot(c, 218, 34, 3.5)),
  (c) => (line(c, [40, 22, 150, 22], 4), line(c, [40, 42, 200, 42], 4), box(c, 40, 68, 160, 50, 5), text(c, 'confirm', 120, 102, 27)),
];

/** One kind of key as a block to choose: the film above, the name and what it takes below. */
export function KindBlock({ frames, title, sub, selected, onPick }: { frames: readonly Draw[]; title: string; sub: string; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" class="kind-block" role="tab" aria-selected={selected} onClick={onPick}>
      <Film frames={frames} className="kind-film" />
      <b>{title}</b>
      <span>{sub}</span>
    </button>
  );
}

/** The film the wallet shows while it waits for the card. */
export function WaitFilm() {
  return <Film frames={WAIT_FILM} className="wait-film" />;
}
