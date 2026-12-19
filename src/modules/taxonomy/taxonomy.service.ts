/**
 * Taxonomie : arbre des catégories par rubrique, administration (créer, renommer, réordonner, déplacer, archiver,
 * fusionner avec réaffectation des contenus, supprimer si inutilisé) et cache des codes actifs.
 */
import { and, asc, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import { taxonomyTerms } from '../../db/schema.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';
import { audit } from '../audit/audit.service.js';
import { tagSlug } from '../tags/tags.normalize.js';
import { dropScheme, setScheme } from './taxonomy.cache.js';
import { isLockedCode, SCHEMES, type SchemeDef, type Usage } from './taxonomy.registry.js';
import { fmt } from '../../shared/utils/message.js';

export type Term = typeof taxonomyTerms.$inferSelect;

function schemeOr404(scheme: string): SchemeDef {
  const def = SCHEMES[scheme];
  if (!def) throw AppError.notFound('Liste de catégories inconnue.');
  return def;
}

/** Termes d'un schéma dans l'ordre de l'arbre (parent puis ses enfants). */
async function ordered(db: DbOrTx, scheme: string, includeArchived = true): Promise<Term[]> {
  const rows = await db
    .select()
    .from(taxonomyTerms)
    .where(and(eq(taxonomyTerms.scheme, scheme), includeArchived ? undefined : eq(taxonomyTerms.status, 'active')))
    .orderBy(asc(taxonomyTerms.sortOrder), asc(taxonomyTerms.labelFr));
  const roots = rows.filter((r) => !r.parentId || !rows.some((p) => p.id === r.parentId));
  return roots.flatMap((r) => [r, ...rows.filter((c) => c.parentId === r.id)]);
}

/** Recharge le cache mémoire (validation et routes /meta). */
export async function refreshCache(db: DbOrTx, only?: string) {
  for (const scheme of only ? [only] : Object.keys(SCHEMES)) {
    const rows = await ordered(db, scheme);
    if (!rows.length) {
      dropScheme(scheme); // schéma vide (pas encore migré) : repli sur la liste historique
      continue;
    }
    const byId = new Map(rows.map((r) => [r.id, r.code]));
    setScheme(
      scheme,
      rows.map((r) => ({ code: r.code, label: r.labelFr, parentCode: r.parentId ? (byId.get(r.parentId) ?? null) : null, status: r.status })),
    );
  }
}

/** Après une modification dans l'admin : cache local rechargé et listes du site revalidées (étiquette `taxonomy`). */
async function afterChange(db: DbOrTx, scheme: string) {
  await refreshCache(db, scheme);
  await requestSiteRevalidation(['taxonomy', ...(SCHEMES[scheme]?.siteTags ?? [])]);
}

let timer: NodeJS.Timeout | undefined;
/** Démarrage du processus web : chargement puis rafraîchissement toutes les 30 s (plusieurs instances restent cohérentes). */
export function startCacheRefresh(db: Db) {
  const run = () => refreshCache(db).catch((err: unknown) => logger.warn({ err }, 'Taxonomie : rechargement du cache impossible'));
  void run();
  timer ??= setInterval(run, 30_000);
  timer.unref();
}

// ================================================================ Lecture

type PublicTerm = { code: string; slug: string; label: string; labelAr: string | null; description: string | null; icon: string | null; seoTitle: string | null; seoDescription: string | null; children?: PublicTerm[] };

export async function publicTree(db: Db, scheme: string) {
  const def = schemeOr404(scheme);
  const rows = await ordered(db, scheme, false);
  const pub = (t: Term): PublicTerm => ({ code: t.code, slug: t.slug, label: t.labelFr, labelAr: t.labelAr, description: t.description, icon: t.icon, seoTitle: t.seoTitle, seoDescription: t.seoDescription });
  const roots = rows.filter((r) => !r.parentId);
  return {
    scheme,
    rubric: def.rubric,
    label: def.label,
    items: roots.map((r) => ({ ...pub(r), ...(def.depth === 2 ? { children: rows.filter((c) => c.parentId === r.id).map(pub) } : {}) })),
  };
}

/** Une requête par colonne d'usage : nombre de contenus par code. */
function usageQuery(u: Usage): SQL {
  const where = u.where ? sql.raw(` and (${u.where})`) : sql``;
  const t = sql.raw(u.table);
  const c = sql.raw(u.column);
  switch (u.kind) {
    case 'text':
      return sql`select ${c} as code, count(*)::int as n from ${t} where ${c} is not null${where} group by 1`;
    case 'text_array':
      return sql`select v as code, count(*)::int as n from ${t}, unnest(${c}) v where true${where} group by 1`;
    case 'jsonb_array':
      return sql`select v as code, count(*)::int as n from ${t}, jsonb_array_elements_text(case when jsonb_typeof(${c}) = 'array' then ${c} else '[]'::jsonb end) v where true${where} group by 1`;
    case 'jsonb_key':
      return sql`select ${c} ->> ${u.key} as code, count(*)::int as n from ${t} where ${c} ? ${u.key}${where} group by 1`;
    case 'jsonb_key_array':
      return sql`select v as code, count(*)::int as n from ${t}, jsonb_array_elements_text(case when jsonb_typeof(${c} -> ${u.key}) = 'array' then ${c} -> ${u.key} else '[]'::jsonb end) v where true${where} group by 1`;
    case 'uuid':
      return sql`select tt.code as code, count(*)::int as n from ${t} join taxonomy_terms tt on tt.id = ${t}.${c} where true${where} group by 1`;
  }
}

export async function usageByCode(db: DbOrTx, scheme: string): Promise<Map<string, Record<string, number>>> {
  const def = schemeOr404(scheme);
  const out = new Map<string, Record<string, number>>();
  for (const u of def.usages) {
    const rows = (await db.execute<{ code: string; n: number }>(usageQuery(u))).rows;
    for (const r of rows) {
      const cur = out.get(r.code) ?? {};
      cur[u.label] = (cur[u.label] ?? 0) + r.n;
      out.set(r.code, cur);
    }
  }
  return out;
}

export function listSchemes() {
  return Object.entries(SCHEMES).map(([key, d]) => ({ key, rubric: d.rubric, label: d.label, depth: d.depth, allowCreate: d.allowCreate, fields: d.fields ?? [] }));
}

export async function adminTree(db: Db, scheme: string) {
  const def = schemeOr404(scheme);
  const rows = await ordered(db, scheme);
  const usage = await usageByCode(db, scheme);
  const known = new Set(rows.map((r) => r.code));
  return {
    scheme: { key: scheme, rubric: def.rubric, label: def.label, depth: def.depth, allowCreate: def.allowCreate, fields: def.fields ?? [] },
    items: rows.map((r) => {
      const u = usage.get(r.code) ?? {};
      return { ...r, locked: r.locked || isLockedCode(def, r.code), usage: u, usageTotal: Object.values(u).reduce((a, b) => a + b, 0) };
    }),
    /** Codes présents dans les contenus mais absents de la liste (anciennes données) : à rattacher par fusion ou création. */
    orphans: [...usage.entries()].filter(([code]) => !known.has(code)).map(([code, u]) => ({ code, usage: u })),
  };
}

// ================================================================ Administration

async function termOr404(db: DbOrTx, id: string): Promise<Term & { def: SchemeDef }> {
  const [t] = await db.select().from(taxonomyTerms).where(eq(taxonomyTerms.id, id));
  if (!t) throw AppError.notFound('Catégorie introuvable.');
  return { ...t, def: schemeOr404(t.scheme) };
}
const locked = (t: Term & { def: SchemeDef }) => t.locked || isLockedCode(t.def, t.code);

async function uniqueSlug(db: DbOrTx, scheme: string, base: string, exceptId?: string) {
  const root = base || 'categorie';
  for (let i = 0; i < 50; i++) {
    const s = i ? `${root}-${i + 1}` : root;
    const [hit] = await db.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, scheme), eq(taxonomyTerms.slug, s), exceptId ? ne(taxonomyTerms.id, exceptId) : undefined));
    if (!hit) return s;
  }
  throw AppError.conflict('SLUG_TAKEN', 'Adresse déjà utilisée.');
}

