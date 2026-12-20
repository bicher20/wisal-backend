// Données de démonstration Wisal Transfer (développement uniquement) : passe par l'API publique.
// Crée un cédant (praticien), publie 6 cessions anonymes inventées, puis les publie en base de dev (pas de modérateur en local).
// Usage : node seed-transfer.mjs
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { API, BACKEND_DIR, psql, statePath, writeState, otpFor, logMark } from './e2e-env.mjs';
const jar = new Map();
const cookieHeader = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
async function call(path, { method = 'GET', body, form } = {}) {
  const headers = { Accept: 'application/json', Cookie: cookieHeader() };
  if (method !== 'GET') headers['X-CSRF-Token'] = jar.get('wisal_csrf') ?? '';
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(API + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  for (const c of res.headers.getSetCookie?.() ?? []) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar.set(kv.slice(0, i), kv.slice(i + 1)); }
  const txt = await res.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${txt.slice(0, 300)}`);
  return data;
}
// Photos neutres générées (aucune photo réelle) dans le dossier d'état de l'environnement
const IMG = statePath('seed-transfer-img');
mkdirSync(IMG, { recursive: true });
{
  const sharp = createRequire(`${BACKEND_DIR}/package.json`)('sharp');
  const tones = ['#E6EAEE', '#ECE7DF', '#E4E8E1', '#EFE9E4', '#E8F1FA', '#EEF2F6', '#E6F6F4', '#F1F5F9'];
  for (const [i, c] of tones.entries()) {
    const f = `${IMG}/p${i}.jpg`;
    if (existsSync(f)) continue;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="${c}"/><rect x="${200 + i * 40}" y="220" width="520" height="380" rx="24" fill="#FFFFFF"/><rect x="760" y="420" width="240" height="200" rx="16" fill="#CBD5E1"/></svg>`;
    await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toFile(f);
  }
}

await call('/api/auth/csrf');
const email = 'cedant.demo@wisal.test';
const exists = psql(`select count(*) from users where email='${email}'`) !== '0';
if (!exists) {
  const mark = logMark();
  await call('/api/auth/register', { method: 'POST', body: { email, password: 'Demo2026demo', firstName: 'Hicham', lastName: 'Alami', phone: '0661112233', accountType: 'practitioner', organizationName: 'Cabinet démo cédant', acceptTerms: true } });
  const code = await otpFor(email, { after: mark });
  await call('/api/auth/verify-email', { method: 'POST', body: { email, code } });
} else {
  // Appareil inconnu : la connexion demande un code par email
  const mark = logMark();
  const r = await call('/api/auth/login', { method: 'POST', body: { email, password: 'Demo2026demo' } });
  if (r?.step) await call('/api/auth/login/verify', { method: 'POST', body: { code: await otpFor(email, { after: mark }) } });
}
const already = (await call('/api/transfer/my-listings')).items.filter((l) => l.status === 'published').length;
// Annonce du cédant de démonstration seulement (les données d'exemple de seed:demo publient aussi des cessions, plus récentes)
const writeSlug = () => writeState('tslug', psql(`select l.slug from listings l join users u on u.id = l.owner_id where l.rubric='transfer' and l.status='published' and u.email='${email}' order by l.published_at desc limit 1`));
if (already >= 6) { writeSlug(); console.log('Déjà prêt'); process.exit(0); }

const DEMO = [
  { transaction: 'full_sale', category: 'general', title: 'Cabinet d’omnipratique à céder, patientèle fidèle depuis 18 ans', city: 'Casablanca', district: 'Quartier Gauthier', price: 1450000, details: { revenueRange: '1m_2m', chairs: 2, staffCount: 3, yearsActive: 18, premises: 'lease', activePatientsRange: '1500_3000', reason: 'retirement', timeline: 'lt_6_months', accompanimentMonths: 6, priceVisible: true, equipmentSummary: 'Deux fauteuils récents, radio panoramique, autoclave classe B.' } },
  { transaction: 'progressive_sale', category: 'orthodontics', title: 'Cabinet d’orthodontie, cession progressive sur 2 ans', city: 'Rabat', district: 'Agdal', price: 2800000, details: { revenueRange: '2m_4m', chairs: 3, staffCount: 4, yearsActive: 22, premises: 'owned', activePatientsRange: 'gt_3000', reason: 'retirement', timeline: '6_12_months', accompanimentMonths: 24, priceVisible: false } },
  { transaction: 'association', category: 'implantology', title: 'Entrée au capital d’un centre d’implantologie en croissance', city: 'Marrakech', district: 'Guéliz', price: 900000, details: { revenueRange: 'gt_4m', chairs: 5, staffCount: 9, yearsActive: 9, premises: 'lease', activePatientsRange: 'gt_3000', reason: 'other', timeline: 'immediate', priceVisible: true } },
  { transaction: 'full_sale', category: 'general', title: 'Cabinet clé en main en centre-ville, idéal première installation', city: 'Tanger', district: 'Centre-ville', price: 650000, details: { revenueRange: '500k_1m', chairs: 1, staffCount: 1, yearsActive: 7, premises: 'lease', activePatientsRange: '500_1500', reason: 'relocation', timeline: 'immediate', accompanimentMonths: 3, priceVisible: true } },
  { transaction: 'collaboration', category: 'pediatric', title: 'Collaboration en vue de cession, cabinet de pédodontie', city: 'Fès', district: 'Ville nouvelle', details: { revenueRange: '500k_1m', chairs: 2, staffCount: 2, yearsActive: 14, premises: 'lease', activePatientsRange: '1500_3000', reason: 'career_change', timeline: 'gt_12_months', accompanimentMonths: 12, priceVisible: false } },
  { transaction: 'full_sale', category: 'multi', title: 'Centre dentaire de groupe à reprendre, 4 fauteuils', city: 'Agadir', district: 'Talborjt', price: 3900000, details: { revenueRange: 'gt_4m', chairs: 4, staffCount: 8, yearsActive: 11, premises: 'owned', activePatientsRange: 'gt_3000', reason: 'health', timeline: 'lt_6_months', accompanimentMonths: 6, priceVisible: false } },
];
for (const [i, d] of DEMO.entries()) {
  const desc = `${d.title}. Annonce anonyme : l’identité du cabinet, l’adresse exacte et les documents financiers sont communiqués après acceptation de l’engagement de confidentialité et validation du projet par l’équipe Wisal. Accompagnement possible par le cédant pendant la transition.`;
  const l = await call('/api/transfer/my-listings', { method: 'POST', body: { ...d, description: desc } });
  const form = new FormData();
  for (const j of [i, i + 1]) form.append('photos', new Blob([readFileSync(`${IMG}/p${j % 8}.jpg`)], { type: 'image/jpeg' }), `p${j}.jpg`);
  await call(`/api/transfer/my-listings/${l.id}/photos`, { method: 'POST', form });
  await call(`/api/transfer/my-listings/${l.id}/submit`, { method: 'POST' });
  // Pas de modérateur en développement : publication directe en base de dev
  psql(`update listings set status='published', published_at=now() - interval '${i} hours', expires_at=now() + interval '60 days', rejection_reason=null where id='${l.id}' and status in ('pending_review','published')`);
}
writeSlug();
console.log(`Démo Transfer prête : ${DEMO.length} cessions publiées (cédant ${email}).`);
