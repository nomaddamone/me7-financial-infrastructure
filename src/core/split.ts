import { HDKey } from '@scure/bip32';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { argon2idAsync } from '@noble/hashes/argon2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { p2wpkhAddress } from './bitcoin.ts';
import { secureRandomBytes, wipe } from './entropy.ts';
import { toChecksumAddress } from './evm.ts';
import type { BitcoinNetwork } from './hd.ts';
import { DEFAULT_KDF, findKeyBlob, KeyfileError, MAX_CARRIER_BYTES, openSecret, passwordKey, type KdfOptions, type KdfParams } from './keyfile.ts';
import { stealthKeys } from './stealth.ts';
import { syncKeys } from './sync.ts';
import { tronAddressFromPublicKey } from './tron.ts';

/**
 * A key kept in two halves.
 *
 * The account's 32-byte master secret (the same one the 24 words spell) is cut in two:
 *
 *   half A = 32 random bytes                 kept in the key file, under the password
 *   half B = secret XOR half A               kept by me7's server
 *
 * Either half alone is 32 random bytes and says nothing about the secret: this is a one-time pad,
 * not a cipher that could be broken. The secret exists only where both halves meet, which is in
 * the browser, for the length of one signature.
 *
 * Beside half A the file holds what is needed to look at the account without being able to spend
 * from it: the public halves of the branches its addresses come from, the key that finds stealth
 * payments (it cannot move them), and the keys of the address book kept on the server. So the file
 * and its password open the account for reading, and nothing more.
 *
 *   file = carrier || view nonce (12) || AES-256-GCM(view) (389 + 16) || salt (16) || nonce (12) || AES-256-GCM(half A) (32 + 16)
 *
 * The last 76 bytes have the shape of an ordinary key (keyfile.ts), and the password is stretched
 * once, with the same parameters. What tells a half from a whole key is what the encryption is
 * bound to, so neither can be passed off as the other, and without the password the file still
 * says nothing about which it holds.
 */

const SECRET_BYTES = 32;
const SALT_BYTES = 16;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HALF_BLOB_BYTES = SALT_BYTES + NONCE_BYTES + SECRET_BYTES + TAG_BYTES;
const BRANCH_BYTES = 33 + 32;
export const VIEW_BYTES = BRANCH_BYTES * 4 + 32 + 33 + 32 + 32;
const VIEW_BLOB_BYTES = NONCE_BYTES + VIEW_BYTES + TAG_BYTES;
export const SPLIT_BLOB_BYTES = VIEW_BLOB_BYTES + HALF_BLOB_BYTES;

const copy = (bytes: Uint8Array) => new Uint8Array(bytes);

export interface Halves {
  /** Stays with the owner, in the key file. */
  a: Uint8Array;
  /** Goes to the server. */
  b: Uint8Array;
}

/** Cut the master secret in two. The first half is fresh randomness, so the same secret is cut differently every time. */
export function splitSecret(secret: Uint8Array): Halves {
  if (secret.length !== SECRET_BYTES) throw new RangeError('splitSecret: secret must be 32 bytes');
  const a = secureRandomBytes(SECRET_BYTES);
  const b = new Uint8Array(SECRET_BYTES);
  for (let i = 0; i < SECRET_BYTES; i++) b[i] = (secret[i] ?? 0) ^ (a[i] ?? 0);
  return { a, b };
}

/** Put the two halves together. The caller wipes the result. */
export function joinSecret(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length !== SECRET_BYTES || b.length !== SECRET_BYTES) throw new RangeError('joinSecret: each half must be 32 bytes');
  const secret = new Uint8Array(SECRET_BYTES);
  for (let i = 0; i < SECRET_BYTES; i++) secret[i] = (a[i] ?? 0) ^ (b[i] ?? 0);
  return secret;
}

/** The public half of a branch: enough to name every address under it, not enough to spend from any. */
export interface Branch {
  publicKey: Uint8Array;
  chainCode: Uint8Array;
}

/** What opens an account for reading. */
export interface View {
  /** m/44'/60'/0'/0: the main address (number 0) and the ones payments rotate through. */
  evm: Branch;
  /** m/44'/60'/1'/0: Ethereum addresses used once. */
  evmOnce: Branch;
  /** m/44'/195'/0'/0 */
  tron: Branch;
  /** m/84'/coin'/0'/0 of the network the view was made for. */
  btc: Branch;
  /** The stealth viewing key (private: it finds payments, it cannot move them) and the public spending key. */
  stealthView: Uint8Array;
  stealthSpendPub: Uint8Array;
  /** The address book's keys (sync.ts): they move no money. */
  syncEnc: Uint8Array;
  syncAuth: Uint8Array;
}