async function checkParent(db: DbOrTx, def: SchemeDef, scheme: string, parentId: string | null | undefined, selfId?: string) {
  if (!parentId) return null;
  if (def.depth === 1) throw AppError.badRequest('NO_SUBCATEGORY', 'Cette liste n’a pas de sous-catégories.');
  const p = await termOr404(db, parentId);
  if (p.scheme !== scheme) throw AppError.badRequest('BAD_PARENT', 'Catégorie parente d’une autre liste.');
  if (p.parentId) throw AppError.badRequest('TOO_DEEP', 'Deux niveaux au maximum (catégorie → sous-catégorie).');
  if (selfId) {
    if (p.id === selfId) throw AppError.badRequest('BAD_PARENT', 'Une catégorie ne peut pas être sa propre parente.');
    const [child] = await db.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(eq(taxonomyTerms.parentId, selfId)).limit(1);
    if (child) throw AppError.badRequest('HAS_CHILDREN', 'Une catégorie qui a des sous-catégories ne peut pas devenir sous-catégorie.');
  }
  return p.id;
}

/** Champs supplémentaires du schéma : seules les clés déclarées, valeurs dans les bornes ; null = champ vidé. */
function checkExtra(def: SchemeDef, extra: Record<string, unknown> | undefined, current: Record<string, unknown> = {}): Record<string, unknown> | undefined {
  if (extra === undefined) return undefined;
  const out: Record<string, unknown> = { ...current };
  for (const [k, v] of Object.entries(extra)) {
    const f = def.fields?.find((x) => x.key === k);
    if (!f) throw AppError.badRequest('UNKNOWN_FIELD', 'Champ inconnu pour cette liste.');
    if (v === null || v === '') {
      delete out[k];
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || v < f.min || v > f.max) throw AppError.badRequest('INVALID_FIELD', fmt('{champ} : valeur entre {min} et {max}.', { champ: f.label, min: f.min, max: f.max }));
    out[k] = v;
  }
  return out;
}

