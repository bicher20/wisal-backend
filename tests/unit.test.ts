import { describe, expect, it } from 'vitest';
import { moroccanPhone } from '../src/modules/auth/auth.schema.js';
import { assertSafeKey, LocalStorageDriver } from '../src/shared/storage/storage.js';
import { generateOtp, generateReferralCode } from '../src/shared/utils/crypto.js';
import { rm } from 'node:fs/promises';

describe('téléphone marocain', () => {
  it.each([
    ['0612345678', '+212612345678'],
    ['06 12 34 56 78', '+212612345678'],
    ['+212 7 12 34 56 78', '+212712345678'],
    ['00212522123456', '+212522123456'],
  ])('%s → %s', (input, out) => {
    expect(moroccanPhone.parse(input)).toBe(out);
  });
  it.each(['0812345678', '12345', '+33612345678'])('refuse %s', (input) => {
    expect(moroccanPhone.safeParse(input).success).toBe(false);
  });
});

describe('codes', () => {
  it('OTP à 6 chiffres', () => {
    for (let i = 0; i < 200; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
  });
  it('code de parrainage sans caractères ambigus', () => {
    for (let i = 0; i < 200; i++) expect(generateReferralCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
});

describe('stockage local', () => {
  it.each(['../etc/passwd', '/abs', 'a/../../b', 'A/Maj', 'a//b', ''])('refuse la clé %s', (key) => {
    expect(() => assertSafeKey(key)).toThrow();
  });

  it('écrit, lit, supprime', async () => {
    const s = new LocalStorageDriver('./storage-test');
    await s.put('private', 'docs/2026/abc.pdf', Buffer.from('contenu'), 'application/pdf');
    expect(await s.exists('private', 'docs/2026/abc.pdf')).toBe(true);
    const chunks: Buffer[] = [];
    for await (const c of await s.get('private', 'docs/2026/abc.pdf')) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('contenu');
    await s.delete('private', 'docs/2026/abc.pdf');
    expect(await s.exists('private', 'docs/2026/abc.pdf')).toBe(false);
    expect(s.publicUrl('listings/x.webp')).toBe('http://localhost:4000/media/listings/x.webp');
    await rm('./storage-test', { recursive: true, force: true });
  });
});
