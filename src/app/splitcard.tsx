import { useEffect, useRef, useState } from 'preact/hooks';
import { cardWordsProof, normalizeCardWords, splitAuth, wipe } from '../core/index.ts';
import { lookPass, makePass, passLink, PassError } from '../net/pass.ts';
import { lookSplit, makeSplit, recardSplit, SplitError, watchSplit } from '../net/split.ts';
import { Working, useProgress } from './auth.tsx';
import type { Dict, Lang } from './i18n.ts';
import { useOwnName } from './ownname.ts';
import { NET } from '../net/endpoints.ts';
import { keepPass, loadPass, passAddresses, passAsk } from './passcard.ts';
import { Sample } from './passcard.tsx';
import type { Wallet } from './wallet.ts';

/**
 * The card that confirms for a key kept in two halves: making it, waiting until it is in a Wallet, and tying
 * the other half to it at me7's service. Used when such a wallet is created and when its card is made anew.
 */

interface Card {
  serial: string;
  token: string;
}

/**
 * The secret of a card that confirms is not kept in the browser. Whoever holds it can fetch the card from the
 * service as a phone does, and the card carries the link that confirms: with the key file, the password and
 * this browser's storage, the card itself would not be needed. So the secret lives in the page only while the
 * card is being made and tied to the key, and what the card watches is changed by a request the wallet signs.
 * All the browser remembers is the choice itself.
 */
const watchKey = (wallet: { evm: string }) => `me7.splitwatch.${NET.mode}.${wallet.evm.toLowerCase()}`;
const watchesAll = (wallet: { evm: string }): boolean => {
  try {
    return localStorage.getItem(watchKey(wallet)) === 'all';
  } catch {
    return false;
  }
};
const keepWatch = (wallet: { evm: string }, all: boolean): void => {
  try {
    if (all) localStorage.setItem(watchKey(wallet), 'all');
    else localStorage.removeItem(watchKey(wallet));
  } catch {
    /* the choice is remembered for this page only */
  }
};
/** A wallet whose key is in two halves is opened: a card's secret an earlier version left in this browser is wiped. */
export function dropCardSecret(wallet: { evm: string }): void {
  const old = loadPass(wallet);
  if (!old) return;
  if (old.all) keepWatch(wallet, true);
  keepPass(wallet, null);
}

/**
 * Makes a card for the wallet's main address and waits for a phone to take it. `onCard` is called once it is in
 * a Wallet: only such a card can confirm.
 */
export function CardIssue({ t, wallet, onCard }: { t: Dict; wallet: Wallet; onCard: (card: Card) => void }) {
  const s = t.split;
  const lang: Lang = t.pass.lang;
  const [card, setCard] = useState<(Card & { ticket: string }) | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState('');
  const told = useRef(false);

  useEffect(() => {
    if (!card) return;
    const poll = setInterval(() => {
      void lookPass(card.serial, card.token).then(
        (seen) => {
          if (seen.phones > 0 && !told.current) {
            told.current = true;
            onCard({ serial: card.serial, token: card.token });
          }
        },
        () => undefined,
      );
    }, 2000);
    return () => clearInterval(poll);
  }, [card]);

  async function make() {
    setBusy(true);
    setFault('');
    try {
      const addresses = [wallet.evm.toLowerCase()];
      const made = await makePass(passAsk(wallet, addresses, null, lang));
      // Not kept on this device, unlike an ordinary card: see dropCardSecret.
      setCard(made);
      location.assign(passLink(made.serial, made.ticket));
    } catch (e) {
      setFault(e instanceof PassError && e.fault === 'limit' ? t.pass.limit : t.pass.down);
    } finally {
      setBusy(false);
    }
  }

  if (card) {
    return (
      <div class="stack">
        <p class="note" role="status">
          {s.issueWaiting}
        </p>
        {!/iPhone|iPad/.test(navigator.userAgent) && <p class="note">{s.issueElsewhere}</p>}
      </div>
    );
  }
  return (
    <div class="stack">
      <p class="note">{s.issueTrust}</p>
      <label class="check">
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.currentTarget.checked)} />
        <span class="check-box" aria-hidden="true" />
        <span>{s.issueAgree}</span>
      </label>
      <button class="btn btn--accent btn--wide" disabled={!agreed || busy} onClick={() => void make()}>
        {busy ? t.pass.making : s.issueAdd}
      </button>
      {fault && <p class="alert">{fault}</p>}
    </div>
  );
}

