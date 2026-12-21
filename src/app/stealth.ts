import { STEALTH_INDEX } from '../core/rotation.ts';
import { matchAnnouncement, stealthKeys, stealthPrivateKey } from '../core/stealth.ts';
import { NET } from '../net/endpoints.ts';
import { fetchHeadBlock, scanStealth, type StealthFind } from '../net/stealth.ts';
import { holdsKey, ownsKey, stealthLook, type Wallet } from './wallet.ts';

/**
 * The wallet's stealth payments: which addresses were found to be its own, and how far along
 * the chain it has looked. Kept in this browser, like the contacts: the list ties addresses to
 * this account, so it is nobody else's to see. Losing it loses nothing: the chain is read again.
 * That reading is long (the whole time since stealth codes exist, hundreds of requests), so the
 * place is kept after every stretch: a search that was cut short goes on, it does not start over.
 *
 * A stealth address takes its place among the wallet's USDC addresses under a number of its
 * own (STEALTH_INDEX and up), so the two kinds are never confused.
 */
export { STEALTH_INDEX };

/** The block from which notes can concern this wallet: nobody could have paid by a code before the wallet showed one. */
const BIRTH = { mainnet: 58_000_000, testnet: 0 } as const;
/** On the test network the chain is not walked from its beginning: only what is recent is of use there. */
const TESTNET_REACH = 150_000;
/** The chain is looked at again no more often than this. */
const EVERY_MS = 30_000;

interface Store {
  /** The last block already read. */
  scannedTo: number;
  finds: StealthFind[];
}

const storeKey = (wallet: Wallet) => `me7.stealth.${NET.mode}.${wallet.evm.toLowerCase()}`;
const hasSeed = ownsKey;

function read(wallet: Wallet): Store | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storeKey(wallet)) ?? 'null');
    const s = raw as Partial<Store> | null;
    if (!s || typeof s.scannedTo !== 'number' || !Array.isArray(s.finds)) return null;
    const finds = s.finds.filter(
      (f): f is StealthFind => !!f && typeof f.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(f.address) && typeof f.ephemeralPubKey === 'string' && /^0x[0-9a-f]{66}$/.test(f.ephemeralPubKey) && typeof f.block === 'number',
    );
    return { scannedTo: s.scannedTo, finds };
  } catch {
    return null;
  }
}

function write(wallet: Wallet, store: Store): void {
  try {
    localStorage.setItem(storeKey(wallet), JSON.stringify(store));
  } catch {
    /* no storage: the chain is simply read again next time */
  }
}

/** The stealth payments found so far, oldest first. Their places in this list are their numbers above STEALTH_INDEX. */
export function stealthFinds(wallet: Wallet): StealthFind[] {
  return read(wallet)?.finds ?? [];
}

const last = new Map<string, { at: number; run: Promise<StealthFind[]> }>();
/** The searches still going on, and how far each has got: one wallet is never searched for twice at once. */
const running = new Map<string, { run: Promise<StealthFind[]>; done: number; total: number }>();

/**
 * How far a long search has got, or null when none is going on. While it is, the list of finds
 * is not yet whole: money that came by the stealth code may be still to be found.
 */
export function stealthSearch(wallet: Wallet): { done: number; total: number } | null {
  const now = running.get(storeKey(wallet));
  return now ? { done: now.done, total: now.total } : null;
}

/**
 * Read the notes left since the last look and add this wallet's to the list. A wallet opened
 * without its seed (a Ledger session) has no stealth keys and finds nothing. If the nodes do
 * not answer, what was read so far is kept with its place, so no block is ever skipped and
 * none is read twice.
 */
export function syncStealth(wallet: Wallet, onProgress?: (done: number, total: number) => void): Promise<StealthFind[]> {
  const base = NET.base;
  if (!base || !hasSeed(wallet)) return Promise.resolve([]);
  const key = storeKey(wallet);
  const going = running.get(key);
  if (going) return going.run;
  const hit = last.get(key);
  if (hit && Date.now() - hit.at < EVERY_MS) return hit.run;
  const state = { run: Promise.resolve<StealthFind[]>([]), done: 0, total: 0 };
  const run = (async () => {
    const head = await fetchHeadBlock(base.rpc);
    let store = read(wallet) ?? { scannedTo: (NET.mode === 'mainnet' ? BIRTH.mainnet : Math.max(BIRTH.testnet, head - TESTNET_REACH)) - 1, finds: [] };
    if (head <= store.scannedTo) return store.finds;
    const keys = stealthLook(wallet);
    const known = new Set(store.finds.map((f) => f.address.toLowerCase()));
    await scanStealth(
      base.rpc,
      keys,
      store.scannedTo + 1,
      head,
      (done, total) => {
        state.done = done;
        state.total = total;
        onProgress?.(done, total);
      },
      (readTo, found) => {
        // The same address announced twice is one address: it is listed once.
        const fresh = found.filter((f) => !known.has(f.address.toLowerCase()) && known.add(f.address.toLowerCase()));
        store = { scannedTo: readTo, finds: [...store.finds, ...fresh] };
        write(wallet, store);
      },
    );
    return store.finds;
  })();
  state.run = run;
  running.set(key, state);
  last.set(key, { at: Date.now(), run });
  run.then(
    () => running.delete(key),
    () => {
      running.delete(key);
      last.delete(key);
    },
  );
  return run;
}

/**
 * The private key of one of the wallet's stealth addresses, by its number. Worked out from the
 * note's key afresh each time, and checked by the caller against the address it must sign for.
 */
export function stealthKeyAt(wallet: Wallet, index: number): Uint8Array {
  const find = stealthFinds(wallet)[index - STEALTH_INDEX];
  if (!find || !holdsKey(wallet)) throw new Error('not a stealth address of this wallet');
  const keys = stealthKeys(wallet.seed);
  const ephemeral = Uint8Array.from(find.ephemeralPubKey.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
  const match = matchAnnouncement(keys, ephemeral);
  if (!match || match.address.toLowerCase() !== find.address.toLowerCase()) throw new Error('not a stealth address of this wallet');
  return stealthPrivateKey(keys.spend, match.tweak);
}
