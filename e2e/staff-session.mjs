// Session staff de développement (MFA TOTP) pour piloter l'API admin depuis des scripts locaux.
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { totp } from './totp.mjs';
import { API, DB, BACKEND_DIR, otpFor, logMark, E2E_DIR } from './e2e-env.mjs';
// Un compte équipe de seed par base (l'ancien fichier unique est conservé pour wisal_dev)
const STATE = DB === 'wisal_dev' ? `${E2E_DIR}/.staff-dev.json` : `${E2E_DIR}/.staff-${DB}.json`;
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
function store(res) {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
}
let csrf;
export async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { Accept: 'application/json', Cookie: cookieHeader() };
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  store(res);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${typeof data === 'string' ? data : JSON.stringify(data)}`);
  return data;
}
export async function staffLogin() {
  const st = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : { email: 'equip.seed@wisal.test', password: `Seed${Date.now()}x9` };
  if (!existsSync(STATE)) {
    execSync(`printf '%s\\n' '${st.password}' | npm run -s admin:create -- --email ${st.email} --first Equipe --last Catalogue --phone 0611111111`, { cwd: BACKEND_DIR, stdio: 'pipe' });
    writeFileSync(STATE, JSON.stringify(st), { mode: 0o600 });
  }
  csrf = (await api('/api/auth/csrf')).csrfToken;
  const mark = logMark();
  const r = await api('/api/auth/login', { method: 'POST', body: { email: st.email, password: st.password } });
  if (r?.step === 'email_otp') {
    await api('/api/auth/login/verify', { method: 'POST', body: { code: await otpFor(st.email, { after: mark }) } });
  } else if (r?.step === 'totp') {
    // anti-rejeu côté API : un code par fenêtre de 30 s ; en cas de refus, on attend la fenêtre suivante
    try {
      await api('/api/auth/login/verify', { method: 'POST', body: { code: totp(st.secret) } });
    } catch {
      await new Promise((x) => setTimeout(x, 31_000 - (Date.now() % 30_000)));
      await api('/api/auth/login/verify', { method: 'POST', body: { code: totp(st.secret) } });
    }
  }
  if (!st.secret) {
    const s = await api('/api/auth/mfa/setup', { method: 'POST' });
    await api('/api/auth/mfa/enable', { method: 'POST', body: { code: totp(s.secret) } });
    st.secret = s.secret;
    writeFileSync(STATE, JSON.stringify(st), { mode: 0o600 });
  }
  // laisse l'outbox écrire les droits OpenFGA
  for (let i = 0; i < 15; i++) {
    try { await api('/api/admin/equip/categories'); return st; } catch { await new Promise((x) => setTimeout(x, 1000)); }
  }
  throw new Error('droits staff non disponibles');
}
