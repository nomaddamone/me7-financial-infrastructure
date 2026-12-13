import {
  bitcoinPath,
  btcAddressAt,
  deriveKey,
  entropyToPhrase,
  evmAddressAt,
  evmOneTimePath,
  joinSecret,
  tronAddressAt,
  wipeView,
  type View,
  evmAddressFromPrivateKey,
  evmPath,
  mnemonicToSeed,
  p2wpkhAddress,
  secureRandomBytes,
  tronAddressFromPrivateKey,
  tronPath,
  wipe,
} from '../core/index.ts';
import { sha256 } from '@noble/hashes/sha2.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { normalizePassword } from '../core/keyfile.ts';
import { stealthKeys, type StealthKeys } from '../core/stealth.ts';
import { syncKeys, type SyncKeys } from '../core/sync.ts';
import { NET } from '../net/endpoints.ts';

/**
 * A signed-in session. The seed stays in memory (never in storage) so the pocket
 * can sign transfers; it is wiped when the user signs out or closes the tab.
 */
export interface Wallet {
  evm: string;
  btc: string;
  tron: string;
  /**
   * 64 bytes while the key is in the page. Empty in a session whose key is kept in two halves:
   * there it is put together for the length of a confirmed operation and taken away again.
   */
  seed: Uint8Array;
  /** Set when the key is kept in two halves: this page's half and what the account shows without the other. */
  split?: { half: Uint8Array; view: View };
  /** In a split session, while the key is whole: the 32-byte master secret itself, which the vault is opened from. */
  secret?: Uint8Array;
}

/** Whether the key is in the page right now. */
export const holdsKey = (wallet: Pick<Wallet, 'seed'>): boolean => wallet.seed instanceof Uint8Array && wallet.seed.length === 64;
/** Whether this session can sign at all: the key is here, or its half is and the other can be asked for. */
export const ownsKey = (wallet: Pick<Wallet, 'seed' | 'split'>): boolean => holdsKey(wallet) || wallet.split !== undefined;

/** A session opened with one half of the key: it shows the account and signs nothing until the other half comes. */
export function openView(half: Uint8Array, view: View): Wallet {
  return {
    evm: evmAddressAt(view.evm, 0),
    btc: btcAddressAt(view.btc, 0, NET.btc.network),
    tron: tronAddressAt(view.tron, 0),
    seed: new Uint8Array(0),
    split: { half, view },
  };
}

/**
 * Put the key together in a split session. The other half must be this account's: what comes out
 * has to give the very address the session shows, or nothing is kept. Returns false for a wrong half.
 */
export function putKey(wallet: Wallet, other: Uint8Array): boolean {
  if (!wallet.split) return false;
  const secret = joinSecret(wallet.split.half, other);
  let seed: Uint8Array | null = null;
  try {
    seed = mnemonicToSeed(entropyToPhrase(secret));
    const key = deriveKey(seed, evmPath(0));
    const same = evmAddressFromPrivateKey(key.privateKey) === wallet.evm;
    wipe(key.privateKey);
    if (!same) {
      wipe(seed);
      return false;
    }
    if (holdsKey(wallet)) wipe(wallet.seed);
    if (wallet.secret) wipe(wallet.secret);
    wallet.seed = seed;
    wallet.secret = new Uint8Array(secret);
    return true;
  } finally {
    wipe(secret);
  }
}

/** Take the key away from a split session again. A session that holds a whole key keeps it. */
export function dropKey(wallet: Wallet): void {
  if (!wallet.split || !holdsKey(wallet)) return;
  wipe(wallet.seed);
  wallet.seed = new Uint8Array(0);
  if (wallet.secret) wipe(wallet.secret);
  delete wallet.secret;
}

/** Thrown where something must be signed and the key is not in the page: the confirmation was refused or never came. */
export class NoKeyError extends Error {
  constructor(message = 'no confirmation') {
    super(message);
    this.name = 'NoKeyError';
  }
}
let asker: { ask: (wallet: Wallet) => Promise<boolean>; refused: string } | null = null;
/** The page's way of asking for the other half (see confirm.tsx), set while a split session is open. */
export function setKeyAsker(next: typeof asker): void {
  asker = next;
}
/**
 * Before a key is derived: a session that holds its key passes; one whose key is in two halves asks for the
 * other through the card, when the key put together earlier has been taken apart since. Throws when there is no key.
 */