const faultText = (t: Dict, e: unknown): string => {
  const s = t.split;
  if (!(e instanceof SplitError)) return s.down;
  if (e.fault === 'wrong') return s.wordsWrong.replace('{n}', String(e.left));
  if (e.fault === 'locked') return s.wordsShut.replace('{h}', String(Math.max(1, Math.ceil(e.left / 3600))));
  if (e.fault === 'no-card') return s.issueNoPhone;
  if (e.fault === 'limit') return s.limit;
  if (e.fault === 'clock') return s.clock;
  if (e.fault === 'taken') return s.issueTaken;
  return s.down;
};

/**
 * The last step of creating a wallet whose key is in two halves: the card is made and taken by a phone, and
 * then the other half is left with the service under that card and the card's words. Until this has
 * happened the wallet does not exist: the half in the file opens nothing by itself.
 */
export function SplitFinish({ t, wallet, other, words, onDone, onBack }: { t: Dict; wallet: Wallet; other: Uint8Array; words: string; onDone: () => void; onBack: () => void }) {
  const s = t.split;
  const [card, setCard] = useState<Card | null>(null);
  const [fault, setFault] = useState('');
  const [progress, onProgress] = useProgress();
  const [busy, setBusy] = useState(false);

  async function leave(c: Card) {
    if (!wallet.split) return;
    setCard(c);
    setBusy(true);
    setFault('');
    const auth = splitAuth(wallet.split.half);
    try {
      const proof = await cardWordsProof(words, auth.id, { onProgress });
      await makeSplit(auth, other, c, proof);
      onDone();
    } catch (e) {
      setFault(faultText(t, e));
    } finally {
      wipe(auth.key);
      setBusy(false);
    }
  }

  if (busy) return <Working label={s.issueStoring} value={progress} />;
  return (
    <section class="panel">
      <h2 class="title">{s.issueTitle}</h2>
      <p class="lead">{s.issueLead}</p>
      {!card && <CardIssue t={t} wallet={wallet} onCard={(c) => void leave(c)} />}
      {fault && (
        <>
          <p class="alert" role="alert">
            {fault}
          </p>
          {card && (
            <button class="btn btn--accent btn--wide" onClick={() => void leave(card)}>
              {s.again}
            </button>
          )}
        </>
      )}
      <p class="note">{s.issueUnfinished}</p>
      <button class="btn" onClick={onBack}>
        {t.back}
      </button>
    </section>
  );
}

