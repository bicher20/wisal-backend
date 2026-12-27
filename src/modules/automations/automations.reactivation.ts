/**
 * Réactivation des comptes inactifs (demande de Marouane du 19/12 : « ce que font les meilleurs, une campagne
 * d'activation » avant toute anonymisation). Benchmark : LinkedIn et Airbnb relancent avec du contenu personnalisé
 * (« X nouvelles offres pour vous »), Doctolib et Google préviennent longtemps avant la fermeture d'un compte inactif
 * et une simple connexion suffit à le garder. D'où : deux tentatives personnalisées (6 et 12 mois par défaut),
 * reconnexion par code en un clic, puis seulement le cycle loi 09-08 (règle « Comptes inactifs », désactivée par défaut).
 */
import { and, eq, gt, inArray, isNotNull, lt, not, sql } from 'drizzle-orm';
import { EXEMPLE } from '../confiance/confiance.js';
import { isLive } from '../listings/listings.service.js';
import type { Db } from '../../db/client.js';
import { academyCourses, academySessions, candidateProfiles, leads, listings, organizations, memberships, tagLinks, users } from '../../db/schema.js';
import { escape } from '../../shared/email/templates.js';
import { RUBRIC_LABELS } from '../leads/leads.schema.js';
import { alreadyHandled, dispatch, type RunContext, type Target } from './automations.engine.js';
import type { RuleRunner } from './automations.rules.js';

