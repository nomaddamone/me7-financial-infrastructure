import { afterEach, describe, expect, it } from 'vitest';
import { cardWordsProof, deriveKey, entropyToPhrase, evmAddressFromPrivateKey, evmPath, generateEntropy, mnemonicToSeed, newCardWords, normalizeCardWords, splitSecret, viewOf } from '../src/core/index.ts';
import { closeWallet, dropKey, evmAddressNumber, evmOnceAddressNumber, holdsKey, needKey, NoKeyError, openView, openWallet, ownsKey, putKey, setKeyAsker, stealthLook, syncKeysOf, tronAddressNumber, withEvmKey } from '../src/app/wallet.ts';
import { NET } from '../src/net/endpoints.ts';
import { openSession, sealSession } from '../src/app/confirm-note.ts';

const FAST = { kdf: { m: 256, t: 1, p: 1 } };

function account() {
  const secret = generateEntropy(256);
  const phrase = entropyToPhrase(secret);
  const { a, b } = splitSecret(secret);
  const view = viewOf(mnemonicToSeed(phrase), NET.btc.network);
  return { secret, phrase, a, b, view };
}

describe('a session that holds one half of its key', () => {
  afterEach(() => setKeyAsker(null));

  it('shows the same account as the whole key and holds nothing that signs', () => {
    const { phrase, a, view } = account();
    const whole = openWallet(phrase);
    const half = openView(a, view);
    expect([half.evm, half.btc, half.tron]).toEqual([whole.evm, whole.btc, whole.tron]);
    expect(holdsKey(half)).toBe(false);
    expect(ownsKey(half)).toBe(true);
    for (const i of [0, 1, 5]) {
      expect(evmAddressNumber(half, i)).toBe(evmAddressNumber(whole, i));
      expect(evmOnceAddressNumber(half, i)).toBe(evmOnceAddressNumber(whole, i));
      expect(tronAddressNumber(half, i)).toBe(tronAddressNumber(whole, i));
    }
    expect(stealthLook(half)).toEqual(stealthLook(whole));
    expect(syncKeysOf(half)).toEqual(syncKeysOf(whole));
  });

  it('signs only while the other half is there, and refuses a half that is not its own', async () => {
    const { phrase, a, b, view, secret } = account();
    const wallet = openView(a, view);
    await expect(withEvmKey(wallet, () => 1)).rejects.toBeInstanceOf(NoKeyError);
    expect(putKey(wallet, generateEntropy(256))).toBe(false);
    expect(holdsKey(wallet)).toBe(false);
    expect(putKey(wallet, b)).toBe(true);
    expect(wallet.secret).toEqual(secret);
    const address = await withEvmKey(wallet, (key) => evmAddressFromPrivateKey(key));
    expect(address).toBe(evmAddressFromPrivateKey(deriveKey(mnemonicToSeed(phrase), evmPath(0)).privateKey));
    dropKey(wallet);
    expect(holdsKey(wallet)).toBe(false);
    expect(wallet.secret).toBeUndefined();
    await expect(needKey(wallet)).rejects.toBeInstanceOf(NoKeyError);
    // With the page's asker in place a key that was taken apart is asked for again.
    setKeyAsker({ ask: async (w) => putKey(w, b), refused: 'refused' });
    await expect(withEvmKey(wallet, () => 7)).resolves.toBe(7);
    dropKey(wallet);
    setKeyAsker({ ask: async () => false, refused: 'refused' });
    await expect(needKey(wallet)).rejects.toThrow('refused');
    closeWallet(wallet);
  });

  it('never takes the key away from a session that holds a whole one', () => {
    const wallet = openWallet(account().phrase);
    dropKey(wallet);
    expect(holdsKey(wallet)).toBe(true);
  });
});

describe('the card’s words', () => {
  it('are six words of the list, fresh each time, and stretch to the same proof only for the same account', async () => {
    const words = newCardWords();
    expect(words.split(' ')).toHaveLength(6);
    expect(normalizeCardWords(`  ${words.toUpperCase().replace(/ /g, '   ')} `)).toBe(words);
    expect(normalizeCardWords('one two three')).toBeNull();
    expect(normalizeCardWords(`${words} extra`)).toBeNull();
    expect(newCardWords()).not.toBe(words);
    const proof = await cardWordsProof(words, 'a'.repeat(64), FAST);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(await cardWordsProof(words, 'a'.repeat(64), FAST)).toBe(proof);
    expect(await cardWordsProof(words, 'b'.repeat(64), FAST)).not.toBe(proof);
  });
});

describe('the note a confirmation leaves', () => {
  it('opens the session again only with its own key and the right other half', async () => {
    const { a, b, view, secret } = account();
    const wallet = openView(a, view);
    const box = generateEntropy(256);
    const sealed = await sealSession(wallet, box);
    expect(sealed).not.toContain([...a].map((x) => x.toString(16).padStart(2, '0')).join(''));
    const again = await openSession(sealed, box, b);
    expect(again?.evm).toBe(wallet.evm);
    expect(again && holdsKey(again)).toBe(true);
    expect(again?.secret).toEqual(secret);
    expect(await openSession(sealed, generateEntropy(256), b)).toBeNull();
    expect(await openSession(sealed, box, generateEntropy(256))).toBeNull();
    expect(await openSession(`${sealed.slice(0, -2)}00`, box, b)).toBeNull();
    expect(await openSession('', box, b)).toBeNull();
  });
});
