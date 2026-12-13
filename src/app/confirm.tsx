import { useEffect, useState } from 'preact/hooks';
import { splitAuth } from '../core/split.ts';
import { hex, openSession, sealSession } from './confirm-note.ts';
import { secureRandomBytes, wipe } from '../core/index.ts';
import { askSplit, cancelSplit, carrySplit, confirmSplit, peekSplit, SplitError, takeSplit, type Asked, type Peeked } from '../net/split.ts';
import type { Dict } from './i18n.ts';
import { dropKey, holdsKey, putKey, setKeyAsker, type Wallet } from './wallet.ts';
import './confirm.css';

/**
 * Confirming through the card in Apple Wallet, for a wallet whose key is kept in two halves.
 *
 * Before anything is signed the wallet asks me7's service for the other half. The service puts a link on the
 * card; the owner opens the card, follows the link and presses the button on the page it leads to; only then
 * does the service give the half, once. The key is put together in this page, the operation that was waiting
 * goes on, and a few minutes later the key is taken apart again.
 *
 * The page the link opens is this same site. It is shown what is being confirmed by a note the asking page left
 * in this browser; in another browser there is no note, and the two are matched by four digits.
 *
 * A phone may open the link in the very tab that asked, loading it anew, and then the asking page and its
 * session are gone. For that the note also holds the session itself (this page's half, the view, the password
 * check), sealed with a key made for this one asking. The key is left with the service and comes back only to
 * the card's page, together with the other half; with both, that page opens the wallet again, already
 * confirmed, and the owner carries on there. The note is of no use without the key, and the key is of no use
 * without the note, which never leaves this browser.
 */
const DRAFT = 'me7.confirm.draft';
/** How long the key stays whole after a confirmation: long enough for an operation of several steps, no longer. */
const KEPT_MS = 5 * 60_000;
/** How long a confirmation is waited for. The service keeps an asking for ten minutes. */
const WAIT_MS = 9.5 * 60_000;

interface Draft {
  rid: string;
  what: string;
  at: number;
  /** The session, sealed: nonce and ciphertext as hex. Empty when it could not be made. */
  sealed: string;
}
function readDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as Partial<Draft> | null;
    if (!d || typeof d.rid !== 'string' || typeof d.what !== 'string' || typeof d.at !== 'number') return null;
    // A note outlives its asking only by accident (the page was closed): an old one is thrown away unread.
    if (Date.now() - d.at > 15 * 60_000) return (localStorage.removeItem(DRAFT), null);
    return { rid: d.rid, what: d.what, at: d.at, sealed: typeof d.sealed === 'string' ? d.sealed : '' };
  } catch {
    return null;
  }
}

/** Pages of this site in this browser speak here: the card's page asks whether the page that asked is still alive. */
const channel = (): BroadcastChannel | null => {
  try {
    return typeof BroadcastChannel === 'function' ? new BroadcastChannel('me7.confirm') : null;
  } catch {
    return null;
  }
};
/** Whether a page that waits for this asking answers within a moment. */
function askerAlive(rid: string): Promise<boolean> {
  const c = channel();
  if (!c) return Promise.resolve(false);
  return new Promise((resolve) => {
    const end = (alive: boolean) => (c.close(), resolve(alive));
    c.onmessage = (e: MessageEvent) => {
      if ((e.data as { alive?: string } | null)?.alive === rid) end(true);
    };
    c.postMessage({ who: rid });
    setTimeout(() => end(false), 700);
  });
}
function writeDraft(draft: Draft | null): void {
  try {
    if (draft) localStorage.setItem(DRAFT, JSON.stringify(draft));
    else localStorage.removeItem(DRAFT);
  } catch {
    /* no storage: the card's page shows the digits alone */
  }
}

/** What the card's link carries, when the page was opened by it: #confirm= and thirty-two hex digits. */
export const readConfirmHash = (hash: string): string | null => /^#confirm=([0-9a-f]{32})$/.exec(hash)?.[1] ?? null;

interface Pending {
  wallet: Wallet;
  kind: 'pay' | 'other';
  what: string;
  done: (ok: boolean) => void;
}
let pending: Pending | null = null;
let show: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The asking this page is waiting on right now, by the name the service gave it. */
let waitingFor = '';
/** A confirmation already given and not yet used: the session was carried on by the card's page, and the next thing signed is the one it confirmed. */
let granted: { wallet: Wallet; until: number } | null = null;

/** Whether this page is waiting for the asking the card's link is about: then the link was opened here, without the page being loaded anew. */
export const waitsFor = (rid: string): boolean => rid !== '' && waitingFor === rid;

