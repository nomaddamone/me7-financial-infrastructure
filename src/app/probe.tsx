import { useEffect, useState } from 'preact/hooks';
import { answerProbe, askProbe, lookProbe, PassError } from '../net/pass.ts';
import type { KeptPass } from './passcard.ts';

/**
 * A trial of confirming through the card in Apple Wallet, before anything is built on it. It moves no money and
 * touches no key: the wallet asks the service to put a link on the card, the link leads to a page of this site,
 * and the two pages tell what they saw. What it is here to learn: how long the card takes to show the link,
 * whether the page the link opens sees what the first page left in this browser, and how the link looks on the
 * card. It is shown only to whoever opened the site with ?probe, and it speaks Russian only.
 */
const DRAFT = 'me7.probe.draft';
const FLAG = 'me7.probe';

/** Whether this browser was shown the trial: the site was opened with ?probe, now or before. */
export function probeShown(): boolean {
  try {
    if (new URLSearchParams(location.search).has('probe')) localStorage.setItem(FLAG, '1');
    return localStorage.getItem(FLAG) === '1';
  } catch {
    return false;
  }
}

/** What the card's link carries, when the page was opened by it: #confirm= and thirty-two hex digits. */
export const readProbeHash = (hash: string): string | null => /^#confirm=([0-9a-f]{32})$/.exec(hash)?.[1] ?? null;

interface Draft {
  nonce: string;
  at: number;
}
function readDraft(): Draft | null {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null') as Partial<Draft> | null;
    return d && typeof d.nonce === 'string' && typeof d.at === 'number' ? { nonce: d.nonce, at: d.at } : null;
  } catch {
    return null;
  }
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} с`;

/** On the card's own screen: ask for a confirmation and watch it come. */
export function ProbeAsk({ kept }: { kept: KeptPass }) {
  const [asked, setAsked] = useState<{ at: number; phones: number } | null>(null);
  const [took, setTook] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [fault, setFault] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!asked || took !== null) return;
    const clock = setInterval(() => setNow(Date.now()), 200);
    const poll = setInterval(() => {
      void lookProbe(kept.serial, kept.token).then(
        (seen) => seen.opened > 0 && setTook(Date.now() - asked.at),
        () => undefined,
      );
    }, 2000);
    return () => (clearInterval(clock), clearInterval(poll));
  }, [asked, took]);

  async function ask() {
    setBusy(true);
    setFault('');
    setTook(null);
    try {
      const at = Date.now();
      const made = await askProbe(kept.serial, kept.token);
      localStorage.setItem(DRAFT, JSON.stringify({ nonce: made.nonce, at } satisfies Draft));
      setAsked({ at, phones: made.phones });
      setNow(Date.now());
    } catch (e) {
      setFault(e instanceof PassError && e.fault === 'limit' ? 'Слишком часто. Подождите несколько секунд.' : e instanceof PassError && e.fault === 'unknown' ? 'Сервис не знает эту карточку.' : 'Сервис не ответил.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="stack">
      <p class="note">
        Проба подтверждения через карточку. Денег не трогает. После нажатия на карточке должна появиться строка «Подтверждение» со ссылкой, а на экране блокировки уведомление.
      </p>
      <button class="btn btn--wide" disabled={busy} onClick={() => void ask()}>
        запросить подтверждение
      </button>
      {asked && took === null && (
        <p class="note" role="status">
          Ждём: {seconds(now - asked.at)}. Телефонов с карточкой: {asked.phones}. Если уведомление не пришло, откройте карточку в Wallet и потяните вниз.
        </p>
      )}
      {asked && took !== null && <p class="note">Подтверждено через {seconds(took)} после запроса.</p>}
      {fault && <p class="alert">{fault}</p>}
    </div>
  );
}

/** The page the card's link opens. */
export function ProbePage({ nonce, onLeave }: { nonce: string; onLeave: () => void }) {
  const [draft] = useState(readDraft);
  const [opened] = useState(Date.now);
  const [state, setState] = useState<'ask' | 'busy' | 'done' | 'late' | 'down'>('ask');

  async function yes() {
    setState('busy');
    try {
      await answerProbe(nonce);
      try {
        localStorage.removeItem(DRAFT);
      } catch {
        /* nothing to clear */
      }
      setState('done');
    } catch (e) {
      setState(e instanceof PassError && e.fault === 'unknown' ? 'late' : 'down');
    }
  }

  const mine = draft !== null && draft.nonce === nonce;
  const standalone = matchMedia('(display-mode: standalone)').matches;
  return (
    <section class="panel">
      <h2 class="title">проба подтверждения</h2>
      <p class="lead">Эта страница открыта ссылкой с карточки. Денег она не трогает.</p>
      <ul class="plain-list">
        <li>Заготовка исходной вкладки: {draft === null ? 'не видна' : mine ? 'видна, запрос тот же' : 'видна, но от другого запроса'}</li>
        {mine && <li>От запроса до открытия ссылки: {seconds(opened - draft.at)}</li>}
        <li>Открыто как приложение с экрана «Домой»: {standalone ? 'да' : 'нет'}</li>
        <li>Браузер: {/CriOS/.test(navigator.userAgent) ? 'Chrome' : /FxiOS/.test(navigator.userAgent) ? 'Firefox' : /Safari/.test(navigator.userAgent) ? 'Safari' : 'другой'}</li>
      </ul>
      {state === 'ask' && (
        <button class="btn btn--accent btn--wide" onClick={() => void yes()}>
          да, это я
        </button>
      )}
      {state === 'busy' && <p class="note">Отправляем…</p>}
      {state === 'done' && <p class="note">Подтверждено. {mine ? 'Исходная вкладка покажет это сама.' : 'Вернитесь туда, где начали.'}</p>}
      {state === 'late' && <p class="alert">Запрос уже использован или его срок вышел.</p>}
      {state === 'down' && <p class="alert">Сервис не ответил.</p>}
      <button class="btn btn--wide" onClick={onLeave}>
        в кошелёк
      </button>
    </section>
  );
}