type TermInput = { labelFr: string; extra?: Record<string, unknown> | undefined; labelAr?: string | null | undefined; description?: string | null | undefined; icon?: string | null | undefined; seoTitle?: string | null | undefined; seoDescription?: string | null | undefined; slug?: string | undefined; code?: string | undefined; parentId?: string | null | undefined };

export async function createTerm(db: Db, scheme: string, input: TermInput, actorId: string) {
  const def = schemeOr404(scheme);
  if (!def.allowCreate) throw AppError.badRequest('CREATE_DISABLED', 'Cette liste porte des règles métier : ajout impossible sans développement (renommer, réordonner et archiver restent possibles).');
  return db.transaction(async (tx) => {
    const parentId = await checkParent(tx, def, scheme, input.parentId);
    const code = input.code ?? tagSlug(input.labelFr).replace(/-/g, '_').slice(0, 60);
    if (!/^[a-z0-9_]{1,60}$/.test(code)) throw AppError.badRequest('INVALID_CODE', 'Libellé invalide.');
    const [dup] = await tx.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(and(eq(taxonomyTerms.scheme, scheme), eq(taxonomyTerms.code, code)));
    if (dup) throw AppError.conflict('TERM_EXISTS', 'Cette catégorie existe déjà (éventuellement archivée).');
    const [{ next }] = (await tx
      .select({ next: sql<number>`coalesce(max(${taxonomyTerms.sortOrder}) + 1, 0)::int` })
      .from(taxonomyTerms)
      .where(and(eq(taxonomyTerms.scheme, scheme), parentId ? eq(taxonomyTerms.parentId, parentId) : isNull(taxonomyTerms.parentId)))) as [{ next: number }];
    const [t] = await tx
      .insert(taxonomyTerms)
      .values({
        scheme,
        parentId,
        code,
        slug: await uniqueSlug(tx, scheme, input.slug ?? tagSlug(input.labelFr)),
        labelFr: input.labelFr,
        labelAr: input.labelAr ?? null,
        description: input.description ?? null,
        icon: input.icon ?? null,
        seoTitle: input.seoTitle ?? null,
        seoDescription: input.seoDescription ?? null,
        extra: checkExtra(def, input.extra) ?? {},
        sortOrder: next,
        createdById: actorId,
      })
      .returning();
    await audit(tx, { actorId, action: 'taxonomy.created', targetType: 'taxonomy_term', targetId: t!.id, meta: { scheme, code } });
    return t!;
  }).then(async (t) => {
    await afterChange(db, scheme);
    return t;
  });
}

