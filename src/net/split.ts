import { signSplit, type SplitAuth } from '../core/split.ts';
import { GASLESS } from './endpoints.ts';

/**
 * The other half of a key kept in two halves, as the wallet asks me7's service for it (see src/core/split.ts
 * and server/split-service.ts). Every request but the two made by the card's page is signed with the key that
 * comes from this page's half.
 */
export type SplitFault = 'down' | 'limit' | 'unknown' | 'no-card' | 'locked' | 'wrong' | 'taken' | 'clock';
export class SplitError extends Error {
  constructor(
    readonly fault: SplitFault,
    /** Tries left for 'wrong', seconds left for 'locked'. */
    readonly left = 0,
  ) {
    super(fault);
  }
}

let last = 0;
/** A moment later than the last one used: the service takes a wallet's requests only in order. */
const moment = () => (last = Math.max(Date.now(), last + 1));

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  let answer: Record<string, unknown> | null = null;
  try {
    const res = await fetch(`${GASLESS.path}/pass/split${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal });
    answer = (await res.json()) as Record<string, unknown> | null;
  } catch {
    throw new SplitError('down');
  } finally {
    clearTimeout(timer);
  }
  if (answer?.ok === true) return answer;
  const e = answer?.error;
  // A signed request refused as malformed is one whose time the service would not take: the device's clock is off.
  if (e === 'bad-request') throw new SplitError('clock');
  if (e === 'limit' || e === 'full') throw new SplitError('limit');
  if (e === 'unknown' || e === 'no-card' || e === 'locked' || e === 'wrong' || e === 'taken') throw new SplitError(e, typeof answer?.left === 'number' ? answer.left : 0);
  throw new SplitError('down');
}

/** A signed request. The fields are signed in the order given; the public key rides along so that a half the service never kept is answered as such. */
function signed(auth: SplitAuth, action: string, fields: Record<string, string> = {}): Promise<Record<string, unknown>> {
  const at = moment();
  return post(`/${action}`, { id: auth.id, at, publicKey: auth.publicKey, ...fields, sig: signSplit(auth, action, at, Object.values(fields)) });
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Leave the other half with the service and name the card that will confirm for it. */
export async function makeSplit(auth: SplitAuth, half: Uint8Array, card: { serial: string; token: string }, wordsProof: string): Promise<void> {
  const at = moment();
  const fields = [auth.publicKey, hex(half), card.serial, card.token, wordsProof];
  await post('/make', { id: auth.id, at, publicKey: auth.publicKey, half: fields[1], serial: card.serial, token: card.token, words: wordsProof, sig: signSplit(auth, 'make', at, fields) });
}

/** How the half stands: how many phones hold the card that confirms, and for how many seconds the card's words are shut. */
export async function lookSplit(auth: SplitAuth): Promise<{ phones: number; shut: number }> {
  const a = await signed(auth, 'look');
  if (typeof a.phones !== 'number' || typeof a.shut !== 'number') throw new SplitError('down');
  return { phones: a.phones, shut: a.shut };
}

export interface Asked {
  rid: string;
  /** Four digits shown here and on the card's page, to compare. */
  code: string;
  phones: number;
}
/** Ask for a confirmation through the card. */
export async function askSplit(auth: SplitAuth, kind: 'pay' | 'other', box = ''): Promise<Asked> {
  const a = await signed(auth, 'ask', { kind, box });
  if (typeof a.rid !== 'string' || typeof a.code !== 'string' || typeof a.phones !== 'number') throw new SplitError('down');
  return { rid: a.rid, code: a.code, phones: a.phones };
}

/** Come for the half: null while the button on the card's page has not been pressed. */
export async function takeSplit(auth: SplitAuth, rid: string): Promise<Uint8Array | null> {
  const a = await signed(auth, 'take', { rid });
  if (a.waiting === true) return null;
  if (typeof a.half !== 'string' || !/^[0-9a-f]{64}$/.test(a.half)) throw new SplitError('down');
  return Uint8Array.from(a.half.match(/../g) ?? [], (x) => parseInt(x, 16));
}

export const cancelSplit = (auth: SplitAuth, rid: string): Promise<unknown> => signed(auth, 'cancel', { rid });

/** Put another card in the place of the one that confirmed, by the card's words. */
export const recardSplit = (auth: SplitAuth, card: { serial: string; token: string }, wordsProof: string): Promise<unknown> => signed(auth, 'recard', { serial: card.serial, token: card.token, words: wordsProof });

export interface Peeked {
  rid: string;
  code: string;
  kind: 'pay' | 'other';
  /** Unix seconds. */
  asked: number;
  answered: boolean;
}
/** The card's page asks what its link is about. */
export async function peekSplit(nonce: string): Promise<Peeked> {
  const a = await post('/peek', { nonce });
  if (typeof a.rid !== 'string' || typeof a.code !== 'string' || typeof a.asked !== 'number') throw new SplitError('down');
  return { rid: a.rid, code: a.code, kind: a.kind === 'pay' ? 'pay' : 'other', asked: a.asked, answered: a.answered === true };
}
/** The button on the card's page, when the page that asked is still there to carry on. */
export const confirmSplit = (nonce: string): Promise<unknown> => post('/confirm', { nonce });
/** The button on the card's page when it must carry on by itself: the half and the key to the note the asking page left. */
export async function carrySplit(nonce: string): Promise<{ half: Uint8Array; box: Uint8Array }> {
  const a = await post('/confirm', { nonce, carry: true });
  if (typeof a.half !== 'string' || typeof a.box !== 'string' || !/^[0-9a-f]{64}$/.test(a.half) || !/^[0-9a-f]{64}$/.test(a.box)) throw new SplitError('down');
  const bytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
  return { half: bytes(a.half), box: bytes(a.box) };
}
