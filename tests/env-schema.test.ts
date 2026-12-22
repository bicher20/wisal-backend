/**
 * Contrat des variables d'environnement (env.schema.json, lu par le dépôt wisal-deploy) : toujours à jour avec le
 * schéma Zod, et cohérent avec la validation réellement faite au démarrage.
 */
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { envSchema, REQUISES_EN_PRODUCTION } from '../src/config/env.schema.js';
import { FICHIER_SCHEMA_ENV, genererSchemaEnv } from '../scripts/env-schema.js';

const contrat = JSON.parse(readFileSync(FICHIER_SCHEMA_ENV, 'utf8')) as {
  properties: Record<string, unknown>;
  required: string[];
  'x-wisal-requises-en-production': string[];
  'x-wisal-variables-directes': string[];
};

describe('env.schema.json', () => {
  it('est à jour (sinon : npx tsx scripts/env-schema.ts --write)', () => {
    expect(readFileSync(FICHIER_SCHEMA_ENV, 'utf8')).toBe(genererSchemaEnv());
  });

  it('liste comme obligatoires exactement les variables sans lesquelles le démarrage échoue', () => {
    const minimal: Record<string, string> = {
      WEB_URL: 'https://wisal.ma',
      ADMIN_URL: 'https://admin.wisal.ma',
      MEDIA_PUBLIC_URL: 'https://media.wisal.ma',
      DATABASE_URL: 'postgres://u:p@h/db',
      REDIS_URL: 'redis://h:6379',
      JWT_SECRET: 'x'.repeat(32),
      TOKEN_PEPPER: 'y'.repeat(32),
      OPENFGA_API_URL: 'http://openfga:8080',
    };
    expect(Object.keys(minimal).sort()).toEqual(contrat.required);
    expect(envSchema.safeParse(minimal).success).toBe(true);
    for (const v of contrat.required) {
      const sans = { ...minimal };
      delete sans[v];
      expect(envSchema.safeParse(sans).success, `démarrage sans ${v}`).toBe(false);
    }
  });

  it('signale les variables obligatoires en production seulement', () => {
    expect(contrat['x-wisal-requises-en-production']).toEqual(Object.keys(REQUISES_EN_PRODUCTION).sort());
    const prod = {
      NODE_ENV: 'production',
      WEB_URL: 'https://wisal.ma',
      ADMIN_URL: 'https://admin.wisal.ma',
      MEDIA_PUBLIC_URL: 'https://media.wisal.ma',
      DATABASE_URL: 'postgres://u:p@h/db',
      REDIS_URL: 'redis://h:6379',
      JWT_SECRET: 'x'.repeat(32),
      TOKEN_PEPPER: 'y'.repeat(32),
      OPENFGA_API_URL: 'http://openfga:8080',
      RESEND_API_KEY: 're_test',
      CLAMAV_HOST: 'clamav',
    };
    expect(envSchema.safeParse(prod).success).toBe(true);
    for (const v of contrat['x-wisal-requises-en-production']) {
      const r = envSchema.safeParse({ ...prod, [v]: '' });
      expect(r.success, `production sans ${v}`).toBe(false);
    }
  });

  it('recense les variables lues hors schéma (données d’exemple, outils)', () => {
    expect(contrat['x-wisal-variables-directes']).toEqual(expect.arrayContaining(['DEMO_DATA_ALLOWED', 'DEMO_ACCOUNTS_FILE']));
    for (const v of contrat['x-wisal-variables-directes']) expect(contrat.properties).not.toHaveProperty(v);
  });
});