const BRANCHES = {
  evm: "m/44'/60'/0'/0",
  evmOnce: "m/44'/60'/1'/0",
  tron: "m/44'/195'/0'/0",
} as const;
const btcBranch = (network: BitcoinNetwork) => `m/84'/${network === 'mainnet' ? 0 : 1}'/0'/0`;

function branchOf(root: HDKey, path: string): Branch {
  const node = root.derive(path);
  if (!node.publicKey || !node.chainCode) throw new Error('derivation produced no key');
  const out = { publicKey: copy(node.publicKey), chainCode: copy(node.chainCode) };
  node.wipePrivateData();
  return out;
}

/** Everything the account shows, taken from its seed once, when the key is cut. */
export function viewOf(seed: Uint8Array, network: BitcoinNetwork): View {
  if (seed.length !== 64) throw new RangeError('viewOf: seed must be 64 bytes');
  const root = HDKey.fromMasterSeed(seed);
  const stealth = stealthKeys(seed);
  const sync = syncKeys(seed);
  try {
    return {
      evm: branchOf(root, BRANCHES.evm),
      evmOnce: branchOf(root, BRANCHES.evmOnce),
      tron: branchOf(root, BRANCHES.tron),
      btc: branchOf(root, btcBranch(network)),
      stealthView: copy(stealth.view),
      stealthSpendPub: copy(stealth.spendPub),
      syncEnc: copy(sync.enc),
      syncAuth: copy(sync.auth),
    };
  } finally {
    wipe(stealth.spend, stealth.view, sync.enc, sync.auth);
    root.wipePrivateData();
  }
}

/** The public key number `index` under a branch, compressed. */
export function branchKey(branch: Branch, index: number): Uint8Array {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new RangeError('index must be an integer in 0..2^31-1');
  const child = new HDKey({ publicKey: branch.publicKey, chainCode: branch.chainCode }).deriveChild(index);
  if (!child.publicKey) throw new Error('derivation produced no key');
  return child.publicKey;
}

const uncompressed = (publicKey: Uint8Array) => secp256k1.Point.fromBytes(publicKey).toBytes(false);

export function evmAddressAt(branch: Branch, index: number): string {
  return toChecksumAddress(bytesToHex(keccak_256(uncompressed(branchKey(branch, index)).subarray(1)).subarray(12)));
}
export function tronAddressAt(branch: Branch, index: number): string {
  return tronAddressFromPublicKey(uncompressed(branchKey(branch, index)));
}
export function btcAddressAt(branch: Branch, index: number, network: BitcoinNetwork): string {
  return p2wpkhAddress(branchKey(branch, index), network);
}

const VIEW_PARTS = [33, 32, 33, 32, 33, 32, 33, 32, 32, 33, 32, 32] as const;

function packView(view: View): Uint8Array {
  const parts = [view.evm.publicKey, view.evm.chainCode, view.evmOnce.publicKey, view.evmOnce.chainCode, view.tron.publicKey, view.tron.chainCode, view.btc.publicKey, view.btc.chainCode, view.stealthView, view.stealthSpendPub, view.syncEnc, view.syncAuth];
  const out = new Uint8Array(VIEW_BYTES);
  let at = 0;
  parts.forEach((part, i) => {
    if (part.length !== VIEW_PARTS[i]) throw new KeyfileError('bad-input', 'Malformed view');
    out.set(part, at);
    at += part.length;
  });
  return out;
}

function unpackView(bytes: Uint8Array): View {
  if (bytes.length !== VIEW_BYTES) throw new KeyfileError('bad-input', 'Malformed view');
  let at = 0;
  const take = (n: number) => copy(bytes.subarray(at, (at += n)));
  const branch = (): Branch => ({ publicKey: take(33), chainCode: take(32) });
  return { evm: branch(), evmOnce: branch(), tron: branch(), btc: branch(), stealthView: take(32), stealthSpendPub: take(33), syncEnc: take(32), syncAuth: take(32) };
}

export function wipeView(view: View): void {
  wipe(view.stealthView, view.syncEnc, view.syncAuth);
}

// What each piece is bound to. A whole key is bound to "me7 key 2 …" (keyfile.ts), so the same bytes never open as both.
const bind = (what: 'half' | 'view', kdf: KdfParams) => utf8ToBytes(`me7 ${what} 1 argon2id ${kdf.m} ${kdf.t} ${kdf.p}`);

