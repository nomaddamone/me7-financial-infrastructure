import { useEffect, useState } from 'preact/hooks';
import { splitAuth } from '../core/split.ts';
import { wipe } from '../core/index.ts';
import { askSplit, cancelSplit, confirmSplit, peekSplit, SplitError, takeSplit, type Asked, type Peeked } from '../net/split.ts';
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
 * The page the link opens is this same site. On the phone that asked it comes up over the wallet's own page,
 * which stays as it was: once the button is pressed it steps aside and the wallet goes on. In another tab or on
 * another device it says to go back to the wallet. It is shown what is being confirmed by a note the asking
 * page left in this browser; in another browser there is no note, and the two are matched by four digits.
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
}
function readDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as Partial<Draft> | null;
    return d && typeof d.rid === 'string' && typeof d.what === 'string' && typeof d.at === 'number' ? { rid: d.rid, what: d.what, at: d.at } : null;
  } catch {
    return null;
  }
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

/**
 * Called before anything is signed. A wallet that holds its whole key passes at once. One whose key is in two
 * halves waits here for the card: true when the key has been put together, false when the owner called it off
 * or no confirmation came, and then nothing may be signed. `what` is shown on the card's page in this browser.
 */
export function cardConfirm(wallet: Wallet, kind: 'pay' | 'other' = 'pay', what = ''): Promise<boolean> {
  if (!wallet.split) return Promise.resolve(holdsKey(wallet));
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
    void (async () => {
      try {
        const made = await askSplit(auth, job.kind);
        if (!live) return void cancelSplit(auth, made.rid).catch(() => undefined);
        rid = made.rid;
        waitingFor = rid;
        writeDraft({ rid, what: job.what, at: started });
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

/** The page the card's link opens. */
export function ConfirmPage({ t, nonce, onLeave }: { t: Dict; nonce: string; onLeave: () => void }) {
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
      await confirmSplit(nonce);
      // Opened over the very page that waits for this asking: it steps aside, and the wallet goes on by itself.
      if (seen && waitingFor === seen.rid) return onLeave();
      setState('done');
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
