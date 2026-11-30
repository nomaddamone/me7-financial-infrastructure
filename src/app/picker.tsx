import { useEffect, useState } from 'preact/hooks';
import { addressCode, addressPattern } from '../core/payqr.ts';
import { parseStealthCode } from '../core/stealth.ts';
import { formatUnits } from '../net/balances.ts';
import type { AssetDef } from './assets.ts';
import type { Dict } from './i18n.ts';
import { CoinIcon } from './icons.tsx';
import './picker.css';

/** What an address's picture and code are made from: the address itself, or, for a stealth code, the key inside it, as on the screen that shows the code to its owner. */
const coded = (address: string): string => parseStealthCode(address)?.meta ?? address;
const ends = (address: string) => (address.length > 18 ? `${address.slice(0, 8)}…${address.slice(-6)}` : address);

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
  compact,
}: {
  t: Dict;
  assets: readonly AssetDef[];
  value: AssetDef;
  /** What the wallet holds of each coin, by the coin's id; absent or null while it is not known yet. */
  balances: Readonly<Record<string, bigint | null>>;
  /** A coin that cannot be chosen now (the address typed belongs to another network). */
  blocked: (a: AssetDef) => boolean;
  onPick: (a: AssetDef) => void;
  /** As one field among others in a form: the same line, a little lower. */
  compact?: boolean;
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
    <div class={compact ? 'picker picker--compact' : 'picker'}>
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
  return (
    <span class="people">
      {shown.map((c) => (
        <button key={c.id} type="button" class="people-row" aria-pressed={c.address === to} onClick={() => onPick(c.address)}>
          <svg class="people-pic" viewBox="0 0 5 5" aria-hidden="true">
            {addressPattern(coded(c.address)).map((row, y) => row.map((on, x) => on && <rect key={`${x}.${y}`} x={x} y={y} width="1.02" height="1.02" />))}
          </svg>
          <span class="picker-name">
            <span class="people-who">{c.name}</span>
            <small>{ends(c.address)}</small>
          </span>
          <span class="people-code">{addressCode(coded(c.address))}</span>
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

/**
 * The address book's own list, in the same rows: the address's picture, the name with its coin and network, the
 * code with the address's ends under it, and a small button that removes the contact.
 */
export function ContactList({
  contacts,
  assets,
  removeLabel,
  onRemove,
}: {
  contacts: readonly { id: string; name: string; address: string; asset: string }[];
  assets: readonly AssetDef[];
  /** What the removing button is called, for those who do not see it. */
  removeLabel: string;
  onRemove: (id: string) => void;
}) {
  return (
    <div class="people">
      {contacts.map((c) => {
        const a = assets.find((x) => x.id === c.asset);
        const stealth = parseStealthCode(c.address);
        return (
          <div key={c.id} class="people-row people-row--kept">
            <svg class="people-pic" viewBox="0 0 5 5" aria-hidden="true">
              {addressPattern(coded(c.address)).map((row, y) => row.map((on, x) => on && <rect key={`${x}.${y}`} x={x} y={y} width="1.02" height="1.02" />))}
            </svg>
            <span class="picker-name">
              <span class="people-who">{c.name}</span>
              <small>
                {a ? `${a.ticker} ${a.net}` : c.asset}
                {stealth ? ' · stealth' : ''}
              </small>
            </span>
            <span class="people-side">
              <span class="people-code">{addressCode(coded(c.address))}</span>
              <small>{ends(c.address)}</small>
            </span>
            <button type="button" class="people-x" aria-label={`${removeLabel} ${c.name}`} title={removeLabel} onClick={() => onRemove(c.id)}>
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The small picture of an address, as in every row of contacts. */
export function ContactPic({ address }: { address: string }) {
  return (
    <svg class="people-pic" viewBox="0 0 5 5" aria-hidden="true">
      {addressPattern(coded(address)).map((row, y) => row.map((on, x) => on && <rect key={`${x}.${y}`} x={x} y={y} width="1.02" height="1.02" />))}
    </svg>
  );
}
/** The two ends of an address, for a row too narrow for all of it. */
export const addressEnds = ends;

/**
 * Contacts to pick several of: the same rows, each with a box that is ticked at a press. Above them, how many are
 * picked and a way to pick or drop them all at once.
 */
export function ContactChecks({ t, contacts, picked, onChange }: { t: Dict; contacts: readonly { id: string; name: string; address: string }[]; picked: readonly string[]; onChange: (ids: string[]) => void }) {
  const p = t.picker;
  const all = contacts.length > 0 && contacts.every((c) => picked.includes(c.id));
  return (
    <div class="people-pick">
      <div class="people-count">
        <span>{p.picked.replace('{n}', String(picked.length)).replace('{all}', String(contacts.length))}</span>
        <button type="button" class="linklike" onClick={() => onChange(all ? [] : contacts.map((c) => c.id))}>
          {all ? p.pickNone : p.pickAll}
        </button>
      </div>
      <div class="people">
        {contacts.map((c) => {
          const on = picked.includes(c.id);
          return (
            <button key={c.id} type="button" role="checkbox" aria-checked={on} class="people-row people-row--check" onClick={() => onChange(on ? picked.filter((id) => id !== c.id) : [...picked, c.id])}>
              <span class="people-box" aria-hidden="true">
                {on ? '✓' : ''}
              </span>
              <ContactPic address={c.address} />
              <span class="picker-name">
                <span class="people-who">{c.name}</span>
                <small>{ends(c.address)}</small>
              </span>
              <span class="people-code">{addressCode(coded(c.address))}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