export async function needKey(wallet: Wallet): Promise<void> {
  if (holdsKey(wallet)) return;
  if (wallet.split && asker && (await asker.ask(wallet)) && holdsKey(wallet)) return;
  throw new NoKeyError(asker?.refused);
}

const fromSeed = (wallet: Wallet, path: string, address: (privateKey: Uint8Array) => string): string => {
  const key = deriveKey(wallet.seed, path);
  try {
    return address(key.privateKey);
  } finally {
    wipe(key.privateKey);
  }
};

/** The wallet's EVM address number `index` (the main one is number 0). Null when the session can name no other than the main one. */
export function evmAddressNumber(wallet: Wallet, index: number): string | null {
  if (wallet.split) return evmAddressAt(wallet.split.view.evm, index);
  if (holdsKey(wallet)) return fromSeed(wallet, evmPath(index), evmAddressFromPrivateKey);
  return index === 0 ? wallet.evm : null;
}
/** The wallet's Ethereum address number `index` on the branch of addresses used once. */
export function evmOnceAddressNumber(wallet: Wallet, index: number): string {
  if (wallet.split) return evmAddressAt(wallet.split.view.evmOnce, index);
  return fromSeed(wallet, evmOneTimePath(index), evmAddressFromPrivateKey);
}
/** The wallet's Tron address number `index`. */
export function tronAddressNumber(wallet: Wallet, index: number): string {
  if (wallet.split) return tronAddressAt(wallet.split.view.tron, index);
  return fromSeed(wallet, tronPath(index), tronAddressFromPrivateKey);
}

/** What finds the wallet's stealth payments and makes its stealth code: the viewing key and the two public keys. */
export function stealthLook(wallet: Wallet): Pick<StealthKeys, 'view' | 'spendPub' | 'viewPub'> {
  if (wallet.split) {
    const { stealthView, stealthSpendPub } = wallet.split.view;
    return { view: stealthView, spendPub: stealthSpendPub, viewPub: secp256k1.getPublicKey(stealthView, true) };
  }
  const keys = stealthKeys(wallet.seed);
  wipe(keys.spend);
  return { view: keys.view, spendPub: keys.spendPub, viewPub: keys.viewPub };
}

/** The keys of the wallet's address book on the server. */
export function syncKeysOf(wallet: Pick<Wallet, 'seed' | 'split'>): SyncKeys {
  if (wallet.split) {
    const { syncEnc, syncAuth } = wallet.split.view;
    const publicKey = secp256k1.getPublicKey(syncAuth, true);
    return { id: bytesToHex(sha256(publicKey)), enc: new Uint8Array(syncEnc), auth: new Uint8Array(syncAuth), publicKey: bytesToHex(publicKey) };
  }
  return syncKeys(wallet.seed);
}

export function openWallet(mnemonic: string, passphrase = ''): Wallet {
  const seed = mnemonicToSeed(mnemonic, passphrase);
  const evmKey = deriveKey(seed, evmPath(0));
  const btcKey = deriveKey(seed, bitcoinPath(NET.btc.network, 0));
  const tronKey = deriveKey(seed, tronPath(0));
  try {
    return {
      evm: evmAddressFromPrivateKey(evmKey.privateKey),
      btc: p2wpkhAddress(btcKey.publicKey, NET.btc.network),
      tron: tronAddressFromPrivateKey(tronKey.privateKey),
      seed,
    };
  } finally {
    wipe(evmKey.privateKey, btcKey.privateKey, tronKey.privateKey);
  }
}

export function closeWallet(wallet: Wallet): void {
  if (wallet.seed.length > 0) wipe(wallet.seed);
  if (wallet.secret) wipe(wallet.secret);
  if (wallet.split) {
    wipe(wallet.split.half);
    wipeView(wallet.split.view);
  }
}

/** Run `use` with the account's EVM private key, then wipe the key. */
export async function withEvmKey<T>(wallet: Wallet, use: (privateKey: Uint8Array) => T | Promise<T>): Promise<T> {
  await needKey(wallet);
  const key = deriveKey(wallet.seed, evmPath(0));
  try {
    return await use(key.privateKey);
  } finally {
    wipe(key.privateKey);
  }
}

