import { useState } from 'preact/hooks';
import { KeyFilm } from './keyfilm.tsx';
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

/**
 * What the hand does while the wallet waits, step by step: the notice comes; the card in Wallet and the three
 * dots above it that lead to the card's details; the word to press there.
 */
export const WAIT_FILM: readonly Draw[] = [
  (c) => (phone(c, 78, 8, 84, 136), box(c, 86, 20, 68, 30, 4), dot(c, 96, 35, 5), line(c, [108, 30, 144, 30], 3), line(c, [108, 40, 134, 40], 3)),
  (c) => (line(c, [24, 150, 24, 62, 176, 62, 176, 150], 5), text(c, 'me7', 100, 118, 34), ring(c, 208, 34, 20, 5), dot(c, 198, 34, 3.5), dot(c, 208, 34, 3.5), dot(c, 218, 34, 3.5)),
  (c) => (line(c, [40, 22, 150, 22], 4), line(c, [40, 42, 200, 42], 4), box(c, 40, 68, 160, 50, 5), text(c, 'confirm', 120, 102, 27)),
];

type Kind = 'whole' | 'split';
interface KindWords {
  whole: string;
  wholeSub: string;
  split: string;
  splitSub: string;
}

/**
 * The choice between the two kinds of key: two rows, each with its film on the left and its words on the right.
 * Until a row is pressed both films rest. The pressed row's film plays; the other rests.
 */
export function KindChooser({ words, kind, onKind }: { words: KindWords; kind: Kind; onKind: (kind: Kind) => void }) {
  const [played, setPlayed] = useState<Kind | null>(null);
  const kinds: readonly Kind[] = ['whole', 'split'];
  return (
    <div class="kind-blocks" role="tablist">
      {kinds.map((k) => (
        <button type="button" key={k} class="kind-block" role="tab" aria-selected={kind === k} onClick={() => (setPlayed(k), onKind(k))}>
          <KeyFilm kind={k} playing={played === k} stage={0.58} className="kind-film" />
          <span class="kind-words">
            <b>{k === 'whole' ? words.whole : words.split}</b>
            <span>{k === 'whole' ? words.wholeSub : words.splitSub}</span>
          </span>
        </button>
      ))}
    </div>
  );
}

/** The film the wallet shows while it waits for the card. */
export function WaitFilm() {
  return <Film frames={WAIT_FILM} className="wait-film" />;
}
