import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, DbOrTx } from '../../db/client.js';
import { contentEntries, contentEntryVersions } from '../../db/schema.js';
import { requestSiteRevalidation } from '../../shared/revalidate.js';
import { AppError } from '../../shared/utils/AppError.js';
import { logger } from '../../shared/utils/logger.js';
import { audit } from '../audit/audit.service.js';
import { fillMsg } from '../../shared/utils/message.js';
import { promiseVars } from '../leads/leads.promesse.js';
import { getSetting, SETTINGS, type SettingValue } from '../settings/settings.service.js';
import { CONTENT_DEFS, CONTENT_INDEX, ERROR_KEY_BY_MESSAGE, GROUPS, type ContentDef, type ListDef, type TextDef } from './content.registry.js';

export const CONTENT_LOCALES = ['fr', 'ar'] as const;
export type ContentLocale = (typeof CONTENT_LOCALES)[number];
/** Étiquette de cache du site : dictionnaire + listes servies par les /meta des rubriques. */
export const CONTENT_SITE_TAG = 'content-dictionary';
const MAX_VERSIONS = 50;

type Loc = { fr: string; ar?: string | undefined };
export type TextValue = Loc;
export type ListValue = { items: { value: string; label: Loc; description?: Loc | undefined; hidden?: boolean | undefined }[] };

// ------------------------------------------------------------------ Validation selon la déclaration