export async function updateTerm(db: Db, id: string, input: Partial<Omit<TermInput, 'code' | 'parentId'>>, actorId: string) {
  return db.transaction(async (tx) => {
    const t = await termOr404(tx, id);
    const slug = input.slug && input.slug !== t.slug ? await uniqueSlug(tx, t.scheme, input.slug, id) : t.slug;
    const { slug: _s, extra, ...rest } = input;
    const nextExtra = checkExtra(t.def, extra, t.extra);
    const [u] = await tx.update(taxonomyTerms).set({ ...rest, slug, ...(nextExtra ? { extra: nextExtra } : {}) }).where(eq(taxonomyTerms.id, id)).returning();
    await audit(tx, { actorId, action: 'taxonomy.updated', targetType: 'taxonomy_term', targetId: id, meta: { fields: Object.keys(input) } });
    return u!;
  }).then(async (u) => {
    await afterChange(db, u.scheme);
    return u;
  });
}

/** Ordre d'un niveau (glisser-déposer) : `ids` = frères dans le nouvel ordre. */
export async function reorder(db: Db, scheme: string, parentId: string | null, ids: string[], actorId: string) {
  schemeOr404(scheme);
  await db.transaction(async (tx) => {
    const siblings = await tx
      .select({ id: taxonomyTerms.id })
      .from(taxonomyTerms)
      .where(and(eq(taxonomyTerms.scheme, scheme), parentId ? eq(taxonomyTerms.parentId, parentId) : isNull(taxonomyTerms.parentId)));
    const set = new Set(siblings.map((s) => s.id));
    if (ids.length !== set.size || ids.some((i) => !set.has(i))) throw AppError.badRequest('BAD_ORDER', 'La liste doit contenir exactement les catégories de ce niveau.');
    for (const [i, id] of ids.entries()) await tx.update(taxonomyTerms).set({ sortOrder: i }).where(eq(taxonomyTerms.id, id));
    await audit(tx, { actorId, action: 'taxonomy.reordered', targetType: 'taxonomy_scheme', meta: { scheme, parentId } });
  });
  await afterChange(db, scheme);
}

