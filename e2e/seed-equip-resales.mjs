// Deux reventes de praticien vérifiées par Wisal (développement).
import { createRequire } from 'node:module';
import { api as staffApi, staffLogin } from './staff-session.mjs';
import { API, BACKEND_DIR, otpFor, logMark } from './e2e-env.mjs';
const sharp = createRequire(`${BACKEND_DIR}/package.json`)('sharp');
const jar = new Map();
let csrf;
async function api(path, { method = 'GET', body, form } = {}) {
  const headers = { Accept: 'application/json', Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') };
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  const t = await res.text(); const d = t ? JSON.parse(t) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${t}`);
  return d;
}
await staffLogin();
const existing = await staffApi('/api/admin/equip/products?seller=practitioner&limit=50');
if (existing.items.filter((p) => p.status === 'published').length >= 2) { console.log('Reventes déjà présentes'); process.exit(0); }
const email = `praticien.revente.${Date.now()}@wisal.test`;
csrf = (await api('/api/auth/csrf')).csrfToken;
const mark = logMark();
await api('/api/auth/register', { method: 'POST', body: { email, password: 'Revente2026ok', firstName: 'Hicham', lastName: 'Fassi', phone: '0662223344', accountType: 'practitioner', organizationName: 'Cabinet Fassi', acceptTerms: true } });
await api('/api/auth/verify-email', { method: 'POST', body: { email, code: await otpFor(email, { after: mark }) } });
const meta = await api('/api/equip/meta');
const cat = new Map(meta.categories.flatMap((c) => [c, ...c.children]).map((c) => [c.slug, c.id]));
const items = [
  { categoryId: cat.get('sterilisation-autoclaves'), name: 'Autoclave classe B 22 L, 3 ans, entretenu', brand: 'Saha Medical', model: 'B22', condition: 'used', basePrice: 18000, yearOfPurchase: 2023, description: 'Autoclave utilisé dans mon cabinet à Rabat, entretien annuel fait, carnet disponible. Vendu car passage à un modèle plus grand.', specs: { 'Classe': 'B', 'Capacité': '22 L', 'Cycles effectués': 'environ 2 400' } },
  { categoryId: cat.get('fauteuils'), name: 'Unit dentaire 5 instruments, très bon état', brand: 'Atlas Dental', model: 'S5', condition: 'refurbished', basePrice: 72000, yearOfPurchase: 2020, description: 'Unit complet révisé par un technicien agréé en 2026 : sellerie neuve, pédale et éclairage remplacés. Visible à Casablanca.', specs: { 'Instruments': '5 positions', 'Éclairage': 'LED', 'Sellerie': 'Neuve (2026)' } },
];
for (const [i, it] of items.entries()) {
  const r = await api('/api/equip/my-resales', { method: 'POST', body: it });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="${i ? '#EEF2F6' : '#E6F6F4'}"/><rect x="380" y="260" width="440" height="380" rx="40" fill="#F8FAFC" stroke="#94A3B8" stroke-width="16"/></svg>`;
  const form = new FormData();
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  form.append('photos', new Blob([png], { type: 'image/png' }), 'p1.png');
  form.append('photos', new Blob([await sharp(png).flop().toBuffer()], { type: 'image/png' }), 'p2.png');
  await api(`/api/equip/my-resales/${r.id}/photos`, { method: 'POST', form });
  await api(`/api/equip/my-resales/${r.id}/submit`, { method: 'POST' });
  await staffApi(`/api/admin/equip/resales/${r.id}/verify`, { method: 'POST', body: { decision: 'approve' } });
}
console.log('Reventes vérifiées : 2');