/** Texte en clair (aucune balise) : le site l'affiche comme texte, jamais comme HTML. */
const plain = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} caractères au plus.`)
    .refine((v) => !/[<>]/.test(v), 'Les caractères < et > ne sont pas acceptés.');
const loc = (max: number) => z.strictObject({ fr: plain(max).min(1, 'Le texte français est obligatoire.'), ar: plain(max).optional() }).transform((v) => (v.ar ? v : { fr: v.fr }));

function textSchema(def: TextDef) {
  return loc(def.max).superRefine((v, ctx) => {
    // Les variables {x} attendues par le site doivent rester présentes (sinon un lien ou un montant disparaît)
    for (const name of def.vars ?? []) {
      for (const l of ['fr', 'ar'] as const) {
        const s = v[l];
        if (s !== undefined && !s.includes(`{${name}}`)) ctx.addIssue({ code: 'custom', path: [l], message: `La variable {${name}} doit rester dans le texte.` });
      }
    }
  });
}

function listSchema(def: ListDef) {
  const item = z.strictObject({
    value:
      def.mode !== 'free'
        ? z.string()
        : def.valuePattern
          ? z.string().trim().regex(new RegExp(def.valuePattern.regex), def.valuePattern.message)
          : z.string().trim().regex(/^[a-z0-9_-]{1,40}$/, 'Code en minuscules, chiffres, - ou _.'),
    label: loc(120),
    description: loc(300).optional(),
    hidden: z.boolean().optional(),
  });
  return z
    .strictObject({ items: z.array(item).max(def.maxItems ?? 60) })
    .superRefine((v, ctx) => {
      const values = v.items.map((i) => i.value);
      if (new Set(values).size !== values.length) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Une valeur apparaît deux fois.' });
      if (def.mode !== 'free') {
        // Valeurs liées au code : ni ajout ni retrait possibles
        const expected = def.default.map((d) => d.value).sort();
        if (JSON.stringify([...values].sort()) !== JSON.stringify(expected)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Les valeurs de cette liste sont fixées par le site : seuls les libellés changent.' });
      }
      v.items.forEach((i, n) => {
        if (i.hidden && def.mode === 'labels') ctx.addIssue({ code: 'custom', path: ['items', n, 'hidden'], message: 'Cette liste ne permet pas de masquer une valeur.' });
        if (i.hidden && i.value === 'other') ctx.addIssue({ code: 'custom', path: ['items', n, 'hidden'], message: '« Autre » doit rester proposé.' });
      });
      if (v.items.length && v.items.every((i) => i.hidden)) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Au moins une valeur doit rester visible.' });
    })
    .transform((v) => ({
      items: v.items.map((i) => ({ value: i.value, label: i.label, ...(i.description && def.withDescription ? { description: i.description } : {}), ...(i.hidden ? { hidden: true } : {}) })),
    }));
}

export function parseValue(def: ContentDef, value: unknown): TextValue | ListValue {
  const r = (def.kind === 'text' ? textSchema(def) : listSchema(def)).safeParse(value);
  // erreur-dynamique : message de validation technique (Zod) de l'écran Libellés et listes
  if (!r.success) throw AppError.badRequest('VALIDATION_ERROR', r.error.issues[0]?.message ?? 'Valeur invalide.', { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  return r.data;
}

/** Valeur par défaut (texte du code) au format stocké. */
export function defaultValue(def: ContentDef): TextValue | ListValue {
  if (def.kind === 'text') return { fr: def.default };
  return { items: def.default.map((d) => ({ value: d.value, label: { fr: d.label }, ...(d.description ? { description: { fr: d.description } } : {}), ...(d.hidden ? { hidden: true } : {}) })) };
}

const getDef = (key: string) => {
  const def = CONTENT_INDEX.get(key);
  if (!def) throw AppError.notFound('Libellé inconnu.');
  return def;
};

// ------------------------------------------------------------------ Cache mémoire (lecture par les /meta, e-mails…)

let overrides = new Map<string, unknown>();
/** Variables communes à tous les textes : délai de rappel promis, recalculé avec le réglage `leads.responseHours`. */
let shared: Record<string, string> | undefined;
let promise: SettingValue<'leads.responseHours'> = SETTINGS['leads.responseHours'].default;
let loadedAt = 0;
let loading: Promise<void> | undefined;
const TTL_MS = 30_000;

async function load(db: DbOrTx) {
  const rows = await db.select({ key: contentEntries.key, value: contentEntries.value }).from(contentEntries);
  promise = await getSetting(db, 'leads.responseHours');
  overrides = new Map(rows.map((r) => [r.key, r.value]));
  shared = undefined;
  loadedAt = Date.now();
}

/** Recharge les valeurs modifiées (toutes les 30 s au plus, ou aussitôt après une modification dans ce processus). */
export async function refreshContentCache(db: DbOrTx, force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < TTL_MS) return;
  loading ??= load(db).finally(() => (loading = undefined));
  await loading;
}

/**
 * Valeurs ajoutées par le code depuis l'enregistrement d'une liste aux valeurs fixées : elles prennent leur place, avec le texte par défaut. Les
 * libellés choisis par l'équipe restent, au lieu d'être tous perdus parce qu'il en manque un.
 */
function withNewValues(def: ContentDef, saved: unknown): unknown {
  const items = (saved as Partial<ListValue> | null)?.items;
  if (def.kind !== 'list' || def.mode === 'free' || !Array.isArray(items)) return saved;
  const missing = (defaultValue(def) as ListValue).items.filter((d) => !items.some((i) => i.value === d.value));
  if (!missing.length) return saved;
  const out = [...items];
  for (const m of missing) {
    const before = def.default.slice(0, def.default.findIndex((d) => d.value === m.value)).map((d) => d.value);
    out.splice(Math.max(0, ...before.map((v) => out.findIndex((i) => i.value === v) + 1)), 0, m);
  }
  return { items: out };
}

/** Valeur courante (modifiée ou par défaut) d'une clé, lue dans le cache mémoire. */
function current(def: ContentDef): TextValue | ListValue {
  const o = withNewValues(def, overrides.get(def.key));
  if (o) {
    // Une valeur enregistrée devenue incompatible (clé changée dans le code) retombe sur le défaut, sans casser la page
    const r = (def.kind === 'text' ? textSchema(def) : listSchema(def)).safeParse(o);
    if (r.success) return r.data;
    logger.warn({ key: def.key }, 'Libellé enregistré incompatible avec sa déclaration : valeur par défaut servie');
  }
  return defaultValue(def);
}

/** `{rappel}` et `{rappel_court}` remplacés partout où un texte les cite ; les autres variables restent à l'appelant. */
export function fillShared(s: string): string {
  if (!/\{rappel(_court)?\}/.test(s)) return s;
  // Les morceaux de la phrase ne se citent pas eux-mêmes : une variable commune y resterait telle quelle
  shared ??= promiseVars(promise, (key, vars) => fillMsg(raw(key), vars ?? {}));
  return fillMsg(s, shared);
}
const raw = (key: string) => (current(CONTENT_INDEX.get(key)!) as TextValue).fr;

const pick = (l: Loc | undefined, locale: ContentLocale) => (l ? fillShared(locale === 'ar' && l.ar ? l.ar : l.fr) : undefined);

/**
 * Libellés d'une liste sous forme { valeur: libellé }, pour les /meta des rubriques et les e-mails.
 * `base` = constante du code : ses valeurs restent la référence (une valeur absente du dictionnaire garde son libellé).
 */
export function listLabels<T extends Record<string, string>>(key: string, base: T, locale: ContentLocale = 'fr'): T {
  const def = CONTENT_INDEX.get(key);
  if (!def || def.kind !== 'list') return base;
  const items = (current(def) as ListValue).items;
  // Ordre de l'admin (l'ordre des clés d'un objet JSON est conservé), puis les valeurs du code absentes du dictionnaire
  const out: Record<string, string> = {};
  for (const i of items) if (i.value in base) out[i.value] = pick(i.label, locale) ?? base[i.value]!;
  for (const [k, v] of Object.entries(base)) if (!(k in out)) out[k] = v;
  return out as T;
}

/** Descriptions d'une liste sous forme { valeur: description } ; celles du code pour une valeur sans description enregistrée. */
export function listDescriptions(key: string, base: Record<string, string>, locale: ContentLocale = 'fr'): Record<string, string> {
  const def = CONTENT_INDEX.get(key);
  if (!def || def.kind !== 'list') return base;
  const items = (current(def) as ListValue).items;
  return Object.fromEntries(Object.entries(base).map(([v, d]) => [v, pick(items.find((i) => i.value === v)?.description, locale) ?? d]));
}

/** Texte courant d'une clé « texte » (API : PDF, e-mails…), avec variables {x} remplacées ; défaut du code sinon. */
export function textOf(key: string, vars?: Record<string, string | number>, locale: ContentLocale = 'fr'): string {
  const def = CONTENT_INDEX.get(key);
  if (!def || def.kind !== 'text') throw new Error(`Clé de texte inconnue : ${key}`);
  const s = pick(current(def) as TextValue, locale)!;
  return vars ? fillMsg(s, vars) : s;
}

/** Éléments visibles d'une liste (ordre de l'admin, options masquées retirées). */
export function listItems(key: string, locale: ContentLocale = 'fr'): { value: string; label: string; description?: string }[] {
  const def = CONTENT_INDEX.get(key);
  if (!def || def.kind !== 'list') throw new Error(`Liste inconnue : ${key}`);
  return (current(def) as ListValue).items
    .filter((i) => !i.hidden)
    .map((i) => {
      const description = pick(i.description, locale);
      return { value: i.value, label: pick(i.label, locale)!, ...(description ? { description } : {}) };
    });
}

/**
 * Message d'erreur métier tel que l'équipe l'a rédigé (dictionnaire « Messages d'erreur »), variables remplacées.
 * Un message absent du dictionnaire (nouveau code pas encore extrait) est renvoyé tel quel.
 */
export function errorMessage(template: string, vars: Record<string, string | number> | undefined, locale: ContentLocale = 'fr'): string {
  const key = ERROR_KEY_BY_MESSAGE.get(template);
  const s = key ? textOf(key, undefined, locale) : template;
  return vars ? fillMsg(s, vars) : s;
}

/** Dictionnaire public d'une langue : textes et listes (options masquées retirées). */
export async function publicDictionary(db: DbOrTx, locale: ContentLocale) {
  await refreshContentCache(db);
  const texts: Record<string, string> = {};
  const lists: Record<string, { value: string; label: string; description?: string }[]> = {};
  for (const def of CONTENT_DEFS) {
    if (def.public === false) continue;
    const v = current(def);
    if (def.kind === 'text') texts[def.key] = pick(v as TextValue, locale)!;
    else
      lists[def.key] = (v as ListValue).items
        .filter((i) => !i.hidden)
        .map((i) => {
          const description = pick(i.description, locale);
          return { value: i.value, label: pick(i.label, locale)!, ...(description ? { description } : {}) };
        });
  }
  return { locale, texts, lists };
}

// ------------------------------------------------------------------ Admin

export function adminGroups() {
  return Object.entries(GROUPS).map(([key, label]) => ({ key, label, count: CONTENT_DEFS.filter((d) => d.group === key).length }));
}

function adminView(def: ContentDef, row?: { value: unknown; version: number; updatedAt: Date; updatedById: string | null }) {
  return {
    key: def.key,
    kind: def.kind,
    group: def.group,
    groupLabel: GROUPS[def.group],
    label: def.label,
    help: def.help ?? (def.kind === 'text' && def.default.includes('{rappel') ? '{rappel} donne le délai et les horaires de rappel, {rappel_court} le délai seul. Ils viennent de Paramètres → CRM : gardez-les plutôt que d’écrire un délai.' : null),
    path: def.path ?? null,
    ...(def.kind === 'text'
      ? { max: def.max, multiline: def.multiline ?? false, vars: def.vars ?? [] }
      : { mode: def.mode, withDescription: def.withDescription ?? false, maxItems: def.maxItems ?? 60, valuePattern: def.valuePattern ?? null }),
    default: defaultValue(def),
    value: row ? current(def) : defaultValue(def),
    modified: Boolean(row),
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt ?? null,
    updatedById: row?.updatedById ?? null,
  };
}

/** Liste pour l'écran « Libellés et listes » : recherche dans la clé, la description et les textes (défaut et modifiés). */
export async function adminList(db: Db, f: { group?: string | undefined; q?: string | undefined; modified?: boolean | undefined }) {
  await refreshContentCache(db, true);
  const rows = new Map((await db.select().from(contentEntries)).map((r) => [r.key, r]));
  const q = f.q?.trim().toLocaleLowerCase('fr');
  return CONTENT_DEFS.filter((d) => !f.group || d.group === f.group)
    .map((d) => adminView(d, rows.get(d.key)))
    .filter((v) => (f.modified === undefined || v.modified === f.modified) && (!q || JSON.stringify([v.key, v.label, v.default, v.value]).toLocaleLowerCase('fr').includes(q)));
}

export async function adminGet(db: Db, key: string) {
  const def = getDef(key);
  await refreshContentCache(db, true);
  const [row] = await db.select().from(contentEntries).where(eq(contentEntries.key, key));
  return adminView(def, row);
}

async function write(db: Db, key: string, value: TextValue | ListValue | null, actorId: string, action: string, meta?: Record<string, unknown>) {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(contentEntries).where(eq(contentEntries.key, key)).for('update');
    const [last] = await tx.select({ v: sql<number>`coalesce(max(${contentEntryVersions.version}), 0)::int` }).from(contentEntryVersions).where(eq(contentEntryVersions.key, key));
    const version = Math.max(row?.version ?? 0, last?.v ?? 0) + 1;
    if (value === null) await tx.delete(contentEntries).where(eq(contentEntries.key, key));
    else if (row) await tx.update(contentEntries).set({ value, version, updatedById: actorId }).where(eq(contentEntries.key, key));
    else await tx.insert(contentEntries).values({ key, value, version, updatedById: actorId });
    await tx.insert(contentEntryVersions).values({ key, version, value, createdById: actorId });
    await tx.execute(sql`delete from content_entry_versions where key = ${key} and version <= ${version - MAX_VERSIONS}`);
    await audit(tx, { actorId, action, targetType: 'content', targetId: key, meta: { version, ...meta } });
  });
  await refreshContentCache(db, true);
  // Le site sert la nouvelle valeur aussitôt (dictionnaire + /meta des rubriques qui portent ces listes)
  await requestSiteRevalidation([CONTENT_SITE_TAG]);
}

export async function setEntry(db: Db, key: string, raw: unknown, actorId: string) {
  const def = getDef(key);
  const value = parseValue(def, raw);
  // Identique au défaut : on n'enregistre pas de copie (la clé suit alors les évolutions du texte par défaut)
  await write(db, key, JSON.stringify(value) === JSON.stringify(defaultValue(def)) ? null : value, actorId, 'content.updated');
  return adminGet(db, key);
}

export async function resetEntry(db: Db, key: string, actorId: string) {
  getDef(key);
  await write(db, key, null, actorId, 'content.reset');
  return adminGet(db, key);
}

export async function listEntryVersions(db: Db, key: string) {
  const def = getDef(key);
  const rows = await db.select().from(contentEntryVersions).where(eq(contentEntryVersions.key, key)).orderBy(desc(contentEntryVersions.version));
  return rows.map((r) => ({ version: r.version, value: r.value ?? defaultValue(def), isDefault: r.value === null, createdById: r.createdById, createdAt: r.createdAt }));
}

/** Retour à une version précédente : elle devient une nouvelle version (l'historique n'est jamais réécrit). */
export async function restoreEntryVersion(db: Db, key: string, version: number, actorId: string) {
  const def = getDef(key);
  const [v] = await db.select().from(contentEntryVersions).where(and(eq(contentEntryVersions.key, key), eq(contentEntryVersions.version, version)));
  if (!v) throw AppError.notFound('Version introuvable.');
  // Une ancienne version incompatible avec la déclaration actuelle est refusée proprement
  const value = v.value === null ? null : parseValue(def, withNewValues(def, v.value));
  await write(db, key, value, actorId, 'content.restored', { from: version });
  return adminGet(db, key);
}

/**
 * Texte d'un évènement d'historique (projets, commandes) : note saisie par l'équipe si elle existe, sinon texte courant
 * du dictionnaire (clé `historique.*` + variables enregistrées avec l'évènement), sinon rien.
 */
export function historyText(e: { note: string | null; messageKey?: string | null; messageVars?: Record<string, string | number> | null }): string | null {
  if (e.note) return e.note;
  if (!e.messageKey || !CONTENT_INDEX.has(e.messageKey)) return null;
  return textOf(e.messageKey, e.messageVars ?? undefined);
}
