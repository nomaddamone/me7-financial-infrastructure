import { useEffect, useState } from 'preact/hooks';
import { addressCode, addressPattern } from '../core/payqr.ts';
import { formatUnits } from '../net/balances.ts';
import type { AssetDef } from './assets.ts';
import type { Dict } from './i18n.ts';
import { CoinIcon } from './icons.tsx';
import './picker.css';

const amountText = (a: AssetDef, units: bigint) => {
  const text = formatUnits(units, a.decimals, a.shown);
  return units > 0n && text === '0' ? `< 0.${'0'.repeat(a.shown - 1)}1` : text;
};

/**
 * Which coin is sent: one line with the coin chosen, its network and what the wallet holds of it. A press opens the
 * list, with the coins the wallet holds first and the rest after. The network stands under each name, since the same
 * coin lives on several and its mark is the same on all of them.
 */
export function AssetPicker({
  t,
  assets,
  value,
  balances,
  blocked,
  onPick,
}: {
  t: Dict;
  assets: readonly AssetDef[];
  value: AssetDef;
  /** What the wallet holds of each coin, by the coin's id; absent or null while it is not known yet. */
  balances: Readonly<Record<string, bigint | null>>;
  /** A coin that cannot be chosen now (the address typed belongs to another network). */
  blocked: (a: AssetDef) => boolean;
  onPick: (a: AssetDef) => void;
}) {
  const p = t.picker;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [open]);

  const held = (a: AssetDef) => balances[a.id] ?? null;
  const sum = (a: AssetDef) => {
    const units = held(a);
    return units === null ? '' : amountText(a, units);
  };
  const mine = assets.filter((a) => (held(a) ?? 0n) > 0n);
  const rest = assets.filter((a) => !((held(a) ?? 0n) > 0n));
  const row = (a: AssetDef) => (
    <button
      key={a.id}
      type="button"
      role="option"
      aria-selected={a.id === value.id}
      class="picker-row"
      disabled={blocked(a)}
      onClick={() => {
        onPick(a);
        setOpen(false);
      }}
    >
      <CoinIcon ticker={a.ticker} />
      <span class="picker-name">
        {a.ticker}
        <small>{a.net}</small>
      </span>
      <span class="picker-sum">{sum(a)}</span>
    </button>
  );

  return (
    <div class="picker">
      <button type="button" class="picker-now" aria-haspopup="listbox" aria-expanded={open} aria-label={p.choose} onClick={() => setOpen((v) => !v)}>
        <CoinIcon ticker={value.ticker} />
        <span class="picker-name">
          <b>{value.ticker}</b>
          <small>{value.net}</small>
        </span>
        <span class="picker-sum">{sum(value)}</span>
        <span class="picker-mark" aria-hidden="true">
          {open ? '▴' : '▾'}
        </span>
      </button>
      {open && (
        <div class="picker-list" role="listbox" aria-label={p.choose}>
          {mine.length > 0 && <div class="picker-group">{p.held}</div>}
          {mine.map(row)}
          {mine.length > 0 && rest.length > 0 && <div class="picker-group">{p.others}</div>}
          {rest.map(row)}
        </div>
      )}
    </div>
  );
}

/**
 * The contacts kept for the coin being sent, as rows under the address field: the address's picture, the name, the
 * two ends of the address and its eight-digit code, which is what gets compared when it matters. The three newest
 * are shown, and the one chosen; the rest open at a press. A press puts the address into the field.
 */
export function ContactRows({ t, contacts, to, onPick }: { t: Dict; contacts: readonly { id: string; name: string; address: string }[]; to: string; onPick: (address: string) => void }) {
  const p = t.picker;
  const [open, setOpen] = useState(false);
  if (contacts.length === 0) return null;
  const first = contacts.slice(0, 3);
  const chosen = contacts.find((c) => c.address === to);
  const shown = open ? contacts : chosen && !first.includes(chosen) ? [chosen, ...first.slice(0, 2)] : first;
  const ends = (address: string) => (address.length > 18 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address);
  return (
    <span class="people">
      {shown.map((c) => (
        <button key={c.id} type="button" class="people-row" aria-pressed={c.address === to} onClick={() => onPick(c.address)}>
          <svg class="people-pic" viewBox="0 0 5 5" aria-hidden="true">
            {addressPattern(c.address).map((row, y) => row.map((on, x) => on && <rect key={`${x}.${y}`} x={x} y={y} width="1.02" height="1.02" />))}
          </svg>
          <span class="picker-name">
            {c.name}
            <small>{ends(c.address)}</small>
          </span>
          <span class="people-code">{addressCode(c.address)}</span>
        </button>
      ))}
      {contacts.length > 3 && (
        <button type="button" class="people-more" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? p.less : p.all.replace('{n}', String(contacts.length))}
        </button>
      )}
    </span>
  );
}
