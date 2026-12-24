/**
 * Articles de démonstration (Actualités) (développement uniquement) : 2 articles et 1 guide rédigés pour Wisal,
 * sans chiffres inventés, avec couvertures générées (aucune image d'un autre site). Marqués « exemple » : signalés sur le site et
 * retirés par « Supprimer les exemples ». Refusé en production.
 *   npm run seed:media
 */
import { randomBytes } from 'node:crypto';
import sharp from 'sharp';
import { and, eq } from 'drizzle-orm';
import { env } from '../src/config/env.js';
import { db, pool } from '../src/db/client.js';
import { cmsPages, mediaCategories, users } from '../src/db/schema.js';
import { hashPassword } from '../src/modules/auth/password.js';
import { cleanHtml } from '../src/modules/cms/cms.schema.js';
import { createPage, setPublication, uploadMedia } from '../src/modules/cms/cms.service.js';
import { setMeta } from '../src/modules/media/media.service.js';
import { closeSiteQueue } from '../src/shared/revalidate.js';
import { generateReferralCode } from '../src/shared/utils/crypto.js';

if (env.NODE_ENV === 'production') {
  process.stderr.write('Interdit en production.\n');
  process.exit(1);
}

async function coverImage(seed: number): Promise<Buffer> {
  const [a, b] = [['#0B5FA5', '#0F766E'], ['#0F766E', '#0B5FA5'], ['#0A4A82', '#14B8A6']][seed % 3]!;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="900">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs>
    <rect width="1600" height="900" fill="url(#g)"/>
    <circle cx="${1200 - seed * 120}" cy="260" r="320" fill="#ffffff" opacity="0.08"/>
    <circle cx="${300 + seed * 90}" cy="760" r="240" fill="#ffffff" opacity="0.06"/>
    <rect x="160" y="300" width="${520 + seed * 60}" height="28" rx="14" fill="#ffffff" opacity="0.35"/>
    <rect x="160" y="360" width="380" height="28" rx="14" fill="#ffffff" opacity="0.25"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const p = (s: string) => `<p>${s}</p>`;

const ARTICLES = [
  {
    type: 'guide' as const,
    slug: 'ouvrir-son-cabinet-dentaire-au-maroc',
    title: 'Ouvrir son cabinet dentaire au Maroc : les grandes étapes',
    excerpt: 'Projet, local, démarches, financement, équipement : la feuille de route pour s’installer sans rien oublier.',
    rubric: 'immo' as const,
    category: 'installation',
    tags: ['installation', 'local', 'financement'],
    featured: true,
    blocks: [
      {
        type: 'rich_text',
        html: [
          p('S’installer en libéral est un projet qui se prépare sur plusieurs mois. Ce guide rassemble les étapes dans l’ordre où elles se présentent le plus souvent, avec les points de vigilance à chaque fois.'),
          '<h2>1. Définir son projet</h2>',
          p('Commencez par préciser le type d’activité visé (omnipratique, orthodontie, implantologie…), le nombre de fauteuils, la ville et le quartier. Ces choix déterminent la surface du local, le budget d’équipement et le montant à financer.'),
          '<h2>2. Trouver le bon local</h2>',
          p('Un cabinet dentaire a des besoins techniques précis : arrivées d’eau et évacuations à chaque poste, puissance électrique suffisante, place pour le compresseur et l’aspiration, ventilation, accessibilité pour les patients. Faites vérifier ces points avant de signer, et assurez-vous que l’usage professionnel est autorisé par le règlement de copropriété ou le bail.'),
          '<h2>3. Effectuer les démarches</h2>',
          p('Renseignez-vous tôt auprès du Conseil de l’Ordre des médecins dentistes sur les formalités d’installation et d’exercice en cabinet. Si vous prévoyez des appareils de radiologie, leur détention et leur utilisation sont soumises à autorisation de l’autorité de sûreté radiologique : intégrez ce délai dans votre calendrier.'),
          '<h2>4. Financer l’installation</h2>',
          p('Le financement couvre en général les travaux d’aménagement, l’équipement et un fonds de roulement pour les premiers mois. Crédit professionnel et leasing peuvent se combiner ; comparer plusieurs offres et préparer un dossier solide (prévisionnel, devis) facilite l’accord.'),
          '<h2>5. Équiper le cabinet</h2>',
          p('Fauteuils, stérilisation, imagerie, informatique : établissez une liste priorisée et demandez des devis comparables. Le matériel d’occasion vérifié peut réduire l’investissement de départ, à condition de contrôler la garantie et l’historique d’entretien.'),
        ].join(''),
      },
      {
        type: 'cards',
        title: 'Avancer avec Wisal',
        items: [
          { title: 'Trouver un local', text: 'Plateaux médicaux et cabinets équipés.', href: '/immo' },
          { title: 'Reprendre un cabinet', text: 'Cabinets à céder, en toute confidentialité.', href: '/transfer' },
          { title: 'Financer son projet', text: 'Simulation et demande de financement.', href: '/finance' },
          { title: 'S’équiper', text: 'Catalogue et comparateur de matériel.', href: '/equip' },
        ],
      },
      {
        type: 'faq',
        title: 'Questions fréquentes',
        items: [
          { question: 'Faut-il acheter ou louer son local ?', answer: p('Louer limite l’investissement de départ et laisse de la souplesse ; acheter constitue un patrimoine mais mobilise davantage de financement. Le bon choix dépend de votre apport, de la ville et de votre horizon.') },
          { question: 'Reprendre un cabinet existant, est-ce plus simple ?', answer: p('Une reprise apporte une patientèle et des installations en place, mais demande d’analyser attentivement les comptes, l’état du matériel et les conditions du bail.') },
          { question: 'Combien de temps prévoir ?', answer: p('Cela dépend surtout des travaux et des autorisations. Prévoyez une marge confortable entre la signature du local et l’ouverture.') },
        ],
      },
    ],
  },
  {
    type: 'article' as const,
    slug: 'choisir-un-local-pour-son-cabinet-la-check-list-technique',
    title: 'Choisir un local pour son cabinet : la check-list technique',
    excerpt: 'Eau, électricité, aspiration, accessibilité : les points à contrôler lors de la visite pour éviter les mauvaises surprises.',
    rubric: 'immo' as const,
    category: 'installation',
    tags: ['local', 'travaux'],
    featured: false,
    blocks: [
      {
        type: 'rich_text',
        html: [
          p('Un local peut sembler idéal sur les photos et se révéler coûteux à adapter. Emportez cette check-list lors des visites.'),
          '<h2>Réseaux et fluides</h2>',
          '<ul><li>Arrivées d’eau et évacuations possibles à chaque futur poste de soins.</li><li>Puissance électrique disponible et état du tableau.</li><li>Emplacement pour le compresseur et l’aspiration, avec possibilité d’isolation phonique.</li></ul>',
          '<h2>Accueil des patients</h2>',
          '<ul><li>Accès pour les personnes à mobilité réduite (ascenseur, largeur des portes).</li><li>Visibilité depuis la rue et facilité de stationnement.</li><li>Lumière naturelle et ventilation des salles.</li></ul>',
          '<h2>Cadre juridique</h2>',
          '<ul><li>Usage professionnel autorisé par le bail ou le règlement de copropriété.</li><li>Durée du bail, conditions de renouvellement et de cession.</li><li>Travaux autorisés et répartition des frais avec le propriétaire.</li></ul>',
          p('En cas de doute, faites accompagner la visite par un professionnel de l’aménagement de cabinets : son avis sur la faisabilité et le coût des travaux est souvent décisif.'),
        ].join(''),
      },
      { type: 'cta', title: 'Des locaux adaptés aux cabinets dentaires', text: 'Parcourez les annonces immobilières de Wisal.', ctaLabel: 'Voir les annonces', ctaHref: '/immo' },
    ],
  },
  {
    type: 'article' as const,
    slug: 'fauteuil-dentaire-neuf-ou-occasion-comment-decider',
    title: 'Fauteuil dentaire neuf ou d’occasion : comment décider',
    excerpt: 'Budget, garantie, maintenance et revente : les critères pour arbitrer sereinement.',
    rubric: 'equip' as const,
    category: 'equipement',
    tags: ['fauteuil', 'occasion', 'équipement'],
    featured: false,
    blocks: [
      {
        type: 'rich_text',
        html: [
          p('Le fauteuil est le poste central du cabinet. Neuf ou d’occasion, la décision engage pour plusieurs années : voici les critères à passer en revue.'),
          '<h2>Le neuf : garantie et dernières fonctionnalités</h2>',
          p('Un fauteuil neuf bénéficie de la garantie constructeur, des réglages ergonomiques récents et d’un historique sans inconnue. L’investissement est plus élevé, mais il se finance bien, notamment en leasing.'),
          '<h2>L’occasion : un budget allégé, sous conditions</h2>',
          p('Un fauteuil d’occasion peut convenir parfaitement s’il a été entretenu régulièrement. Demandez le carnet d’entretien, vérifiez la disponibilité des pièces détachées et faites contrôler l’appareil par un technicien avant l’achat.'),
          '<h2>Les questions à se poser</h2>',
          '<ul><li>Quelle garantie est proposée, et par qui ?</li><li>Le service après-vente intervient-il dans votre ville ?</li><li>L’installation et la mise en service sont-elles comprises ?</li><li>Le modèle est-il compatible avec vos autres équipements ?</li></ul>',
        ].join(''),
      },
      {
        type: 'faq',
        items: [{ question: 'Qu’est-ce que le matériel d’occasion vérifié sur Wisal ?', answer: p('Ce sont des équipements dont l’état a été contrôlé avant leur mise en ligne. Les détails du contrôle figurent sur chaque annonce.') }],
      },
      { type: 'cta', title: 'Comparer les équipements', ctaLabel: 'Voir les équipements', ctaHref: '/equip' },
    ],
  },
];

// Auteur de démonstration : compte équipe « Rédaction Wisal »
const authorEmail = 'redaction.demo@wisal.test';
let [author] = await db.select().from(users).where(eq(users.email, authorEmail));
if (!author) {
  [author] = await db
    .insert(users)
    .values({ email: authorEmail, passwordHash: await hashPassword(randomBytes(24).toString('hex')), firstName: 'Rédaction', lastName: 'Wisal', phone: '', kind: 'staff', accountType: 'candidate', status: 'active', emailVerifiedAt: new Date(), referralCode: generateReferralCode() })
    .returning();
}

let created = 0;
for (const [i, a] of ARTICLES.entries()) {
  const [exists] = await db.select({ id: cmsPages.id }).from(cmsPages).where(and(eq(cmsPages.type, a.type), eq(cmsPages.slug, a.slug)));
  if (exists) {
    // Contenu chargé avant que la marque n'existe : seulement celui de l'auteur de démonstration, jamais un article de l'équipe
    await db.update(cmsPages).set({ isExample: true }).where(and(eq(cmsPages.id, exists.id), eq(cmsPages.authorId, author!.id)));
    continue;
  }
  const media = await uploadMedia(db, await coverImage(i), author!.id);
  const blocks = a.blocks.map((b) => (b.type === 'rich_text' ? { ...b, html: cleanHtml(b.html as string) } : b));
  const page = await createPage(db, { type: a.type, slug: a.slug, title: a.title, excerpt: a.excerpt, coverKey: media.key, rubric: a.rubric, city: null, blocks, seo: { noindex: false } }, author!.id);
  const [cat] = await db.select({ id: mediaCategories.id }).from(mediaCategories).where(eq(mediaCategories.slug, a.category));
  await setMeta(db, page.id, { categoryId: cat?.id ?? null, tags: a.tags, sources: [], featured: a.featured }, author!.id);
  await setPublication(db, page.id, 'publish', undefined, author!.id);
  await db.update(cmsPages).set({ isExample: true, publishedAt: new Date(Date.now() - i * 86_400_000) }).where(eq(cmsPages.id, page.id));
  created++;
}
process.stdout.write(`Actualités : ${created} contenu(s) créé(s), ${ARTICLES.length - created} déjà présent(s).\n`);
// La publication met en file une revalidation du site (BullMQ) : fermer la file, sinon sa connexion Redis garde le script en vie.
await closeSiteQueue();
await pool.end();
