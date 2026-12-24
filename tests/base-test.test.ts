import { describe, expect, it } from 'vitest';
import { verifierBaseDeTest } from './tools/base-test.js';

describe('préparation des tests : seule une base de test locale peut être effacée (A14-7)', () => {
  it.each(['postgresql://postgres@127.0.0.1:5432/wisal_test', 'postgresql://postgres@localhost:5453/wisal_test_b3', 'postgres://u:p@[::1]:5432/wisal-test'])('accepte %s', (u) => {
    expect(verifierBaseDeTest(u)).toBe(u);
  });
  it.each([
    'postgresql://wisal@127.0.0.1:5432/wisal',
    'postgresql://wisal@127.0.0.1:5433/wisal_dev',
    'postgresql://wisal@127.0.0.1:5432/wisal_recette',
    'postgresql://wisal@127.0.0.1:5432/contest',
    'postgresql://wisal@127.0.0.1:5432/wisal_latest',
    'postgresql://wisal@db.wisal.ma:5432/wisal_test',
    'postgresql://wisal@127.0.0.1:5432/wisal_test?host=db.wisal.ma',
    'postgresql://wisal@127.0.0.1:5432/',
  ])('refuse %s', (u) => {
    expect(() => verifierBaseDeTest(u)).toThrow(/Tests refusés/);
  });
});
