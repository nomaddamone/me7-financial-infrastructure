import { packView, unpackView } from '../core/split.ts';
import { secureRandomBytes, wipe } from '../core/index.ts';
import { openView, passwordCheckIn, passwordCheckOut, putKey, type Wallet } from './wallet.ts';

/**
 * The session as the note of a confirmation carries it (see confirm.tsx): this page's half, the view and the
 * password check, sealed with a key made for one asking.
 */
export const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (x) => parseInt(x, 16));
const boxKey = (box: Uint8Array) => crypto.subtle.importKey('raw', new Uint8Array(box), 'AES-GCM', false, ['encrypt', 'decrypt']);
const BOUND = new TextEncoder().encode('me7 confirm note 1');

/** The session as the note carries it, sealed with the asking's own key. */
export async function sealSession(wallet: Wallet, box: Uint8Array): Promise<string> {
  if (!wallet.split) return '';
  const plain = new TextEncoder().encode(JSON.stringify({ half: hex(wallet.split.half), view: hex(packView(wallet.split.view)), check: passwordCheckOut() }));
  const iv = secureRandomBytes(12);
  try {
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: BOUND }, await boxKey(box), plain);
    return hex(iv) + hex(new Uint8Array(sealed));
  } finally {
    wipe(plain);
  }
}
/** Open the note's session with the key the service gave back, and put the key together with the other half. Null when any of it does not fit. */
export async function openSession(sealed: string, box: Uint8Array, other: Uint8Array): Promise<Wallet | null> {
  try {
    if (!/^[0-9a-f]{56,}$/.test(sealed)) return null;
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unhex(sealed.slice(0, 24)), additionalData: BOUND }, await boxKey(box), unhex(sealed.slice(24))));
    const s = JSON.parse(new TextDecoder().decode(plain)) as { half: string; view: string; check: { salt: string; hash: string } | null };
    wipe(plain);
    const wallet = openView(unhex(s.half), unpackView(unhex(s.view)));
    if (!putKey(wallet, other)) return null;
    if (s.check) passwordCheckIn(s.check);
    return wallet;
  } catch {
    return null;
  }
}