/** Déplacement sous une autre catégorie (ou à la racine), placé en fin de niveau. */
export async function move(db: Db, id: string, parentId: string | null, actorId: string) {
  return db.transaction(async (tx) => {
    const t = await termOr404(tx, id);
    if (locked(t)) throw AppError.badRequest('LOCKED', 'Catégorie verrouillée (règle métier) : déplacement impossible.');
    const pid = await checkParent(tx, t.def, t.scheme, parentId, id);
    const [{ next }] = (await tx
      .select({ next: sql<number>`coalesce(max(${taxonomyTerms.sortOrder}) + 1, 0)::int` })
      .from(taxonomyTerms)
      .where(and(eq(taxonomyTerms.scheme, t.scheme), pid ? eq(taxonomyTerms.parentId, pid) : isNull(taxonomyTerms.parentId)))) as [{ next: number }];
    const [u] = await tx.update(taxonomyTerms).set({ parentId: pid, sortOrder: next }).where(eq(taxonomyTerms.id, id)).returning();
    await audit(tx, { actorId, action: 'taxonomy.moved', targetType: 'taxonomy_term', targetId: id, meta: { parentId: pid } });
    return u!;
  }).then(async (u) => {
    await afterChange(db, u.scheme);
    return u;
  });
}

export async function setStatus(db: Db, id: string, status: 'active' | 'archived', actorId: string) {
  const t = await termOr404(db, id);
  if (status === 'archived' && locked(t)) throw AppError.badRequest('LOCKED', 'Catégorie verrouillée (règle métier) : archivage impossible.');
  if (status === 'active' && t.mergedIntoId) throw AppError.badRequest('MERGED', 'Une catégorie fusionnée ne peut pas être restaurée.');
  const [u] = await db.update(taxonomyTerms).set({ status }).where(eq(taxonomyTerms.id, id)).returning();
  if (status === 'archived') await db.update(taxonomyTerms).set({ status }).where(eq(taxonomyTerms.parentId, id));
  await audit(db, { actorId, action: status === 'archived' ? 'taxonomy.archived' : 'taxonomy.restored', targetType: 'taxonomy_term', targetId: id });
  await afterChange(db, t.scheme);
  return u!;
}

export async function deleteTerm(db: Db, id: string, actorId: string) {
  const t = await termOr404(db, id);
  if (locked(t)) throw AppError.badRequest('LOCKED', 'Catégorie verrouillée (règle métier) : suppression impossible.');
  const [child] = await db.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(eq(taxonomyTerms.parentId, id)).limit(1);
  if (child) throw AppError.conflict('HAS_CHILDREN', 'Déplacez ou supprimez d’abord ses sous-catégories.');
  const used = Object.values((await usageByCode(db, t.scheme)).get(t.code) ?? {}).reduce((a, b) => a + b, 0);
  if (used) throw AppError.conflict('TERM_IN_USE', fmt('Catégorie utilisée par {n} contenu(s) : fusionnez-la dans une autre pour les réaffecter, ou archivez-la.', { n: used }));
  await db.update(taxonomyTerms).set({ mergedIntoId: null }).where(eq(taxonomyTerms.mergedIntoId, id));
  await db.delete(taxonomyTerms).where(eq(taxonomyTerms.id, id));
  await audit(db, { actorId, action: 'taxonomy.deleted', targetType: 'taxonomy_term', targetId: id, meta: { scheme: t.scheme, code: t.code } });
  await afterChange(db, t.scheme);
}

function reassignQuery(u: Usage, from: string, to: string, scheme: string): SQL {
  const where = u.where ? sql.raw(` and (${u.where})`) : sql``;
  const t = sql.raw(u.table);
  const c = sql.raw(u.column);
  const replaced = (src: SQL) => sql`(select coalesce(jsonb_agg(distinct case when v = ${from} then ${to} else v end), '[]'::jsonb) from jsonb_array_elements_text(${src}) v)`;
  switch (u.kind) {
    case 'text':
      return sql`update ${t} set ${c} = ${to} where ${c} = ${from}${where}`;
    case 'text_array':
      return sql`update ${t} set ${c} = array(select distinct x from unnest(array_replace(${c}, ${from}::text, ${to}::text)) x) where ${from} = any(${c})${where}`;
    case 'jsonb_array':
      return sql`update ${t} set ${c} = ${replaced(c)} where jsonb_typeof(${c}) = 'array' and ${c} ? ${from}${where}`;
    case 'jsonb_key':
      return sql`update ${t} set ${c} = jsonb_set(${c}, ${`{${u.key}}`}::text[], to_jsonb(${to}::text)) where ${c} ->> ${u.key} = ${from}${where}`;
    case 'jsonb_key_array':
      return sql`update ${t} set ${c} = jsonb_set(${c}, ${`{${u.key}}`}::text[], ${replaced(sql`${c} -> ${u.key}`)}) where jsonb_typeof(${c} -> ${u.key}) = 'array' and ${c} -> ${u.key} ? ${from}${where}`;
    case 'uuid':
      return sql`update ${t} set ${c} = (select id from taxonomy_terms where scheme = ${scheme} and code = ${to}) where ${c} = (select id from taxonomy_terms where scheme = ${scheme} and code = ${from})${where}`;
  }
}