/**
 * Called before anything is signed. A wallet that holds its whole key passes at once. One whose key is in two
 * halves waits here for the card: true when the key has been put together, false when the owner called it off
 * or no confirmation came, and then nothing may be signed. `what` is shown on the card's page in this browser.
 */
export function cardConfirm(wallet: Wallet, kind: 'pay' | 'other' = 'pay', what = ''): Promise<boolean> {
  if (!wallet.split) return Promise.resolve(holdsKey(wallet));
  if (granted && granted.wallet === wallet && Date.now() < granted.until && holdsKey(wallet)) {
    granted = null;
    return Promise.resolve(true);
  }
  granted = null;
  if (pending || !show) return Promise.resolve(false);
  return new Promise((done) => {
    pending = { wallet, kind, what, done };
    show?.();
  });
}

/** The key is whole: it is taken apart again after a while, and at once when the session ends. */
function keepFor(wallet: Wallet): void {
  clearTimeout(timer);
  timer = setTimeout(() => dropKey(wallet), KEPT_MS);
}

type Fault = 'noCard' | 'limit' | 'down' | 'clock' | 'timeout' | 'wrongHalf';
const faultOf = (e: unknown): Fault => (e instanceof SplitError ? (e.fault === 'no-card' || e.fault === 'unknown' ? 'noCard' : e.fault === 'limit' ? 'limit' : e.fault === 'clock' ? 'clock' : 'down') : 'down');

/** Stands in the page while a split wallet is open, and comes up over it when a confirmation is asked for. */
export function ConfirmHost({ t }: { t: Dict }) {
  const s = t.split;
  const [job, setJob] = useState<Pending | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [fault, setFault] = useState<Fault | null>(null);
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    show = () => setJob(pending);
    setKeyAsker({ ask: (wallet) => cardConfirm(wallet), refused: s.refused });
    return () => {
      setKeyAsker(null);
      show = null;
      clearTimeout(timer);
      pending?.done(false);
      pending = null;
    };
  }, []);

  const end = (ok: boolean) => {
    const j = pending;
    pending = null;
    writeDraft(null);
    setJob(null);
    setAsked(null);
    setFault(null);
    j?.done(ok);
  };

  useEffect(() => {
    if (!job?.wallet.split) return;
    let live = true;
    const auth = splitAuth(job.wallet.split.half);
    const started = Date.now();
    setSince(started);
    setNow(started);
    const clock = setInterval(() => setNow(Date.now()), 500);
    let rid = '';
    // The card's page asks whether this page is still here: it is, as long as it answers.
    const c = channel();
    if (c) {
      c.onmessage = (e: MessageEvent) => {
        const who = (e.data as { who?: string } | null)?.who;
        if (who && who === rid) c.postMessage({ alive: rid });
      };
    }
    void (async () => {
      try {
        const box = secureRandomBytes(32);
        const sealed = await sealSession(job.wallet, box).catch(() => '');
        const made = await askSplit(auth, job.kind, sealed ? hex(box) : '');
        wipe(box);
        if (!live) return void cancelSplit(auth, made.rid).catch(() => undefined);
        rid = made.rid;
        waitingFor = rid;
        writeDraft({ rid, what: job.what, at: started, sealed });
        setAsked(made);
        for (;;) {
          await new Promise((r) => setTimeout(r, 1500));
          if (!live) return;
          if (Date.now() - started > WAIT_MS) throw new SplitError('unknown');
          // The service not answering for a moment is no reason to give up: the asking stands.
          const half = await takeSplit(auth, rid).catch((e: unknown) => {
            if (e instanceof SplitError && e.fault === 'down') return null;
            throw e;
          });
          if (!live) return;
          if (!half) continue;
          const ok = putKey(job.wallet, half);
          wipe(half);
          if (!ok) return setFault('wrongHalf');
          keepFor(job.wallet);
          return end(true);
        }
      } catch (e) {
        if (live) setFault(rid && e instanceof SplitError && e.fault === 'unknown' ? 'timeout' : faultOf(e));
      }
    })();
    return () => {
      live = false;
      clearInterval(clock);
      c?.close();
      if (waitingFor === rid) waitingFor = '';
      if (rid) void cancelSplit(auth, rid).catch(() => undefined);
      wipe(auth.key);
    };
  }, [job]);

  if (!job) return null;
  return (
    <div class="confirm-veil" role="dialog" aria-modal="true" aria-label={s.waitTitle}>
      <section class="panel confirm-box">
        <h2 class="title">{s.waitTitle}</h2>
        {fault ? (
          <p class="alert">{s[fault]}</p>
        ) : (
          <>
            <div class="confirm-card" aria-hidden="true">
              <span class="confirm-card-mark">me7</span>
              <span class="confirm-card-line" />
              <span class="confirm-card-link">{s.cardWord}</span>
            </div>
            <p class="lead">{s.waitLead}</p>
            {asked ? (
              <>
                <p class="confirm-code">
                  <span>{s.code}</span>
                  <b>{asked.code}</b>
                </p>
                <p class="note">{s.codeNote}</p>
                <p class="note" role="status">
                  {s.waiting.replace('{s}', String(Math.max(0, Math.round((now - since) / 1000))))}
                </p>
                <p class="note">{s.waitHint}</p>
              </>
            ) : (
              <p class="note" role="status">
                {s.asking}
              </p>
            )}
          </>
        )}
        <button class="btn btn--wide" onClick={() => end(false)}>
          {fault ? s.close : s.cancel}
        </button>
      </section>
    </div>
  );
}

