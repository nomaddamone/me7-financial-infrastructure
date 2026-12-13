import { useEffect, useState } from 'preact/hooks';
import { splitAuth } from '../core/split.ts';
import { wipe } from '../core/index.ts';
import { askSplit, cancelSplit, confirmSplit, peekSplit, SplitError, takeSplit, type Asked, type Peeked } from '../net/split.ts';
import type { Dict } from './i18n.ts';
import { dropKey, holdsKey, putKey, setKeyAsker, type Wallet } from './wallet.ts';
import { WaitFilm } from './splitfilms.tsx';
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
 * another device it says to go back to the wallet. Pressing the link on the card is the confirmation: what is
 * to be checked first, four digits the wallet shows too, is written on the card above the link.
 */
/** How long the key stays whole after a confirmation: long enough for an operation of several steps, no longer. */
const KEPT_MS = 5 * 60_000;
/** How long a confirmation is waited for. The service keeps an asking for ten minutes. */
const WAIT_MS = 9.5 * 60_000;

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
    let rid = '';
    void (async () => {
      try {
        const made = await askSplit(auth, job.kind);
        if (!live) return void cancelSplit(auth, made.rid).catch(() => undefined);
        rid = made.rid;
        waitingFor = rid;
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
            <WaitFilm />
            <p class="lead">{s.waitLead}</p>
            {asked ? (
              <>
                <p class="confirm-code">
                  <span>{s.code}</span>
                  <b>{asked.code}</b>
                </p>
                <p class="note">{s.codeNote}</p>
                <p class="note" role="status">
                  {s.waiting}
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

/**
 * The page the card's link opens. Pressing the link on the card was the confirmation, so the page asks nothing:
 * it tells the service and, over the wallet's own page that waits, steps aside at once. In another tab or on
 * another device it says to go back to the wallet.
 */
export function ConfirmPage({ t, nonce, onLeave }: { t: Dict; nonce: string; onLeave: () => void }) {
  const s = t.split;
  const [state, setState] = useState<'busy' | 'done' | 'late' | 'down'>('busy');

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const seen = await peekSplit(nonce);
        if (seen.answered) return void (live && setState('late'));
        await confirmSplit(nonce);
        if (!live) return;
        if (waitingFor === seen.rid) return onLeave();
        setState('done');
      } catch (e) {
        if (live) setState(e instanceof SplitError && e.fault === 'unknown' ? 'late' : 'down');
      }
    })();
    return () => void (live = false);
  }, [nonce]);

  return (
    <section class="panel confirm-box">
      <h2 class="title">{s.pageTitle}</h2>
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
