// The seal: every bulletin can carry an Ed25519 signature from the issuing agency.
// Ghostlight ships with the agencies' public keys and checks seals fully offline,
// so a prankster with a speaker cannot fake an evacuation order, and copies passed
// phone-to-phone cannot be altered.

import * as ed from '@noble/ed25519';
import { fromHex, toHex } from './bytes';
import type { DecodedBulletin } from './bulletin';

export interface Issuer {
  id: number;
  name: string;
  publicKeyHex: string;
}

// DEMO ONLY. This secret key is public on purpose so judges and visitors can use the
// Station and see a valid seal. A real agency keeps its secret key offline (e.g. in an
// HSM) and only its public key is bundled into Ghostlight.
export const DEMO_SECRET_KEY_HEX = 'eeb63bb77197eb9e47d670db93837541c6d5d194d53b5d3368eb792a363926a0';

export const DEMO_ISSUER: Issuer = {
  id: 1,
  name: 'DEAD AIR Demo Emergency Office',
  publicKeyHex: 'c3b4530672a4b49eb0eaa5ad735bd8f56576f40f8c2debe4b907b114146ddd14',
};

export const TRUSTED_ISSUERS: Issuer[] = [DEMO_ISSUER];

export type SealStatus =
  | { state: 'sealed'; issuer: Issuer }
  | { state: 'broken'; reason: 'bad-signature' | 'unknown-issuer' }
  | { state: 'unsigned' };

export async function signBytes(message: Uint8Array, secretKeyHex: string): Promise<Uint8Array> {
  return ed.signAsync(message, fromHex(secretKeyHex));
}

export function randomSecretKeyHex(): string {
  return toHex(ed.utils.randomSecretKey());
}

export async function checkSeal(decoded: DecodedBulletin, trusted: Issuer[] = TRUSTED_ISSUERS): Promise<SealStatus> {
  if (!decoded.signed || !decoded.signature) return { state: 'unsigned' };
  const issuer = trusted.find((i) => i.id === decoded.bulletin.issuerId);
  if (!issuer) return { state: 'broken', reason: 'unknown-issuer' };
  try {
    const ok = await ed.verifyAsync(decoded.signature, decoded.signedBytes, fromHex(issuer.publicKeyHex));
    return ok ? { state: 'sealed', issuer } : { state: 'broken', reason: 'bad-signature' };
  } catch {
    return { state: 'broken', reason: 'bad-signature' };
  }
}
