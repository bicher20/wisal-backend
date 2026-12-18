// Catalogue Equip de démonstration (développement) : produits inventés, marques fictives, images neutres générées.
import { createRequire } from 'node:module';
import { api, staffLogin } from './staff-session.mjs';
import { BACKEND_DIR } from './e2e-env.mjs';
const sharp = createRequire(`${BACKEND_DIR}/package.json`)('sharp');

const PALETTE = ['#E8F1FA', '#EEF2F6', '#E6F6F4', '#F1F5F9'];
async function image(kind, i) {
  const bg = PALETTE[i % PALETTE.length];
  const shapes = {
    fauteuil: `<rect x="300" y="520" width="600" height="60" rx="30" fill="#CBD5E1"/><rect x="380" y="330" width="420" height="190" rx="60" fill="#94A3B8"/><rect x="760" y="200" width="60" height="320" rx="30" fill="#94A3B8"/><rect x="560" y="580" width="80" height="160" fill="#64748B"/><circle cx="930" cy="260" r="70" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="16"/>`,
    autoclave: `<rect x="330" y="250" width="540" height="400" rx="40" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="16"/><circle cx="540" cy="450" r="130" fill="#E2E8F0" stroke="#94A3B8" stroke-width="16"/><rect x="740" y="330" width="80" height="40" rx="8" fill="#0B5FA5"/><rect x="740" y="400" width="80" height="20" rx="8" fill="#CBD5E1"/>`,
    scanner: `<rect x="520" y="200" width="120" height="420" rx="60" fill="#F8FAFC" stroke="#94A3B8" stroke-width="16" transform="rotate(-25 580 410)"/><rect x="420" y="560" width="360" height="40" rx="20" fill="#CBD5E1"/>`,
    radio: `<rect x="540" y="160" width="120" height="520" rx="20" fill="#CBD5E1"/><rect x="380" y="220" width="440" height="110" rx="40" fill="#F8FAFC" stroke="#94A3B8" stroke-width="16"/><rect x="460" y="680" width="280" height="50" rx="20" fill="#94A3B8"/>`,
    turbine: `<rect x="260" y="420" width="640" height="60" rx="30" fill="#94A3B8" transform="rotate(-12 580 450)"/><circle cx="910" cy="380" r="50" fill="#CBD5E1"/>`,
    compresseur: `<rect x="360" y="300" width="480" height="340" rx="30" fill="#F8FAFC" stroke="#94A3B8" stroke-width="16"/><circle cx="480" cy="680" r="34" fill="#64748B"/><circle cx="720" cy="680" r="34" fill="#64748B"/><rect x="420" y="360" width="160" height="80" rx="12" fill="#0B5FA5"/>`,
  }[kind];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="${bg}"/>${shapes}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const CATALOG = [
  { cat: 'fauteuils', kind: 'fauteuil', name: 'Unit dentaire Atlas S5', brand: 'Atlas Dental', model: 'S5', condition: 'new', priceMode: 'from', basePrice: 185000, warrantyMonths: 24, featured: true, services: ['installation', 'training', 'maintenance', 'financing'], specs: { 'Type': 'Unit complet avec fauteuil', 'Instruments': '5 positions', 'Éclairage': 'LED 35 000 lux', 'Fouet': 'Suspendu', 'Pédale': 'Multifonction sans fil', 'Alimentation': '230 V' } },
  { cat: 'fauteuils', kind: 'fauteuil', name: 'Unit dentaire Atlas S3 Compact', brand: 'Atlas Dental', model: 'S3', condition: 'new', priceMode: 'shown', basePrice: 128000, warrantyMonths: 24, services: ['installation', 'training'], specs: { 'Type': 'Unit compact', 'Instruments': '4 positions', 'Éclairage': 'LED 25 000 lux', 'Fouet': 'Cordons pendants', 'Pédale': 'Filaire', 'Alimentation': '230 V' } },
  { cat: 'fauteuils', kind: 'fauteuil', name: 'Fauteuil Medina Comfort Pro', brand: 'Medina Tech', model: 'Comfort Pro', condition: 'demo', priceMode: 'shown', basePrice: 96000, warrantyMonths: 12, services: ['installation', 'maintenance'], specs: { 'Type': 'Fauteuil de soins', 'Instruments': '5 positions', 'Éclairage': 'LED 30 000 lux', 'Fouet': 'Suspendu', 'Pédale': 'Multifonction', 'Alimentation': '230 V' } },
  { cat: 'sterilisation-autoclaves', kind: 'autoclave', name: 'Autoclave classe B 22 L', brand: 'Saha Medical', model: 'B22', condition: 'new', priceMode: 'shown', basePrice: 42000, warrantyMonths: 24, featured: true, services: ['installation', 'training', 'maintenance'], specs: { 'Classe': 'B', 'Capacité': '22 L', 'Cycle rapide': '25 min', 'Traçabilité': 'USB + imprimante', 'Remplissage eau': 'Manuel ou automatique', 'Dimensions': '45 × 60 × 42 cm' } },
  { cat: 'sterilisation-autoclaves', kind: 'autoclave', name: 'Autoclave classe B 18 L', brand: 'Saha Medical', model: 'B18', condition: 'new', priceMode: 'shown', basePrice: 34500, warrantyMonths: 24, services: ['installation', 'training'], specs: { 'Classe': 'B', 'Capacité': '18 L', 'Cycle rapide': '30 min', 'Traçabilité': 'USB', 'Remplissage eau': 'Manuel', 'Dimensions': '45 × 55 × 40 cm' } },
  { cat: 'sterilisation-autoclaves', kind: 'autoclave', name: 'Autoclave Nour Clinic 23 L', brand: 'Nour Equipement', model: 'Clinic 23', condition: 'refurbished', priceMode: 'shown', basePrice: 26000, warrantyMonths: 6, services: ['maintenance'], specs: { 'Classe': 'B', 'Capacité': '23 L', 'Cycle rapide': '35 min', 'Traçabilité': 'Imprimante', 'Remplissage eau': 'Automatique', 'Dimensions': '48 × 62 × 45 cm' } },
  { cat: 'numerique-scanners', kind: 'scanner', name: 'Scanner intra-oral Zellij Scan 3', brand: 'Zellij Digital', model: 'Scan 3', condition: 'new', priceMode: 'quote', warrantyMonths: 24, featured: true, services: ['installation', 'training', 'financing'], specs: { 'Technologie': 'Vidéo 3D couleur', 'Embout': 'Autoclavable', 'Poids': '240 g', 'Connexion': 'USB-C', 'Logiciel': 'Inclus, mises à jour 2 ans' } },
  { cat: 'numerique-scanners', kind: 'scanner', name: 'Scanner intra-oral Zellij Scan 2 Lite', brand: 'Zellij Digital', model: 'Scan 2 Lite', condition: 'new', priceMode: 'from', basePrice: 145000, warrantyMonths: 12, services: ['training'], specs: { 'Technologie': 'Vidéo 3D', 'Embout': 'Autoclavable', 'Poids': '280 g', 'Connexion': 'USB 3.0', 'Logiciel': 'Inclus' } },
  { cat: 'radiologie-panoramique', kind: 'radio', name: 'Panoramique numérique Oasis P2', brand: 'Oasis Imaging', model: 'P2', condition: 'new', priceMode: 'quote', warrantyMonths: 24, services: ['installation', 'training', 'maintenance', 'financing'], specs: { 'Imagerie': 'Panoramique 2D', 'Capteur': 'CMOS', 'Temps de pose': '14 s', 'Céphalométrie': 'En option' } },
  { cat: 'instruments-turbines', kind: 'turbine', name: 'Turbine LED tête standard', brand: 'Kasba Instruments', model: 'T-LED', condition: 'new', priceMode: 'shown', basePrice: 6900, warrantyMonths: 18, services: [], specs: { 'Vitesse': '380 000 tr/min', 'Éclairage': 'LED', 'Spray': '4 points', 'Raccord': 'Rapide universel' } },
  { cat: 'instruments-turbines', kind: 'turbine', name: 'Turbine mini-tête silencieuse', brand: 'Kasba Instruments', model: 'T-Mini', condition: 'new', priceMode: 'shown', basePrice: 7900, warrantyMonths: 18, services: [], specs: { 'Vitesse': '400 000 tr/min', 'Éclairage': 'LED', 'Spray': '3 points', 'Raccord': 'Rapide universel' } },
  { cat: 'aspiration-compresseurs', kind: 'compresseur', name: 'Compresseur sec 2 fauteuils', brand: 'Rif Air', model: 'Duo', condition: 'new', priceMode: 'shown', basePrice: 23500, warrantyMonths: 24, services: ['installation', 'maintenance'], specs: { 'Fauteuils': '2', 'Technologie': 'Sans huile', 'Cuve': '40 L', 'Niveau sonore': '58 dB', 'Sécheur': 'Intégré' } },
];

await staffLogin();
const meta = await api('/api/equip/meta');
const bySlug = new Map(meta.categories.flatMap((c) => [c, ...c.children]).map((c) => [c.slug, c.id]));
const existing = await api('/api/admin/equip/products?limit=200');
const have = new Set(existing.items.map((p) => p.name));
let created = 0;
for (const [i, p] of CATALOG.entries()) {
  if (have.has(p.name)) continue;
  const { cat, kind, ...body } = p;
  const r = await api('/api/admin/equip/products', { method: 'POST', body: { ...body, categoryId: bySlug.get(cat), description: `${p.name} : produit de démonstration (fictif). Livraison, installation et formation organisées par l’équipe Wisal partout au Maroc. Garantie ${p.warrantyMonths} mois.` } });
  const form = new FormData();
  for (const k of [0, 1]) form.append('photos', new Blob([await image(kind, i + k)], { type: 'image/png' }), `photo${k}.png`);
  await api(`/api/admin/equip/products/${r.id}/photos`, { method: 'POST', form });
  await api(`/api/admin/equip/products/${r.id}/status`, { method: 'POST', body: { status: 'published' } });
  created++;
}
console.log(`Produits Wisal créés : ${created}`);