const clockOf = (unix: number) => new Date(unix * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/**
 * The page the card's link opens. `onCarry` is given the wallet when this page had to open it again by itself:
 * the page that asked was gone, and the note it left held the session.
 */
export function ConfirmPage({ t, nonce, onLeave, onCarry }: { t: Dict; nonce: string; onLeave: () => void; onCarry: (wallet: Wallet) => void }) {
  const s = t.split;
  const [draft] = useState(readDraft);
  const [seen, setSeen] = useState<Peeked | null>(null);
  const [state, setState] = useState<'reading' | 'ask' | 'busy' | 'done' | 'late' | 'down'>('reading');

  useEffect(() => {
    let live = true;
    void peekSplit(nonce).then(
      (p) => live && (setSeen(p), setState(p.answered ? 'late' : 'ask')),
      (e: unknown) => live && setState(e instanceof SplitError && e.fault === 'unknown' ? 'late' : 'down'),
    );
    return () => void (live = false);
  }, [nonce]);

  async function yes() {
    setState('busy');
    try {
      const note = seen && draft && draft.rid === seen.rid ? draft : null;
      // The page that asked is this very page, or another one still open: it takes the half itself and carries on.
      if (!note || !note.sealed || waitsFor(note.rid) || (await askerAlive(note.rid))) {
        await confirmSplit(nonce);
        // Opened over the very page that waits: it steps aside, and the wallet goes on by itself.
        if (note && waitsFor(note.rid)) return onLeave();
        return setState('done');
      }
      // It is gone: this page opens the wallet again from the note, with the confirmation already given.
      const got = await carrySplit(nonce);
      const wallet = await openSession(note.sealed, got.box, got.half);
      wipe(got.half, got.box);
      writeDraft(null);
      if (!wallet) return setState('down');
      granted = { wallet, until: Date.now() + KEPT_MS };
      keepFor(wallet);
      onCarry(wallet);
    } catch (e) {
      setState(e instanceof SplitError && e.fault === 'unknown' ? 'late' : 'down');
    }
  }

  const mine = seen !== null && draft !== null && draft.rid === seen.rid;
  return (
    <section class="panel">
      <h2 class="title">{s.pageTitle}</h2>
      {state === 'reading' && <p class="note">{s.reading}</p>}
      {seen && state !== 'late' && (
        <>
          <p class="lead">{seen.kind === 'pay' ? s.pagePay : s.pageOther}</p>
          <ul class="plain-list">
            {mine && draft.what && (
              <li>
                {s.pageWhat}: <b>{draft.what}</b>
              </li>
            )}
            <li>
              {s.pageAsked}: {clockOf(seen.asked)}
            </li>
          </ul>
          <p class="confirm-code">
            <span>{s.code}</span>
            <b>{seen.code}</b>
          </p>
          <p class="note">{mine ? s.pageCompare : s.pageUnseen}</p>
        </>
      )}
      {state === 'ask' && (
        <>
          <button class="btn btn--accent btn--wide" onClick={() => void yes()}>
            {s.yes}
          </button>
          <p class="note">{s.notMe}</p>
        </>
      )}
      {state === 'busy' && <p class="note">{s.sending}</p>}
      {state === 'done' && <p class="good">{s.done}</p>}
      {state === 'late' && <p class="alert">{s.late}</p>}
      {state === 'down' && <p class="alert">{s.down}</p>}
      <button class="btn btn--wide" onClick={onLeave}>
        {s.close}
      </button>
    </section>
  );
}
