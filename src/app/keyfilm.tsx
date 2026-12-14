import { useEffect, useRef } from 'preact/hooks';

/**
 * The two kinds of key as a film that never jumps from slide to slide: a key made of particles. The whole key
 * is one piece that turns as in a lock. The key in two halves is the same key cut across its shaft: the halves
 * keep apart, a card appears, they close into one key, it turns, and they part again. Every particle has a
 * place on the key, and the place moves.
 *
 * A film plays only while it is told to (the kind it shows is the one picked). Otherwise it rests on its first
 * moment: the whole key whole, the other in its two halves.
 */

// The field every film is laid out on, as in showcase.tsx.
const W = 240;
const H = 150;
const COUNT = 2400;
/** A round of the film, in seconds. */
const ROUND = 8;

/** A stretch of the key's outline: its length, and the point a given way along it (the key lies flat, its bow to the left). */
interface Piece {
  len: number;
  at: (s: number) => [number, number];
  /** How far a particle may stand off the line: the bow is drawn thicker than the shaft. */
  wide: number;
}
const BOW: Piece = { len: 2 * Math.PI * 22, at: (s) => [-45 + 22 * Math.cos(s / 22), 22 * Math.sin(s / 22)], wide: 3 };
const line = (x1: number, y1: number, x2: number, y2: number, wide = 2): Piece => {
  const len = Math.hypot(x2 - x1, y2 - y1);
  return { len, at: (s) => [x1 + ((x2 - x1) * s) / len, y1 + ((y2 - y1) * s) / len], wide };
};
/** The cut across the shaft: where the key in two halves comes apart. */
const CUT = 8;
// The half with the bow, and the half with the bit. Together they are the whole key.
const HALF_A: readonly Piece[] = [BOW, line(-23, 0, CUT, 0)];
const HALF_B: readonly Piece[] = [line(CUT, 0, 62, 0), line(62, 0, 62, 17), line(46, 0, 46, 13), line(32, 0, 32, 9)];
const lengthOf = (pieces: readonly Piece[]) => pieces.reduce((sum, p) => sum + p.len, 0);
const LEN_A = lengthOf(HALF_A);
const LEN_B = lengthOf(HALF_B);
/** The middle of each half, which it leans and turns about. */
const MID_A = -38;
const MID_B = 36;

const smooth = (a: number, b: number, t: number) => {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
};

/** What a particle is for. */
const enum Role {
  KeyA,
  KeyB,
  Card,
  Dust,
}

/**
 * `stage` is the part of the canvas's width, from its left edge, that the key stands in; the dust fills the whole canvas.
 */
