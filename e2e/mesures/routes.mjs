// Routes mesurées, avec des paramètres tirés au sort (graine fixe). `poids` : part de la route dans le mélange des 20 utilisateurs,
// estimée (aucun trafic réel n'existe encore) : beaucoup de recherches et de fiches, peu d'écritures, quelques membres de l'équipe.

/** Générateur à graine fixe (mulberry32) : même suite de requêtes à chaque passage. */
export function hasard(graine) {
  let a = graine >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lit dans la base les adresses à demander : fiches en ligne, villes, positions, demandes. */
export async function lireContexte(base) {
  const liste = async (sql) => (await base.query(sql)).rows.map((r) => r.x);
  const annonces = (rubrique) => liste(`select slug as x from listings where rubric = '${rubrique}' and status = 'published' and expires_at > now() + interval '1 hour' order by md5(slug) limit 400`);
  return {
    immo: await annonces('immo'),
    emploi: await annonces('career'),
    cession: await annonces('transfer'),
    aContacter: await liste("select id as x from listings where rubric = 'immo' and status = 'published' and expires_at > now() + interval '1 hour' order by md5(slug) limit 400"),
    fournitures: await liste("select slug as x from supply_products where status = 'active' order by md5(slug) limit 400"),
    equipements: await liste("select slug as x from products where status = 'published' order by md5(slug) limit 400"),
    rayons: await liste('select slug as x from supply_categories order by slug'),
    categories: await liste("select slug as x from equip_categories where active and parent_id is null order by slug"),
    demandes: await liste('select id as x from leads order by md5(reference) limit 300'),
    // Une ville revient autant de fois que son poids dans les annonces
    lieux: (await base.query("select city, lat, lng from listings where rubric = 'immo' and status = 'published' and lat is not null order by md5(slug) limit 400")).rows,
  };
}

const PRENOMS = ['Salma', 'Yassine', 'Imane', 'Karim', 'Nadia'];

/** @param ctx résultat de `lireContexte`. Chaque `url(r)` reçoit un tirage ; `corps(r, n)` donne le contenu d'une écriture. */
export function routes(ctx) {
  const un = (r, t) => t[Math.floor(r() * t.length)];
  const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString();
  const lieu = (r) => un(r, ctx.lieux);
  const fin = new Date().toISOString().slice(0, 10), debut = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  return [
    // ---- Site public
    { nom: 'Immobilier : liste récente', groupe: 'lecture', poids: 8, url: () => '/api/immo/listings' },
    { nom: 'Immobilier : ville et filtres', groupe: 'lecture', poids: 10, url: (r) => `/api/immo/listings?${q({ city: lieu(r).city, transaction: un(r, ['rent', 'sale']), minSurface: 50 + Math.floor(r() * 50), maxSurface: 250, elevator: r() < 0.3 ? 'true' : undefined })}` },
    { nom: 'Immobilier : tri par prix, page 20', groupe: 'lecture', poids: 2, url: () => '/api/immo/listings?sort=price_asc&page=20' },
    { nom: 'Immobilier : rayon de 3 km', groupe: 'lecture', poids: 4, url: (r) => { const l = lieu(r); return `/api/immo/listings?${q({ near: `${l.lat.toFixed(4)},${l.lng.toFixed(4)}`, radius: 3000, sort: 'distance' })}`; } },
    { nom: 'Immobilier : zone de la carte', groupe: 'lecture', poids: 4, url: (r) => { const l = lieu(r); return `/api/immo/listings?${q({ bbox: [l.lng - 0.03, l.lat - 0.02, l.lng + 0.03, l.lat + 0.02].map((n) => n.toFixed(4)).join(','), perPage: 48 })}`; } },
    { nom: 'Immobilier : texte avec accents', groupe: 'lecture', poids: 4, url: (r) => `/api/immo/listings?${q({ q: un(r, ['cabinet équipé', 'plateau médical', 'Maârif', 'local à louer Guéliz']) })}` },
    { nom: 'Immobilier : texte sans accents', groupe: 'lecture', poids: 4, url: (r) => `/api/immo/listings?${q({ q: un(r, ['cabinet equipe', 'plateau medical', 'maarif', 'local a louer gueliz']) })}` },
    { nom: 'Immobilier : texte avec faute', groupe: 'lecture', poids: 2, url: (r) => `/api/immo/listings?${q({ q: un(r, ['cabinnet', 'platau medical', 'casablnca']) })}` },
    { nom: 'Suggestions de recherche', groupe: 'suggestion', poids: 10, url: (r) => `/api/search/suggest?${q({ q: un(r, ['ca', 'casa', 'maari', 'cabinet', 'plateau', 'assis', 'rab', 'gueli']) })}` },
    { nom: 'Immobilier : fiche', groupe: 'lecture', poids: 12, url: (r) => `/api/immo/listings/${un(r, ctx.immo)}` },
    { nom: 'Cession : recherche', groupe: 'lecture', poids: 2, url: (r) => `/api/transfer/listings?${q({ city: lieu(r).city, minChairs: 2 })}` },
    { nom: 'Cession : fiche', groupe: 'lecture', poids: 2, url: (r) => `/api/transfer/listings/${un(r, ctx.cession)}` },
    { nom: 'Emploi : ville et métier', groupe: 'lecture', poids: 5, url: (r) => `/api/career/jobs?${q({ city: lieu(r).city, category: un(r, ['dental_assistant', 'dentist', 'secretary']) })}` },
    { nom: 'Emploi : texte', groupe: 'lecture', poids: 2, url: (r) => `/api/career/jobs?${q({ q: un(r, ['assistante', 'prothésiste', 'orthodontiste rabat', 'secretaire medicale']) })}` },
    { nom: 'Emploi : fiche', groupe: 'lecture', poids: 4, url: (r) => `/api/career/jobs/${un(r, ctx.emploi)}` },
    { nom: 'Fournitures : rayon', groupe: 'lecture', poids: 4, url: (r) => `/api/supply/products?${q({ categorie: un(r, ctx.rayons) })}` },
    { nom: 'Fournitures : texte', groupe: 'lecture', poids: 3, url: (r) => `/api/supply/products?${q({ q: un(r, ['gants', 'désinfectant', 'composite', 'MES-0001']) })}` },
    { nom: 'Fournitures : tri par prix', groupe: 'lecture', poids: 1, url: () => '/api/supply/products?tri=prix_croissant' },
    { nom: 'Fournitures : fiche', groupe: 'lecture', poids: 4, url: (r) => `/api/supply/products/${un(r, ctx.fournitures)}` },
    { nom: 'Équipement : catégorie', groupe: 'lecture', poids: 3, url: (r) => `/api/equip/products?${q({ category: un(r, ctx.categories) })}` },
    { nom: 'Équipement : texte et prix', groupe: 'lecture', poids: 2, url: (r) => `/api/equip/products?${q({ q: un(r, ['autoclave', 'fauteuil', 'panoramique']), sort: 'price_asc' })}` },
    { nom: 'Équipement : fiche', groupe: 'lecture', poids: 3, url: (r) => `/api/equip/products/${un(r, ctx.equipements)}` },
    { nom: 'Actualités : liste', groupe: 'lecture', poids: 2, url: () => '/api/media/articles' },
    { nom: 'Page d’accueil (contenu)', groupe: 'lecture', poids: 3, url: () => '/api/cms/pages/page/accueil' },
    { nom: 'Libellés du site', groupe: 'lecture', poids: 3, url: () => '/api/content/dictionary' },
    { nom: 'Compteurs du plan du site', groupe: 'lecture', poids: 1, url: () => '/api/seo/counts' },
    {
      nom: 'Demande envoyée sans compte', groupe: 'envoi', poids: 2, methode: 'POST', statut: 201, url: (r) => `/api/immo/listings/${un(r, ctx.aContacter)}/contact`,
      corps: (r, n) => ({ name: `${un(r, PRENOMS)} Visiteur-Test`, email: `mesure.${n}@mesures.wisal.test`, phone: `0600${String(n % 1_000_000).padStart(6, '0')}`, message: 'Bonjour, je souhaite visiter ce local la semaine prochaine. Message fictif.' }),
    },
    // ---- Admin : quelques membres de l'équipe pendant que le site est visité
    { nom: 'Admin : accueil', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/overview' },
    { nom: 'CRM : liste', groupe: 'admin', equipe: true, poids: 2, url: (r) => `/api/admin/crm/leads?${q({ limit: 20, offset: 20 * Math.floor(r() * 5) })}` },
    { nom: 'CRM : pipeline (100 demandes)', groupe: 'admin', equipe: true, poids: 2, url: () => '/api/admin/crm/leads?limit=100&offset=0' },
    { nom: 'CRM : recherche par nom', groupe: 'admin', equipe: true, poids: 1, url: (r) => `/api/admin/crm/leads?${q({ q: un(r, ['Talmouqi', 'visiteur.12', 'Lazgouni']), limit: 20 })}` },
    { nom: 'CRM : tri par délai de réponse', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/crm/leads?sort=first_response_desc&limit=20' },
    { nom: 'CRM : fiche', groupe: 'admin', equipe: true, poids: 2, url: (r) => `/api/admin/crm/leads/${un(r, ctx.demandes)}` },
    { nom: 'CRM : indicateurs (30 jours)', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/crm/stats' },
    { nom: 'Statistiques : entonnoirs', groupe: 'admin', equipe: true, poids: 1, url: () => `/api/admin/stats/funnels?${q({ from: debut, to: fin })}` },
    { nom: 'Admin : modération', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/moderation/listings' },
    { nom: 'Admin : comptes', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/accounts/users?limit=20' },
    { nom: 'Admin : journal des e-mails', groupe: 'admin', equipe: true, poids: 1, url: () => '/api/admin/emails/deliveries' },
  ];
}