/** On the card's tab, for a wallet whose key is in two halves: how its card stands, and making it anew by the card's words. */
export function SplitCardPanel({ t, wallet }: { t: Dict; wallet: Wallet }) {
  const s = t.split;
  const p = t.pass;
  const name = useOwnName(wallet.evm);
  const [all, setAll] = useState(() => (dropCardSecret(wallet), watchesAll(wallet)));
  const [count, setCount] = useState<number | null>(null);
  const [watchSaid, setWatchSaid] = useState('');
  const [watching, setWatching] = useState(false);

  useEffect(() => {
    let live = true;
    void passAddresses(wallet).then((list) => live && setCount(list.length), () => undefined);
    return () => void (live = false);
  }, [wallet]);

  async function watch(next: boolean) {
    if (!wallet.split || next === all || watching) return;
    setWatching(true);
    setWatchSaid('');
    const auth = splitAuth(wallet.split.half);
    try {
      const addresses = next ? await passAddresses(wallet) : [wallet.evm.toLowerCase()];
      await watchSplit(auth, passAsk(wallet, addresses, name, p.lang));
      keepWatch(wallet, next);
      setAll(next);
      setWatchSaid(s.watchSaved);
    } catch (e) {
      setWatchSaid(faultText(t, e));
    } finally {
      wipe(auth.key);
      setWatching(false);
    }
  }
  const [phones, setPhones] = useState<number | null>(null);
  const [shut, setShut] = useState(0);
  // The words come first: a new card is made only for whoever has typed them, and takes over only if they are right.
  const [step, setStep] = useState<'look' | 'words' | 'issue' | 'done'>('look');
  const [card, setCard] = useState<Card | null>(null);
  const [text, setText] = useState('');
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, onProgress] = useProgress();

  const look = () => {
    if (!wallet.split) return;
    const auth = splitAuth(wallet.split.half);
    void lookSplit(auth)
      .then(
        (seen) => (setPhones(seen.phones), setShut(seen.shut)),
        (e: unknown) => setFault(faultText(t, e)),
      )
      .finally(() => wipe(auth.key));
  };
  useEffect(look, [wallet]);

  async function recard(card: Card | null) {
    const words = normalizeCardWords(text);
    if (!wallet.split) return;
    if (!words) return (setStep('words'), setFault(s.wordsBad));
    // No card yet: it is made now, and this comes back with it.
    if (!card) return (setFault(''), setStep('issue'));
    setStep('words');
    setBusy(true);
    setFault('');
    const auth = splitAuth(wallet.split.half);
    try {
      await recardSplit(auth, card, await cardWordsProof(words, auth.id, { onProgress }));
      setText('');
      // A new card watches the main address alone.
      keepWatch(wallet, false);
      setAll(false);
      setStep('done');
      look();
    } catch (e) {
      setFault(faultText(t, e));
    } finally {
      wipe(auth.key);
      setBusy(false);
    }
  }

  if (busy) return <Working label={s.issueStoring} value={progress} />;
  return (
    <section class="panel pass">
      <h2 class="title">{s.panelTitle}</h2>
      <p class="lead">{s.panelLead}</p>
      {step === 'look' && (
        <>
          <Sample t={t} receive={name ?? wallet.evm} address={wallet.evm} />
          <p class="pass-trust">{p.trust}</p>
          <h3 class="title">{s.watchTitle}</h3>
          <div class="seg seg--two" role="tablist">
                <button class="seg-item" role="tab" aria-selected={!all} disabled={watching} onClick={() => void watch(false)}>
                  {p.onlyMain}
                  <span class="seg-net">{p.onlyMainSub}</span>
                </button>
                <button class="seg-item" role="tab" aria-selected={all} disabled={watching} onClick={() => void watch(true)}>
                  {p.all}
                  <span class="seg-net">{count === null ? p.allSub : p.allCount.replace('{n}', String(count))}</span>
                </button>
              </div>
          <p class="note">{all ? p.allNote : p.onlyMainNote}</p>
          {watchSaid && (
            <p class="note" role="status">
              {watchSaid}
            </p>
          )}
          <h3 class="title">{s.confirmsTitle}</h3>
          <p class="note" role="status">
            {phones === null ? s.reading : phones > 0 ? s.panelOn.replace('{n}', String(phones)) : s.panelOff}
          </p>
          {shut > 0 && <p class="note">{s.wordsShut.replace('{h}', String(Math.max(1, Math.ceil(shut / 3600))))}</p>}
          <p class="note">{s.recardLead}</p>
          <button class="btn btn--wide" disabled={shut > 0} onClick={() => (setFault(''), setStep('words'))}>
            {s.recard}
          </button>
        </>
      )}
      {step === 'issue' && <CardIssue t={t} wallet={wallet} onCard={(c) => (setCard(c), void recard(c))} />}
      {step === 'words' && (
        <form
          class="stack"
          autocomplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void recard(card);
          }}
        >
          <p class="note">{card ? s.wordsAgain : s.wordsAsk}</p>
          <input class="input" type="text" autocapitalize="none" autocorrect="off" spellcheck={false} placeholder={s.wordsPlaceholder} value={text} onInput={(e) => setText(e.currentTarget.value)} />
          <button type="submit" class="btn btn--accent btn--wide" disabled={busy}>
            {card ? s.recardYes : t.next}
          </button>
        </form>
      )}
      {step === 'done' && <p class="good">{s.recardDone}</p>}
      {step !== 'look' && step !== 'done' && (
        <button class="btn" onClick={() => (setFault(''), setStep('look'))}>
          {t.back}
        </button>
      )}
      {fault && (
        <p class="alert" role="alert">
          {fault}
        </p>
      )}
    </section>
  );
}