const D = 24 * 3600_000;
const RUBRIC = RUBRIC_LABELS as Record<string, string>;
const monthsAgo = (now: Date, m: number) => {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - m);
  return d;
};
const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`;

type Inactive = { id: string; email: string; firstName: string; accountType: string; lastSeen: Date };

/** Nouveautés depuis la dernière visite, selon le profil : jamais de donnée personnelle d'un tiers, seulement des nombres. */
export async function newsFor(db: Db, u: Inactive, now: Date): Promise<string[]> {
  const since = new Date(u.lastSeen);
  const lines: string[] = [];
  // En ligne, et pas un exemple : on n'annonce que du vrai
  const nouvelles = and(isLive(), not(EXEMPLE.listing()))!;
  // Candidats et étudiants : offres d'emploi correspondant à leurs compétences, puis dans leur ville
  if (u.accountType === 'candidate' || u.accountType === 'student') {
    const [p] = await db.select({ city: candidateProfiles.city }).from(candidateProfiles).where(eq(candidateProfiles.userId, u.id));
    const [byTags] = (await db.execute<{ n: number }>(sql`
      select count(distinct l.id)::int as n from ${listings} l
      join ${tagLinks} tl on tl.listing_id = l.id
      join ${tagLinks} tc on tc.tag_id = tl.tag_id and tc.candidate_id = ${u.id}
      where l.rubric = 'career' and l.published_at > ${since} and l.id in (select id from ${listings} where ${nouvelles})`)).rows;
    if (byTags && byTags.n > 0) lines.push(`${plural(byTags.n, 'offre d’emploi correspond', 'offres d’emploi correspondent')} à vos compétences`);
    if (p?.city) {
      const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(listings).where(and(eq(listings.rubric, 'career'), nouvelles, gt(listings.publishedAt, since), sql`lower(${listings.city}) = ${p.city.toLowerCase()}`));
      if (c && c.n > 0) lines.push(`${plural(c.n, 'nouvelle offre', 'nouvelles offres')} à ${p.city}`);
    }
  }
  // Recruteurs (offres publiées) : nouveaux profils de la CVthèque partageant leurs tags
  const [cands] = (await db.execute<{ n: number }>(sql`
    select count(distinct cp.user_id)::int as n from ${listings} l
    join ${tagLinks} tl on tl.listing_id = l.id
    join ${tagLinks} tc on tc.tag_id = tl.tag_id and tc.candidate_id is not null
    join ${candidateProfiles} cp on cp.user_id = tc.candidate_id
    where l.owner_id = ${u.id} and l.rubric = 'career' and cp.visibility = 'searchable' and cp.created_at > ${since}`)).rows;
  if (cands && cands.n > 0) lines.push(`${plural(cands.n, 'nouveau candidat correspond', 'nouveaux candidats correspondent')} à vos offres`);
  // Rubrique et ville de ses annonces ou demandes (sinon de sa structure)
  const [own] = await db.select({ rubric: listings.rubric, city: listings.city }).from(listings).where(and(eq(listings.ownerId, u.id), sql`${listings.rubric} <> 'career'`)).orderBy(sql`${listings.updatedAt} desc`).limit(1);
  const [lead] = own ? [] : await db.select({ rubric: leads.rubric, city: leads.city }).from(leads).where(and(eq(leads.requesterId, u.id), inArray(leads.rubric, ['immo', 'transfer', 'equip']))).orderBy(sql`${leads.createdAt} desc`).limit(1);
  const [org] = own || lead ? [] : await db.select({ city: organizations.city }).from(memberships).innerJoin(organizations, eq(organizations.id, memberships.organizationId)).where(and(eq(memberships.userId, u.id), isNotNull(organizations.city))).limit(1);
  const rubric = own?.rubric ?? lead?.rubric ?? null;
  const city = own?.city ?? lead?.city ?? org?.city ?? null;
  if (rubric || city) {
    const [n] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(listings)
      .where(and(nouvelles, gt(listings.publishedAt, since), rubric ? eq(listings.rubric, rubric) : sql`${listings.rubric} <> 'career'`, city ? sql`lower(${listings.city}) = ${city.toLowerCase()}` : undefined));
    if (n && n.n > 0) lines.push(`${plural(n.n, 'nouvelle annonce', 'nouvelles annonces')}${rubric ? ` ${RUBRIC[rubric] ?? rubric}` : ''}${city ? ` à ${city}` : ''}`);
  }
  // Formations à venir (praticiens, assistants, étudiants)
  if (['practitioner', 'candidate', 'student'].includes(u.accountType)) {
    const [f] = await db.select({ n: sql<number>`count(*)::int` }).from(academySessions).innerJoin(academyCourses, eq(academyCourses.id, academySessions.courseId)).where(and(eq(academySessions.status, 'scheduled'), eq(academyCourses.status, 'published'), not(EXEMPLE.course()), gt(academySessions.startsAt, now), lt(academySessions.startsAt, new Date(now.getTime() + 60 * D))));
    if (f && f.n > 0) lines.push(`${plural(f.n, 'session de formation', 'sessions de formation')} dans les deux prochains mois`);
  }
  return lines.slice(0, 4);
}

export const reactivation: RuleRunner = {
  async run(db, ctx: RunContext) {
    const first = Number(ctx.cfg.params.firstMonths);
    const second = Math.max(Number(ctx.cfg.params.secondMonths), first + 1);
    const lastSeen = sql<Date>`coalesce(${users.lastLoginAt}, ${users.createdAt})`;
    const rows = (await db
      .select({ id: users.id, email: users.email, firstName: users.firstName, accountType: users.accountType, lastSeen })
      .from(users)
      .where(
        and(
          eq(users.kind, 'customer'),
          eq(users.status, 'active'),
          eq(users.isExample, false),
          sql`${lastSeen} < ${monthsAgo(ctx.now, first)}`,
          // Pas déjà relancé pour cette étape de cette période d'inactivité (évite de bloquer la file sur les mêmes comptes)
          sql`not exists (select 1 from automation_sends s where s.rule_key = 'reactivation' and s.subject_key = 'reactivation:' || ${users.id} || ':' || to_char(${lastSeen} at time zone 'UTC', 'YYYY-MM-DD') || ':' || (case when ${lastSeen} < ${monthsAgo(ctx.now, second)} then '2' else '1' end))`,
        ),
      )
      .orderBy(sql`${lastSeen} desc`)
      .limit(Number(ctx.cfg.params.maxPerRun))) as Inactive[];
    // Étape : 1 entre la 1re et la 2e échéance, 2 au-delà ; la clé contient la date de dernière visite :
    // une reconnexion fait sortir le compte du cycle, une nouvelle période d'inactivité en ouvre un autre
    const keyOf = (u: Inactive) => {
      const step = new Date(u.lastSeen) < monthsAgo(ctx.now, second) ? 2 : 1;
      return { step, key: `reactivation:${u.id}:${new Date(u.lastSeen).toISOString().slice(0, 10)}:${step}` };
    };
    const done = await alreadyHandled(db, 'reactivation', rows.map((u) => keyOf(u).key));
    let sent = 0;
    let skipped = 0;
    for (const u of rows) {
      const { step, key } = keyOf(u);
      if (done.has(key)) continue;
      const news = await newsFor(db, u, ctx.now);
      const items = news.length ? news : [String(ctx.cfg.params.fallback)];
      const t: Target = {
        subjectKey: key,
        userId: u.id,
        email: u.email,
        vars: { firstName: u.firstName, nouveautesHtml: `<ul>${items.map((i) => `<li>${escape(i)}</li>`).join('')}</ul>`, resume: items.join(' · ') },
        // E-mail : connexion par code pré-remplie ; cloche : l'espace (vue une fois connecté)
        path: `/connexion?methode=code&email=${encodeURIComponent(u.email)}`,
        bellPath: '/espace',
        ...(step === 2 ? { emailVariant: 'relance' } : {}),
        meta: { step, lastSeen: new Date(u.lastSeen).toISOString(), news: news.length },
      };
      const r = await dispatch(db, 'reactivation', t, ctx);
      if (r === 'sent') sent++;
      else if (r !== 'duplicate') skipped++;
    }
    return { candidates: rows.length, sent, skipped, converted: 0 };
  },
  /** Réactivé : connexion après le message. */
  converted: async (db, s) => {
    if (!s.userId) return false;
    const [u] = await db.select({ l: users.lastLoginAt }).from(users).where(eq(users.id, s.userId));
    return Boolean(u?.l && u.l > s.createdAt);
  },
};
