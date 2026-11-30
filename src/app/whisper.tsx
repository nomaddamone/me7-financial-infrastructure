import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { addressCode } from '../core/payqr.ts';
import { BANDS, createWhisperListener, whisperAddress, whisperBytes, whisperSamples, WHISPER_SECONDS, type Band, type WhisperKind } from '../core/whisper.ts';
import { NET } from '../net/endpoints.ts';
import { Spinner } from './fx.tsx';
import type { Dict } from './i18n.ts';
import { AddressLine } from './payqr.tsx';

/** How many times over an address is said, and how long a listener waits for one, in milliseconds. */
const TIMES = 4;
const WAIT = 25_000;

/** An address heard: what it is and how its network writes it. */
export interface Heard {
  kind: WhisperKind;
  address: string;
}

type AudioMaker = typeof AudioContext;
const audioMaker = (): AudioMaker | undefined => window.AudioContext ?? (window as unknown as { webkitAudioContext?: AudioMaker }).webkitAudioContext;

/** Say an address through the speaker. Returns what silences it; `onEnd` is called once, when it is over either way. */
function sayAddress(address: Uint8Array, kind: WhisperKind, band: Band, onEnd: () => void): () => void {
  const Maker = audioMaker();
  if (!Maker) throw new Error('no sound');
  const ctx = new Maker();
  // A device whose sound cannot carry the quiet band says it aloud: a tone it cannot make would come out as another.
  const fits = BANDS[band] + 2_000 < ctx.sampleRate / 2;
  const samples = whisperSamples(address, fits ? band : 'loud', ctx.sampleRate, TIMES, kind);
  const buffer = ctx.createBuffer(1, samples.length, ctx.sampleRate);
  buffer.getChannelData(0).set(samples);
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(ctx.destination);
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    try {
      source.stop();
    } catch {
      /* it had not started, or had ended already */
    }
    void ctx.close().catch(() => undefined);
    onEnd();
  };
  source.onended = end;
  void ctx.resume().catch(() => undefined);
  source.start();
  return end;
}

/**
 * Listen for an address through the microphone. The microphone is asked for here and nowhere else, and is let go
 * the moment an address is heard, the wait runs out, or the returned function is called. Nothing heard is kept or
 * sent anywhere: the sound is looked at in this page and dropped.
 */
function hearAddress(onFound: (heard: Heard) => void, onFail: (why: 'denied' | 'nothing') => void): () => void {
  let over = false;
  let stream: MediaStream | null = null;
  let ctx: AudioContext | null = null;
  let timer = 0;
  const stop = () => {
    over = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((track) => track.stop());
    void ctx?.close().catch(() => undefined);
  };
  const Maker = audioMaker();
  const media = navigator.mediaDevices;
  if (!Maker || !media?.getUserMedia) {
    queueMicrotask(() => !over && onFail('denied'));
    return stop;
  }
  // A phone cleans up a voice by default; here that would clean the address away.
  media.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false }).then(
    (s) => {
      if (over) return s.getTracks().forEach((track) => track.stop());
      stream = s;
      ctx = new Maker();
      const listener = createWhisperListener(ctx.sampleRate);
      const source = ctx.createMediaStreamSource(s);
      const tap = ctx.createScriptProcessor(4096, 1, 1);
      // The tap works only while it leads somewhere; it leads to the speaker through a gain of nothing, so nothing is played back.
      const mute = ctx.createGain();
      mute.gain.value = 0;
      tap.onaudioprocess = (e) => {
        if (over) return;
        const found = listener.push(e.inputBuffer.getChannelData(0));
        if (!found) return;
        stop();
        onFound({ kind: found.kind, address: whisperAddress(found, NET.btc.network) });
      };
      source.connect(tap);
      tap.connect(mute);
      mute.connect(ctx.destination);
      void ctx.resume().catch(() => undefined);
      timer = window.setTimeout(() => {
        if (over) return;
        stop();
        onFail('nothing');
      }, WAIT);
    },
    () => !over && onFail('denied'),
  );
  return stop;
}

/**
 * An address shown for receiving, with a button beside "copy" that says it as sound, for a sender whose device is
 * listening: quietly, in a band most people do not hear. No microphone is used here.
 */
