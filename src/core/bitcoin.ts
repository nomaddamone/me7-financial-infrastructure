import { ripemd160 } from '@noble/hashes/legacy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bech32 } from '@scure/base';
import type { BitcoinNetwork } from './hd.ts';

const HRP: Record<BitcoinNetwork, string> = { mainnet: 'bc', testnet: 'tb' };

/** Native SegWit (P2WPKH, bc1q…) address from a compressed public key. */
export function p2wpkhAddress(publicKey: Uint8Array, network: BitcoinNetwork): string {
  if (publicKey.length !== 33 || (publicKey[0] !== 2 && publicKey[0] !== 3)) {
    throw new Error('p2wpkhAddress: expected a 33-byte compressed public key');
  }
  const program = ripemd160(sha256(publicKey));
  const words = [0, ...bech32.toWords(program)];
  return bech32.encode(HRP[network], words);
}

/** The twenty bytes inside a native SegWit address (P2WPKH, bc1q…), or null for any other kind of address or another network's. */
export function p2wpkhProgram(address: string, network: BitcoinNetwork): Uint8Array | null {
  try {
    const { prefix, words } = bech32.decode(address as `${string}1${string}`);
    if (prefix !== HRP[network] || words[0] !== 0) return null;
    const program = bech32.fromWords(words.slice(1));
    return program.length === 20 ? Uint8Array.from(program) : null;
  } catch {
    return null;
  }
}

/** The native SegWit address that holds these twenty bytes. */
export function p2wpkhFromProgram(program: Uint8Array, network: BitcoinNetwork): string {
  if (program.length !== 20) throw new Error('p2wpkhFromProgram: expected twenty bytes');
  return bech32.encode(HRP[network], [0, ...bech32.toWords(program)]);
}
