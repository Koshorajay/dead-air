import { describe, expect, it } from 'vitest';
import { decodeBulletin, encodeBulletin, encodeSignedPart } from '../src/shared/bulletin';
import { demoBulletin } from '../src/shared/scenario';
import { DEMO_SECRET_KEY_HEX, checkSeal, randomSecretKeyHex, signBytes } from '../src/shared/seal';

const b = demoBulletin([35.5951, -82.5515], Date.UTC(2026, 11, 4, 14, 7));

async function sealed(secretHex: string, issuerId = b.issuerId) {
  const bulletin = { ...b, issuerId };
  const sig = await signBytes(encodeSignedPart(bulletin, true), secretHex);
  return encodeBulletin(bulletin, sig);
}

describe('seal', () => {
  it('accepts a bulletin sealed by a trusted issuer', async () => {
    const status = await checkSeal(decodeBulletin(await sealed(DEMO_SECRET_KEY_HEX)));
    expect(status.state).toBe('sealed');
  });

  it('flags a forged seal', async () => {
    const status = await checkSeal(decodeBulletin(await sealed(randomSecretKeyHex())));
    expect(status).toEqual({ state: 'broken', reason: 'bad-signature' });
  });

  it('flags an unknown issuer', async () => {
    const status = await checkSeal(decodeBulletin(await sealed(DEMO_SECRET_KEY_HEX, 999)));
    expect(status).toEqual({ state: 'broken', reason: 'unknown-issuer' });
  });

  it('reports unsigned bulletins', async () => {
    expect((await checkSeal(decodeBulletin(encodeBulletin(b)))).state).toBe('unsigned');
  });

  it('breaks when the signature is tampered with', async () => {
    const bytes = await sealed(DEMO_SECRET_KEY_HEX);
    bytes[bytes.length - 5] ^= 0x10;
    expect((await checkSeal(decodeBulletin(bytes))).state).toBe('broken');
  });
});
