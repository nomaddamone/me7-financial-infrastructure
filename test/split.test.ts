import { describe, expect, it } from 'vitest';
import {
  bitcoinPath,
  btcAddressAt,
  deriveKey,
  entropyToPhrase,
  evmAddressAt,
  evmAddressFromPrivateKey,
  evmOneTimePath,
  evmPath,
  findKeyBlob,
  generateEntropy,
  joinSecret,
  KeyfileError,
  mnemonicToSeed,
  openKeyfile,
  openSecret,
  openSplit,
  p2wpkhAddress,
  packKeyfile,
  packSplitFile,
  sealSecret,
  sealSplit,
  SPLIT_BLOB_BYTES,
  splitAuth,
  splitSecret,
  tronAddressAt,
  tronAddressFromPrivateKey,
  tronPath,
  viewOf,
} from '../src/core/index.ts';
import { stealthKeys } from '../src/core/stealth.ts';
import { syncKeys } from '../src/core/sync.ts';

const FAST = { kdf: { m: 256, t: 1, p: 1 } };
const seedOf = (secret: Uint8Array) => mnemonicToSeed(entropyToPhrase(secret));

describe('a key in two halves', () => {
  it('gives the secret back from both halves and from nothing less', () => {
    const secret = generateEntropy(256);
    const { a, b } = splitSecret(secret);
    expect(joinSecret(a, b)).toEqual(secret);
    expect(a).not.toEqual(secret);
    expect(b).not.toEqual(secret);
    // The same secret is cut differently every time, so two cuts cannot be compared.
    const again = splitSecret(secret);
    expect(again.a).not.toEqual(a);
    expect(again.b).not.toEqual(b);
    expect(() => joinSecret(a, b.subarray(1))).toThrow();
  });

  it('names the same addresses from the view as from the seed', () => {
    const seed = seedOf(generateEntropy(256));
    const view = viewOf(seed, 'mainnet');
    for (const i of [0, 1, 7, 250]) {
      expect(evmAddressAt(view.evm, i)).toBe(evmAddressFromPrivateKey(deriveKey(seed, evmPath(i)).privateKey));
      expect(evmAddressAt(view.evmOnce, i)).toBe(evmAddressFromPrivateKey(deriveKey(seed, evmOneTimePath(i)).privateKey));
      expect(tronAddressAt(view.tron, i)).toBe(tronAddressFromPrivateKey(deriveKey(seed, tronPath(i)).privateKey));
      expect(btcAddressAt(view.btc, i, 'mainnet')).toBe(p2wpkhAddress(deriveKey(seed, bitcoinPath('mainnet', i)).publicKey, 'mainnet'));
    }
    const testnet = viewOf(seed, 'testnet');
    expect(btcAddressAt(testnet.btc, 0, 'testnet')).toBe(p2wpkhAddress(deriveKey(seed, bitcoinPath('testnet', 0)).publicKey, 'testnet'));
  });

  it('reproduces the published reference addresses from a view', () => {
    const view = viewOf(mnemonicToSeed('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'), 'mainnet');
    expect(evmAddressAt(view.evm, 0)).toBe('0x9858EfFD232B4033E47d90003D41EC34EcaEda94');
    expect(tronAddressAt(view.tron, 0)).toBe('TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH');
    expect(btcAddressAt(view.btc, 0, 'mainnet')).toBe('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
  });

  it('carries the stealth viewing key and the address book keys, and no key that spends', () => {
    const seed = seedOf(generateEntropy(256));
    const view = viewOf(seed, 'mainnet');
    const stealth = stealthKeys(seed);
    const sync = syncKeys(seed);
    expect(view.stealthView).toEqual(stealth.view);
    expect(view.stealthSpendPub).toEqual(stealth.spendPub);
    expect(view.syncEnc).toEqual(sync.enc);
    expect(view.syncAuth).toEqual(sync.auth);
    const all: Uint8Array[] = [view.evm, view.evmOnce, view.tron, view.btc].flatMap((v) => [v.publicKey, v.chainCode]).concat([view.stealthView, view.stealthSpendPub, view.syncEnc, view.syncAuth]);
    const has = (secret: Uint8Array) => all.some((part) => part.length === secret.length && part.every((x, i) => x === secret[i]));
    expect(has(stealth.spend)).toBe(false);
    for (const path of [evmPath(0), evmPath(3), evmOneTimePath(0), tronPath(0), bitcoinPath('mainnet', 0)]) expect(has(deriveKey(seed, path).privateKey)).toBe(false);
  });

  it('round-trips the half and the view through a file', async () => {
    const secret = generateEntropy(256);
    const { a } = splitSecret(secret);
    const view = viewOf(seedOf(secret), 'mainnet');
    const blob = await sealSplit(a, view, 'correct horse', FAST);
    expect(blob).toHaveLength(SPLIT_BLOB_BYTES);
    const carrier = Uint8Array.from({ length: 5000 }, (_, i) => i % 251);
    const file = packSplitFile(blob, carrier);
    expect(file.subarray(0, carrier.length)).toEqual(carrier);
    const opened = await openSplit(file, 'correct horse', FAST);
    expect(opened?.half).toEqual(a);
    expect(opened?.view).toEqual(view);
    expect(await openSplit(file, 'wrong horse', FAST)).toBeNull();
    expect(await openSplit(carrier, 'correct horse', FAST)).toBeNull();
  });

  it('never opens a half as a whole key, nor a whole key as a half', async () => {
    const secret = generateEntropy(256);
    const { a } = splitSecret(secret);
    const half = packSplitFile(await sealSplit(a, viewOf(seedOf(secret), 'mainnet'), 'pw', FAST));
    await expect(openSecret(findKeyBlob(half), 'pw', FAST)).rejects.toBeInstanceOf(KeyfileError);
    const whole = packKeyfile(await sealSecret(secret, 'pw', FAST), new Uint8Array(600));
    expect(await openSplit(whole, 'pw', FAST)).toBeNull();
  });

  it('opens either kind of file with one stretching of the password', async () => {
    const secret = generateEntropy(256);
    const { a } = splitSecret(secret);
    const view = viewOf(seedOf(secret), 'mainnet');
    const half = packSplitFile(await sealSplit(a, view, 'pw', FAST), new Uint8Array(300));
    const whole = packKeyfile(await sealSecret(secret, 'pw', FAST), new Uint8Array(300));
    let stretched = 0;
    const counted = { ...FAST, onProgress: (f: number) => void (f === 1 && stretched++) };
    expect(await openKeyfile(whole, 'pw', counted)).toEqual({ kind: 'whole', secret });
    expect(await openKeyfile(half, 'pw', counted)).toEqual({ kind: 'half', half: a, view });
    expect(stretched).toBeLessThanOrEqual(2);
    await expect(openKeyfile(half, 'other', FAST)).rejects.toMatchObject({ code: 'wrong-password' });
    await expect(openKeyfile(whole, 'other', FAST)).rejects.toMatchObject({ code: 'wrong-password' });
  });

  it('refuses a file whose view was changed', async () => {
    const secret = generateEntropy(256);
    const { a } = splitSecret(secret);
    const file = packSplitFile(await sealSplit(a, viewOf(seedOf(secret), 'mainnet'), 'pw', FAST));
    file[20] = (file[20] ?? 0) ^ 1;
    await expect(openSplit(file, 'pw', FAST)).rejects.toBeInstanceOf(KeyfileError);
  });

  it('derives the server name and signing key from the half alone', () => {
    const { a, b } = splitSecret(generateEntropy(256));
    const auth = splitAuth(a);
    expect(auth.id).toMatch(/^[0-9a-f]{64}$/);
    expect(splitAuth(a)).toEqual(auth);
    expect(splitAuth(b).id).not.toBe(auth.id);
  });
});
