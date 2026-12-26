import { Writable } from 'node:stream';
import { pino } from 'pino';
import { pinoHttp } from 'pino-http';
import { describe, expect, it } from 'vitest';
import { DrizzleQueryError } from 'drizzle-orm';
import { REDACT_PATHS, safeError } from '../src/shared/utils/logger.js';

describe('journaux', () => {
  it('masquent cookies, jeton CSRF, jetons de session et secrets', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _enc, cb) { out += String(chunk); cb(); } });
    const log = pino({ redact: { paths: REDACT_PATHS, censor: '[masqué]' } }, sink);
    log.info({
      req: { headers: { cookie: 'wisal_at=SESSION1', authorization: 'Bearer AUTH1', 'x-csrf-token': 'CSRF1' } },
      body: { password: 'PWD1', refreshToken: 'RT1', accessToken: 'AT1', secret: 'SEC1', credential: 'CRED1', code: '123456', token: 'TOK1' },
    });
    for (const v of ['SESSION1', 'AUTH1', 'CSRF1', 'PWD1', 'RT1', 'AT1', 'SEC1', 'CRED1', '123456', 'TOK1']) expect(out).not.toContain(v);
    expect(out).toContain('[masqué]');
  });

  it('erreur de la base : la requête et le code, jamais les valeurs (adresse, empreinte du mot de passe)', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _enc, cb) { out += String(chunk); cb(); } });
    const log = pino({ serializers: { err: safeError } }, sink);
    const pg = Object.assign(new Error('duplicate key value violates unique constraint "users_email_uq"'), { code: '23505', constraint: 'users_email_uq', detail: 'Key (lower(email))=(amal@example.ma) already exists.' });
    const err = new DrizzleQueryError('insert into "users" ("email", "password_hash") values ($1, $2)', ['amal@example.ma', '$argon2id$secret'], pg);
    log.error({ err }, 'Erreur non gérée');
    log.error({ err: new Error('Compte non créé', { cause: err }) }, 'Erreur non gérée');
    log.error({ err: pg }, 'Erreur non gérée');
    expect(out).not.toMatch(/amal@example|argon2id/);
    expect(out).toContain('insert into');
    expect(out).toContain('users_email_uq');
  });

  it('erreur de la base écrite par le journal des requêtes, ou regroupée avec d’autres : valeurs masquées aussi', () => {
    let out = '';
    const sink = new Writable({ write(chunk, _enc, cb) { out += String(chunk); cb(); } });
    const err = new DrizzleQueryError('insert into "users" ("email") values ($1)', ['amal@example.ma'], Object.assign(new Error('refus'), { detail: 'Key (email)=(amal@example.ma)' }));
    pinoHttp({ logger: pino(sink), serializers: { err: safeError } }).logger.error({ err }, 'requête');
    pino({ serializers: { err: safeError } }, sink).error({ err: new AggregateError([err], 'plusieurs') }, 'groupe');
    pino({ serializers: { err: safeError } }, sink).error({ err: Object.assign(new Error('invalid input syntax for type uuid: "amal@example.ma"'), { code: '22P02' }) }, 'valeur');
    expect(out).not.toContain('amal@example');
    expect(out).toContain('insert into');
  });
});