export async function mergePreview(db: DbOrTx, sourceId: string, targetId: string) {
  if (sourceId === targetId) throw AppError.badRequest('SAME_TERM', 'Choisissez une autre catégorie.');
  const [a, b] = [await termOr404(db, sourceId), await termOr404(db, targetId)];
  if (a.scheme !== b.scheme) throw AppError.badRequest('OTHER_SCHEME', 'Les deux catégories doivent appartenir à la même liste.');
  if (locked(a)) throw AppError.badRequest('LOCKED', 'Catégorie verrouillée (règle métier) : fusion impossible.');
  if (b.status !== 'active') throw AppError.badRequest('TARGET_ARCHIVED', 'La catégorie de destination doit être active.');
  const [child] = await db.select({ id: taxonomyTerms.id }).from(taxonomyTerms).where(eq(taxonomyTerms.parentId, sourceId)).limit(1);
  if (child) throw AppError.badRequest('HAS_CHILDREN', 'Déplacez d’abord ses sous-catégories.');
  const usage = (await usageByCode(db, a.scheme)).get(a.code) ?? {};
  return { source: { id: a.id, code: a.code, label: a.labelFr }, target: { id: b.id, code: b.code, label: b.labelFr }, usage, total: Object.values(usage).reduce((x, y) => x + y, 0) };
}

/** Fusion A → B : contenus réaffectés (toutes les colonnes du registre), A archivé avec redirection vers B. */
export async function merge(db: Db, sourceId: string, targetId: string, actorId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from taxonomy_terms where id in (${sourceId}::uuid, ${targetId}::uuid) for update`);
    const preview = await mergePreview(tx, sourceId, targetId);
    const src = await termOr404(tx, sourceId);
    const def = schemeOr404(src.scheme);
    for (const u of def.usages) await tx.execute(reassignQuery(u, preview.source.code, preview.target.code, src.scheme));
    if (def.rubric === 'academy') {
      // Les tags dérivés du thème suivent la formation
      await tx.execute(sql`delete from tag_links where origin = 'derived' and course_id in (select id from academy_courses where theme = ${preview.target.code})`);
      await tx.execute(sql`insert into tag_links (tag_id, target, course_id, origin) select t.id, 'course', c.id, 'derived' from academy_courses c join tags t on ('academy.theme:' || c.theme) = any(t.source_keys) and t.status = 'active' where c.theme = ${preview.target.code} on conflict do nothing`);
    }
    await tx.update(taxonomyTerms).set({ status: 'archived', mergedIntoId: targetId }).where(eq(taxonomyTerms.id, sourceId));
    await tx.update(taxonomyTerms).set({ mergedIntoId: targetId }).where(eq(taxonomyTerms.mergedIntoId, sourceId));
    await audit(tx, { actorId, action: 'taxonomy.merged', targetType: 'taxonomy_term', targetId: sourceId, meta: { into: targetId, from: preview.source.code, to: preview.target.code, usage: preview.usage } });
    return { ...preview, scheme: (await termOr404(tx, targetId)).scheme };
  }).then(async (r) => {
    await afterChange(db, r.scheme);
    return r;
  });
}
