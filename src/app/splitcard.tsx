import { useEffect, useRef, useState } from 'preact/hooks';
import { cardWordsProof, normalizeCardWords, splitAuth, wipe } from '../core/index.ts';
import { lookPass, makePass, passLink, PassError } from '../net/pass.ts';
import { lookSplit, makeSplit, recardSplit, SplitError } from '../net/split.ts';
import { Working, useProgress } from './auth.tsx';
import type { Dict, Lang } from './i18n.ts';
import { keepPass, passAsk } from './passcard.ts';
import type { Wallet } from './wallet.ts';

/**
 * The card that confirms for a key kept in two halves: making it, waiting until it is in a Wallet, and tying
 * the other half to it at me7's service. Used when such a wallet is created and when its card is made anew.
 */

/** Whether this browser is shown the choice of a key in two halves: the site was opened with ?split, now or before. */
export function splitShown(): boolean {
  try {
    if (new URLSearchParams(location.search).has('split')) localStorage.setItem('me7.split', '1');
    return localStorage.getItem('me7.split') === '1';
  } catch {
    return false;
  }
}

interface Card {
  serial: string;
  token: string;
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
      // Kept on this device as any card is, so that the card's own screen knows it.
      keepPass(wallet, { serial: made.serial, token: made.token, all: false, addresses });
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
  const [phones, setPhones] = useState<number | null>(null);
  const [shut, setShut] = useState(0);
  const [step, setStep] = useState<'look' | 'issue' | 'words' | 'done'>('look');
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

  async function recard() {
    const words = normalizeCardWords(text);
    if (!wallet.split || !card) return;
    if (!words) return setFault(s.wordsBad);
    setBusy(true);
    setFault('');
    const auth = splitAuth(wallet.split.half);
    try {
      await recardSplit(auth, card, await cardWordsProof(words, auth.id, { onProgress }));
      setText('');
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
          <p class="note" role="status">
            {phones === null ? s.reading : phones > 0 ? s.panelOn.replace('{n}', String(phones)) : s.panelOff}
          </p>
          {shut > 0 && <p class="note">{s.wordsShut.replace('{h}', String(Math.max(1, Math.ceil(shut / 3600))))}</p>}
          <p class="note">{s.recardLead}</p>
          <button class="btn btn--wide" disabled={shut > 0} onClick={() => (setFault(''), setStep('issue'))}>
            {s.recard}
          </button>
        </>
      )}
      {step === 'issue' && <CardIssue t={t} wallet={wallet} onCard={(c) => (setCard(c), setStep('words'))} />}
      {step === 'words' && (
        <form
          class="stack"
          autocomplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            void recard();
          }}
        >
          <p class="note">{s.wordsAsk}</p>
          <input class="input" type="text" autocapitalize="none" autocorrect="off" spellcheck={false} placeholder={s.wordsPlaceholder} value={text} onInput={(e) => setText(e.currentTarget.value)} />
          <button type="submit" class="btn btn--accent btn--wide">
            {s.recardYes}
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
