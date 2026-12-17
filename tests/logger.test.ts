import { Writable } from 'node:stream';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { REDACT_PATHS } from '../src/shared/utils/logger.js';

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
});