/** Run `use` with the account's Bitcoin private key, then wipe the key. */
export async function withBitcoinKey<T>(wallet: Wallet, use: (privateKey: Uint8Array) => T | Promise<T>): Promise<T> {
  await needKey(wallet);
  const key = deriveKey(wallet.seed, bitcoinPath(NET.btc.network, 0));
  try {
    return await use(key.privateKey);
  } finally {
    wipe(key.privateKey);
  }
}

/** Run `use` with the account's Tron private key (or that of its Tron address number `index`), then wipe the key. */
export async function withTronKey<T>(wallet: Wallet, use: (privateKey: Uint8Array) => T | Promise<T>, index = 0): Promise<T> {
  await needKey(wallet);
  const key = deriveKey(wallet.seed, tronPath(index));
  try {
    return await use(key.privateKey);
  } finally {
    wipe(key.privateKey);
  }
}

export interface SelfTest {
  rng: boolean;
  core: boolean;
}

const VECTOR_PHRASE =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/**
 * Runs in the user's actual browser on every start: the random generator must
 * work, and the crypto core must reproduce published reference addresses. A
 * tampered or broken build fails here before it can create an account.
 */
export function selfTest(): SelfTest {
  let rng = false;
  let core = false;
  try {
    const a = secureRandomBytes(32);
    const b = secureRandomBytes(32);
    rng = a.some((byte, i) => byte !== b[i]);
  } catch {
    rng = false;
  }
  try {
    const w = openWallet(VECTOR_PHRASE);
    const main = p2wpkhAddress(deriveKey(w.seed, bitcoinPath('mainnet', 0)).publicKey, 'mainnet');
    closeWallet(w);
    core =
      w.evm === '0x9858EfFD232B4033E47d90003D41EC34EcaEda94' &&
      w.tron === 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH' &&
      main === 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';
  } catch {
    core = false;
  }
  return { rng, core };
}

/** Distinct random positions in 0..count-1, sorted. */
export function pickPositions(count: number, howMany: number): number[] {
  const picked = new Set<number>();
  while (picked.size < howMany) {
    const [byte] = secureRandomBytes(1);
    // Rejection sampling keeps the choice unbiased.
    if (byte !== undefined && byte < 256 - (256 % count)) picked.add(byte % count);
  }
  return [...picked].sort((a, b) => a - b);
}

/**
 * Sending money asks for the account password again. Nothing about the password
 * is stored on the device: while the session lasts, a salted hash of it is held
 * in memory next to the keys, only to tell a right password from a wrong one,
 * and it is dropped at sign-out. The keys sit in the same memory, so the hash
 * gives nothing to someone who can already read it.
 */
let sessionCheck: { salt: Uint8Array; hash: Uint8Array } | null = null;

function passwordHash(salt: Uint8Array, password: string): Uint8Array {
  const text = new TextEncoder().encode(normalizePassword(password));
  const material = new Uint8Array(salt.length + text.length);
  material.set(salt, 0);
  material.set(text, salt.length);
  try {
    return sha256(material);
  } finally {
    wipe(text, material);
  }
}

/** Called at sign-in with the password that just opened the key file. */
export function rememberPassword(password: string): void {
  const salt = secureRandomBytes(16);
  sessionCheck = { salt, hash: passwordHash(salt, password) };
}

/** Whether this is the password the session was opened with. False when nothing was remembered. */
export function isSessionPassword(password: string): boolean {
  if (!sessionCheck || password.length === 0) return false;
  const got = passwordHash(sessionCheck.salt, password);
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= (got[i] ?? 0) ^ (sessionCheck.hash[i] ?? 0);
  wipe(got);
  return diff === 0;
}

/** The session's password check, to be carried to the page that takes this session over, and put in place there. */
export const passwordCheckOut = (): { salt: string; hash: string } | null => (sessionCheck ? { salt: bytesToHex(sessionCheck.salt), hash: bytesToHex(sessionCheck.hash) } : null);
export function passwordCheckIn(check: { salt: string; hash: string }): void {
  const bytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
  sessionCheck = { salt: bytes(check.salt), hash: bytes(check.hash) };
}

export function forgetPassword(): void {
  if (sessionCheck) wipe(sessionCheck.salt, sessionCheck.hash);
  sessionCheck = null;
}