/** Seal half A and the view with a password. Returns what is appended to the carrier. */
export async function sealSplit(half: Uint8Array, view: View, password: string, opts: KdfOptions = {}): Promise<Uint8Array> {
  if (half.length !== SECRET_BYTES) throw new KeyfileError('bad-input', 'Half must be 32 bytes');
  if (password.length === 0) throw new KeyfileError('bad-input', 'Password must not be empty');
  const kdf = opts.kdf ?? DEFAULT_KDF;
  const salt = secureRandomBytes(SALT_BYTES);
  const nonce = secureRandomBytes(NONCE_BYTES);
  const viewNonce = secureRandomBytes(NONCE_BYTES);
  const key = await passwordKey(password, salt, kdf, opts.onProgress);
  const plain = packView(view);
  try {
    const sealedView = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: copy(viewNonce), additionalData: bind('view', kdf) }, key, copy(plain));
    const sealedHalf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: copy(nonce), additionalData: bind('half', kdf) }, key, copy(half));
    const blob = new Uint8Array(SPLIT_BLOB_BYTES);
    blob.set(viewNonce, 0);
    blob.set(new Uint8Array(sealedView), NONCE_BYTES);
    blob.set(salt, VIEW_BLOB_BYTES);
    blob.set(nonce, VIEW_BLOB_BYTES + SALT_BYTES);
    blob.set(new Uint8Array(sealedHalf), VIEW_BLOB_BYTES + SALT_BYTES + NONCE_BYTES);
    return blob;
  } finally {
    wipe(plain);
  }
}

/** Build the file to save: the split blob on its own, or appended to a carrier file. */
export function packSplitFile(blob: Uint8Array, carrier: Uint8Array = new Uint8Array(0)): Uint8Array {
  if (blob.length !== SPLIT_BLOB_BYTES) throw new KeyfileError('bad-input', 'Malformed key blob');
  if (carrier.length > MAX_CARRIER_BYTES) throw new KeyfileError('too-large', 'Carrier file is too large');
  const out = new Uint8Array(carrier.length + blob.length);
  out.set(carrier, 0);
  out.set(blob, carrier.length);
  return out;
}

export interface OpenedHalf {
  half: Uint8Array;
  view: View;
}

/**
 * Try the end of a file as a split key. Null when it is not one under this password: then it may
 * still be a whole key, which the caller tries next. `key` lets the caller stretch the password once for both.
 */
export async function openSplit(file: Uint8Array, password: string, opts: KdfOptions & { key?: CryptoKey } = {}): Promise<OpenedHalf | null> {
  if (file.length < SPLIT_BLOB_BYTES) return null;
  const kdf = opts.kdf ?? DEFAULT_KDF;
  const blob = file.subarray(file.length - SPLIT_BLOB_BYTES);
  const halfBlob = blob.subarray(VIEW_BLOB_BYTES);
  const key = opts.key ?? (await passwordKey(password, halfBlob.subarray(0, SALT_BYTES), kdf, opts.onProgress));
  let half: Uint8Array;
  try {
    half = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: copy(halfBlob.subarray(SALT_BYTES, SALT_BYTES + NONCE_BYTES)), additionalData: bind('half', kdf) }, key, copy(halfBlob.subarray(SALT_BYTES + NONCE_BYTES))));
  } catch {
    return null;
  }
  try {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: copy(blob.subarray(0, NONCE_BYTES)), additionalData: bind('view', kdf) }, key, copy(blob.subarray(NONCE_BYTES, VIEW_BLOB_BYTES))));
    const view = unpackView(plain);
    wipe(plain);
    return { half, view };
  } catch {
    wipe(half);
    // The half opened and what stands before it did not: the file was cut or changed.
    throw new KeyfileError('not-a-keyfile', 'The key in this file is damaged');
  }
}

export type OpenedKey = { kind: 'whole'; secret: Uint8Array } | ({ kind: 'half' } & OpenedHalf);

/**
 * Open a key file, whichever it holds: a whole key or one half with its view. The password is stretched
 * once. Throws KeyfileError('wrong-password') when the file holds neither under this password.
 */
export async function openKeyfile(file: Uint8Array, password: string, opts: KdfOptions = {}): Promise<OpenedKey> {
  const blob = findKeyBlob(file);
  // The first format names itself and stretches by its own header.
  if (blob.length !== HALF_BLOB_BYTES) return { kind: 'whole', secret: await openSecret(blob, password, opts) };
  const kdf = opts.kdf ?? DEFAULT_KDF;
  const key = await passwordKey(password, blob.subarray(0, SALT_BYTES), kdf, opts.onProgress);
  try {
    return { kind: 'whole', secret: await openSecret(blob, password, { kdf, key }) };
  } catch (e) {
    if (!(e instanceof KeyfileError) || e.code !== 'wrong-password') throw e;
    const half = await openSplit(file, password, { kdf, key });
    if (!half) throw e;
    return { kind: 'half', ...half };
  }
}