export function KeyFilm({ kind, playing, stage = 1, className }: { kind: 'whole' | 'split'; playing: boolean; stage?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  // When the film was started, by the page's clock; null while it rests.
  const started = useRef<number | null>(null);
  useEffect(() => {
    started.current = playing ? performance.now() : null;
  }, [playing]);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let w = 0;
    let h = 0;
    // How the field lies on the canvas, and the screen's own points: a particle is drawn on whole points of the
    // screen, so that it is a sharp square and not a smear between them.
    let ratio = 1;
    let scale = 1;
    let left = 0;
    let top = 0;
    let dot = 1.25;
    const size = () => {
      ratio = Math.min(3, devicePixelRatio || 1);
      w = canvas.clientWidth;
      h = canvas.clientHeight;
      canvas.width = Math.round(w * ratio);
      canvas.height = Math.round(h * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      scale = Math.min((w * stage) / W, h / H) * 0.98;
      left = (w * stage - W * scale) / 2;
      top = (h - H * scale) / 2;
      dot = Math.max(1, Math.round(1.25 * ratio)) / ratio;
    };
    size();

    // Every particle: its role, its place along its half's outline, how far it stands off the line, and a spot of its own in the dust.
    const keyCount = Math.round(COUNT * 0.6);
    const cardCount = kind === 'split' ? Math.round(COUNT * 0.07) : 0;
    const role = new Uint8Array(COUNT);
    const along = new Float32Array(COUNT);
    const off = new Float32Array(COUNT * 2);
    const dust = new Float32Array(COUNT * 2);
    for (let i = 0; i < COUNT; i++) {
      const inKey = i < keyCount;
      const a = inKey && Math.random() < LEN_A / (LEN_A + LEN_B);
      role[i] = inKey ? (a ? Role.KeyA : Role.KeyB) : i < keyCount + cardCount ? Role.Card : Role.Dust;
      along[i] = Math.random();
      const r = Math.sqrt(Math.random());
      const angle = Math.random() * Math.PI * 2;
      off[i * 2] = r * Math.cos(angle);
      off[i * 2 + 1] = r * Math.sin(angle);
      // A spot anywhere on the canvas, as parts of its width and height.
      dust[i * 2] = Math.random();
      dust[i * 2 + 1] = Math.random();
    }
    // x, y, vx, vy of each particle on the screen; they start as dust.
    const p = new Float32Array(COUNT * 4);
    const place = (x: number, y: number): [number, number] => [left + x * scale, top + y * scale];
    for (let i = 0; i < COUNT; i++) (p[i * 4] = (dust[i * 2] ?? 0) * w), (p[i * 4 + 1] = (dust[i * 2 + 1] ?? 0) * h);

    /** Where particle i belongs at the moment t (seconds into the round), on the field. */
    const out: [number, number] = [0, 0];
    const home: [number, number] = [0, 0];
    /** How much of the particle is to be seen: the card's particles come up and go out where they stand. */
    let shown = 1;
    const aim = (i: number, t: number, clock: number) => {
      // The particle's own spot in the dust, said in the field's units like everything else here.
      const dx = ((dust[i * 2] ?? 0) * w - left) / scale + 5 * Math.sin(clock * 0.31 + i);
      const dy = ((dust[i * 2 + 1] ?? 0) * h - top) / scale + 4 * Math.cos(clock * 0.27 + i * 1.7);
      home[0] = dx;
      home[1] = dy;
      shown = 1;
      const r = role[i];
      // How far apart the halves stand (1: apart, 0: one key), whether the key is turning in the lock, and how much of it is dust.
      const apart = kind === 'split' ? 1 - smooth(3.0, 3.9, t) + smooth(5.9, 6.8, t) : 0;
      const turn = smooth(3.9, 5.3, t) * Math.PI * 2;
      if (r === Role.Dust) return void ((out[0] = dx), (out[1] = dy));
      if (r === Role.Card) {
        // The card that lets the halves close: a small card under the key, with a line of writing.
        const on = smooth(2.0, 2.7, t) - smooth(5.4, 6.0, t);
        const u = along[i] ?? 0;
        let cx: number;
        let cy: number;
        if (u < 0.82) {
          const s = (u / 0.82) * 116;
          [cx, cy] = s < 34 ? [s - 17, -12] : s < 58 ? [17, s - 34 - 12] : s < 92 ? [17 - (s - 58), 12] : [-17, 12 - (s - 92)];
        } else {
          [cx, cy] = [-10 + ((u - 0.82) / 0.18) * 20, 4];
        }
        // It does not fly in from the dust or back into it: it stays where the card is, and only shows or does not.
        out[0] = 120 + cx + (off[i * 2] ?? 0) * 1.2;
        out[1] = 124 + cy + (off[i * 2 + 1] ?? 0) * 1.2;
        shown = on;
        return;
      }
      // A particle of the key: its place on its half's outline.
      const a = r === Role.KeyA;
      const pieces = a ? HALF_A : HALF_B;
      const total = a ? LEN_A : LEN_B;
      let s = (along[i] ?? 0) * total;
      let piece = pieces[0] as Piece;
      for (const next of pieces) {
        piece = next;
        if (s <= next.len) break;
        s -= next.len;
      }
      let [x, y] = piece.at(Math.min(s, piece.len));
      // A piece of the shaft is also where a tooth stands: the junctions are lines too, so nothing more is needed.
      x += (off[i * 2] ?? 0) * piece.wide;
      y += (off[i * 2 + 1] ?? 0) * piece.wide;
      // Apart, each half leans away from the cut and bobs by itself.
      const mid = a ? MID_A : MID_B;
      const side = a ? -1 : 1;
      const lean = side * apart * 0.2;
      const lx = x - mid;
      x = mid + lx * Math.cos(lean) - y * Math.sin(lean) + side * apart * 24;
      y = lx * Math.sin(lean) + y * Math.cos(lean) + side * apart * 5 + apart * 3 * Math.sin(clock * 1.3 + (a ? 0 : 2));
      // Turning in the lock: about the key's long axis.
      y *= Math.cos(turn);
      // The whole key lies a little aslant, and breathes.
      const tilt = -0.3;
      const kx = x * Math.cos(tilt) - y * Math.sin(tilt);
      const ky = x * Math.sin(tilt) + y * Math.cos(tilt) + 2.5 * Math.sin(clock * 0.9);
      out[0] = 122 + kx;
      // The key of two halves stands higher: its card is under it.
      out[1] = (kind === 'split' ? 60 : 74) + ky;
    };

    let frame = 0;
    const began = performance.now();
    const step = () => {
      const clock = still ? 0 : performance.now() / 1000;
      // The film's own time: from the moment it was started, round after round; at rest it stands on its first moment.
      const t = still || started.current === null ? 0 : ((performance.now() - started.current) / 1000) % ROUND;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#f4f4f4';
      const fresh = performance.now() - began < 60;
      for (let i = 0; i < COUNT; i++) {
        aim(i, t, clock);
        const [tx, ty] = place(out[0], out[1]);
        const o = i * 4;
        if (still) {
          p[o] = tx;
          p[o + 1] = ty;
          p[o + 2] = 0;
          p[o + 3] = 0;
        } else {
          const x = p[o] ?? 0;
          const y = p[o + 1] ?? 0;
          const vx = ((p[o + 2] ?? 0) + (tx - x) * (fresh ? 0.02 : 0.08)) * 0.8;
          const vy = ((p[o + 3] ?? 0) + (ty - y) * (fresh ? 0.02 : 0.08)) * 0.8;
          p[o + 2] = vx;
          p[o + 3] = vy;
          p[o] = x + vx;
          p[o + 1] = y + vy;
        }
        // Whatever is dust at the moment is faint; whatever stands in the picture is bright.
        const idle = Math.abs(out[0] - home[0]) < 6 && Math.abs(out[1] - home[1]) < 6;
        if (shown < 0.02) continue;
        ctx.globalAlpha = (idle ? 0.16 + (i % 5) * 0.05 : 0.62 + (i % 7) * 0.06) * shown;
        ctx.fillRect(Math.round((p[o] ?? 0) * ratio) / ratio, Math.round((p[o + 1] ?? 0) * ratio) / ratio, dot, dot);
      }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    addEventListener('resize', size);
    return () => {
      cancelAnimationFrame(frame);
      removeEventListener('resize', size);
    };
  }, [kind]);

  return <canvas ref={ref} class={className} aria-hidden="true" />;
}