export function WhisperedAddress({ t, address, kind }: { t: Dict; address: string; kind: WhisperKind }) {
  // What is said is the twenty bytes inside the address. An address that does not come down to them is shown without the button.
  const bytes = useMemo(() => whisperBytes(kind, address, NET.btc.network), [kind, address]);
  const w = t.whisper;
  const [band, setBand] = useState<Band | null>(null);
  // How the last saying ended: said to the end, or cut short by the user. Null before the first.
  const [last, setLast] = useState<'said' | 'cut' | null>(null);
  const [fault, setFault] = useState(false);
  const [now, setNow] = useState(0);
  const until = useRef(0);
  const cutting = useRef(false);
  const silence = useRef<(() => void) | null>(null);
  // Another address shown, or the screen left: what was being said is cut short.
  useEffect(() => () => silence.current?.(), [address]);
  useEffect(() => setLast(null), [address]);
  // While it is being said, the seconds left are counted down.
  useEffect(() => {
    if (!band) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [band]);

  const say = (next: Band) => {
    silence.current?.();
    setFault(false);
    try {
      cutting.current = false;
      if (!bytes) throw new Error('not twenty bytes');
      const end = sayAddress(bytes, kind, next, () => {
        if (silence.current !== end) return;
        silence.current = null;
        setBand(null);
        setLast(cutting.current ? 'cut' : 'said');
      });
      silence.current = end;
      until.current = Date.now() + WHISPER_SECONDS * TIMES * 1000;
      setBand(next);
      setLast(null);
    } catch {
      setFault(true);
    }
  };
  const cut = () => {
    cutting.current = true;
    silence.current?.();
  };
  const total = WHISPER_SECONDS * TIMES * 1000;
  const left = Math.max(0, until.current - now);

  const waves = (
    <svg class="aline-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M5.2 6.2v3.6M8 4.2v7.6M10.8 6.2v3.6M2.6 7.4v1.2M13.4 7.4v1.2" />
    </svg>
  );
  const buttons = (
    <>
      {band ? (
        <button type="button" class="aline-act" aria-pressed="true" onClick={cut}>
          {waves}
          {w.stop}
        </button>
      ) : (
        <button type="button" class="aline-act" onClick={() => say('quiet')}>
          {waves}
          {w.say}
        </button>
      )}
    </>
  );
  const under =
    band || last || fault ? (
      <div class="whisper">
        {band && (
          <>
            <progress class="whisper-bar" max={total} value={total - left} />
            <p class="note" role="status">
              <Spinner /> {w.saying.replace('{n}', String(Math.ceil(left / 1000)))}
            </p>
          </>
        )}
        {!band && last && (
          <p class="note" role="status">
            {last === 'said' ? w.said : w.cut} {w.sayHint}
          </p>
        )}
        {fault && <p class="alert">{w.noSound}</p>}
      </div>
    ) : null;
  if (!bytes) return <AddressLine t={t} address={address} />;
  return <AddressLine t={t} address={address} more={buttons} under={under} />;
}

/**
 * The sender's side: the microphone listens until an address is heard. What is heard goes into the send form with
 * its code, to be compared with the receiver's screen and confirmed like anything typed.
 */
export function Hearer({ t, onResult, onClose }: { t: Dict; onResult: (heard: Heard) => void; onClose: () => void }) {
  const w = t.whisper;
  const [state, setState] = useState<'listening' | 'denied' | 'nothing'>('listening');
  const [round, setRound] = useState(0);
  useEffect(() => {
    setState('listening');
    return hearAddress(
      (heard) => {
        navigator.vibrate?.(40);
        onResult(heard);
      },
      (why) => setState(why),
    );
  }, [round]);

  return (
    <section class="panel">
      <h2 class="title">{w.listenTitle}</h2>
      {state === 'listening' && (
        <>
          <p class="note" role="status">
            <Spinner /> {w.listening}
          </p>
          <p class="note">{w.micNote}</p>
        </>
      )}
      {state !== 'listening' && (
        <p class="alert" role="status">
          {state === 'denied' ? w.denied : w.nothing}
        </p>
      )}
      <div class="row">
        <button type="button" class="btn" onClick={onClose}>
          {t.back}
        </button>
        {state === 'nothing' && (
          <button type="button" class="btn btn--accent" onClick={() => setRound((n) => n + 1)}>
            {w.again}
          </button>
        )}
      </div>
    </section>
  );
}

/** What the send form says under an address that came by sound. */
export const heardNote = (t: Dict, address: string): string => t.whisper.heard.replace('{code}', addressCode(address));