/**
 * What half A is to the server, which never sees it: the name the other half is kept under and the key
 * that signs every request about it. Both come from half A alone, so whoever opens the file can ask,
 * and nobody else can; the name is unrelated to any address of the account.
 */
export interface SplitAuth {
  /** 64 hex characters. */
  id: string;
  key: Uint8Array;
  /** Compressed, as hex. */
  publicKey: string;
}

export function splitAuth(half: Uint8Array): SplitAuth {
  if (half.length !== SECRET_BYTES) throw new RangeError('splitAuth: half must be 32 bytes');
  const key = hkdf(sha256, half, undefined, utf8ToBytes('me7 split auth v1'), 32);
  const publicKey = secp256k1.getPublicKey(key, true);
  return { id: bytesToHex(sha256(publicKey)), key, publicKey: bytesToHex(publicKey) };
}

/**
 * Every request about the other half is signed: the action, whose half it is, the moment (milliseconds,
 * which the server takes only if it is near its own clock and later than the last one it took), and the
 * request's own fields in their order. So a request cannot be made by one who has not opened the file,
 * cannot be used for another action, and cannot be sent a second time.
 */
function splitDigest(action: string, id: string, at: number, fields: readonly string[]): Uint8Array {
  return sha256(utf8ToBytes(`me7 split 1\n${action}\n${id}\n${at}\n${fields.join('\n')}`));
}

/**
 * What a wallet signs when it changes what its confirming card watches: one short line standing for the whole
 * list, since a signed field is short. The service works the same line out from what it was sent.
 */
export const watchDigest = (a: { addresses: readonly string[]; main: string; name?: string; lang: string; zone: number }): string =>
  bytesToHex(sha256(utf8ToBytes(`me7 watch 1\n${a.addresses.map((x) => x.toLowerCase()).join(',')}\n${a.main.toLowerCase()}\n${a.name ?? ''}\n${a.lang}\n${a.zone}`)));

export function signSplit(auth: SplitAuth, action: string, at: number, fields: readonly string[]): string {
  return bytesToHex(secp256k1.sign(splitDigest(action, auth.id, at, fields), auth.key, { prehash: false }));
}

export function verifySplit(id: string, publicKey: string, action: string, at: number, fields: readonly string[], signature: string): boolean {
  try {
    if (!/^[0-9a-f]{64}$/.test(id) || !/^0[23][0-9a-f]{64}$/.test(publicKey) || !/^[0-9a-f]{128}$/.test(signature) || !Number.isSafeInteger(at)) return false;
    const key = hexToBytes(publicKey);
    if (bytesToHex(sha256(key)) !== id) return false;
    return secp256k1.verify(hexToBytes(signature), splitDigest(action, id, at, fields), key, { prehash: false });
  } catch {
    return false;
  }
}

/** How many words the card is re-issued by. Six of 2048 are 66 bits: beyond guessing, short enough to write under the 24. */
export const CARD_WORDS = 6;

/** Fresh words for the card: each drawn evenly from the list the 24 words come from, and related to them in no way. */
export function newCardWords(): string {
  const words: string[] = [];
  while (words.length < CARD_WORDS) {
    const [hi, lo] = secureRandomBytes(2);
    // 16 bits hold the list 32 times over exactly, so every word is as likely as any other.
    const word = wordlist[(((hi ?? 0) << 8) | (lo ?? 0)) % 2048];
    if (word) words.push(word);
  }
  return words.join(' ');
}

/** The card's words as they are compared: lower case, one space apart. Null when they are not six words of the list. */
export function normalizeCardWords(text: string): string | null {
  const words = text.normalize('NFKD').toLowerCase().trim().split(/\s+/);
  return words.length === CARD_WORDS && words.every((w) => wordlist.includes(w)) ? words.join(' ') : null;
}

/**
 * What the server is shown in place of the card's words: they are stretched here, with the account's
 * name on the server as the salt, and only the result leaves the page. The server keeps a hash of it,
 * so it never holds the words, and what it holds cannot be turned back into them by guessing.
 */
export async function cardWordsProof(words: string, id: string, opts: KdfOptions = {}): Promise<string> {
  const kdf = opts.kdf ?? DEFAULT_KDF;
  const text = utf8ToBytes(words);
  try {
    return bytesToHex(await argon2idAsync(text, utf8ToBytes(`me7 card words 1 ${id}`), { m: kdf.m, t: kdf.t, p: kdf.p, dkLen: 32, onProgress: opts.onProgress }));
  } finally {
    wipe(text);
  }
}
