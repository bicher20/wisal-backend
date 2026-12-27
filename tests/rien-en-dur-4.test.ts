import { readFileSync } from 'node:fs';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { projectEvents, supplyOrderEvents } from '../src/db/schema.js';
import { CONTENT_DEFS, CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { historyText, listLabels, refreshContentCache, textOf } from '../src/modules/content/content.service.js';
import { CONDITIONS } from '../src/modules/equip/equip.schema.js';
import { registeredAgent, resetDb, staffAgent, agent } from './helpers.js';

type Staff = Awaited<ReturnType<typeof staffAgent>>;
const put = (s: Staff, path: string, body: unknown) => s.a.put(path).set('X-CSRF-Token', s.csrf).send(body as object);
const del = (s: Staff, path: string) => s.a.delete(path).set('X-CSRF-Token', s.csrf);
const setEntry = (s: Staff, key: string, value: unknown) => put(s, `/api/admin/dictionary/entries/${key}`, { value });
const resetEntry = (s: Staff, key: string) => del(s, `/api/admin/dictionary/entries/${key}`);

afterAll(async () => {
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
});
beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
});

const designBrief = () => ({
  rubric: 'design',
  city: 'Casablanca',
  message: 'Cabinet de deux fauteuils à aménager dans un plateau neuf.',
  details: { surfaceM2: 110, chairs: 2, budgetMad: 600000, timeline: 'within_3_months', premises: 'found_elsewhere', services: ['space_planning'] },
  partnerConsent: true,
});

describe('rien en dur, lot 4 : espace personnel et pages du site', () => {
  it('textes générés depuis le site : groupes « Espace personnel » et « Fiches… », servis au site, défaut valide', async () => {
    const espace = CONTENT_DEFS.filter((d) => d.key.startsWith('espace.'));
    const site = CONTENT_DEFS.filter((d) => d.key.startsWith('site.'));
    expect(espace.length).toBeGreaterThan(500);
    expect(site.length).toBeGreaterThan(700);
    expect(espace.every((d) => d.group === 'espace')).toBe(true);
    expect(site.every((d) => d.group === 'fiches')).toBe(true);
    for (const d of [...espace, ...site]) {
      if (d.kind === 'text') for (const v of d.vars ?? []) expect(d.default, d.key).toContain(`{${v}}`);
    }
    const { a } = await agent();
    const dict = (await a.get('/api/content/dictionary').expect(200)).body;
    expect(dict.texts['espace.menu.apercu']).toBe('Aperçu');
    expect(dict.texts['espace.credits.mes_credits'] ?? dict.texts['espace.menu.credits']).toBeTruthy();
  });

  it('défaut → modification par un rédacteur → visible dans le dictionnaire → retour au défaut', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { a } = await agent();
    await setEntry(ed, 'espace.menu.apercu', { fr: 'Tableau de bord' }).expect(200);
    expect((await a.get('/api/content/dictionary')).body.texts['espace.menu.apercu']).toBe('Tableau de bord');
    await resetEntry(ed, 'espace.menu.apercu').expect(200);
    expect((await a.get('/api/content/dictionary')).body.texts['espace.menu.apercu']).toBe('Aperçu');
    // Variables protégées : un texte qui perd {page} est refusé
    expect((await setEntry(ed, 'espace.meta.gabarit', { fr: 'Mon espace' })).status).toBe(400);
    await setEntry(ed, 'espace.meta.gabarit', { fr: '{page} · Espace Wisal' }).expect(200);
    // Un membre sans droit de rédaction ne modifie rien
    const sales = await staffAgent('karim@wisal.ma', 'sales');
    expect((await setEntry(sales, 'espace.menu.apercu', { fr: 'X' })).status).toBe(403);
  });
});

describe('rien en dur, lot 4 : listes d’options servies par l’API', () => {
  it('libellés et ordre modifiables (/api/equip/meta), valeurs fixes, retour au défaut', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { a } = await agent();
    expect((await a.get('/api/equip/meta').expect(200)).body.conditions).toEqual(CONDITIONS);
    const items = [
      { value: 'used', label: { fr: 'Seconde main' } },
      { value: 'new', label: { fr: 'Neuf' } },
      { value: 'demo', label: { fr: 'Démonstration' } },
      { value: 'refurbished', label: { fr: 'Reconditionné' } },
    ];
    await setEntry(ed, 'option.etat_equipement', { items }).expect(200);
    const meta = (await a.get('/api/equip/meta').expect(200)).body.conditions as Record<string, string>;
    expect(meta.used).toBe('Seconde main');
    expect(Object.keys(meta)).toEqual(['used', 'new', 'demo', 'refurbished']);
    expect((await a.get('/api/content/dictionary')).body.lists['option.etat_equipement'][0]).toEqual({ value: 'used', label: 'Seconde main' });
    // Ajout ou retrait impossibles : valeurs liées au code
    expect((await setEntry(ed, 'option.etat_equipement', { items: [...items, { value: 'broken', label: { fr: 'HS' } }] })).status).toBe(400);
    expect((await setEntry(ed, 'option.etat_equipement', { items: items.slice(1) })).status).toBe(400);
    // Masquer impossible sur une liste « labels »
    expect((await setEntry(ed, 'option.etat_equipement', { items: items.map((i, n) => (n ? i : { ...i, hidden: true })) })).status).toBe(400);
    await resetEntry(ed, 'option.etat_equipement').expect(200);
    expect((await a.get('/api/equip/meta')).body.conditions).toEqual(CONDITIONS);
  });

  it('chaque /meta applique les listes du dictionnaire (formation, emploi, financement, immobilier, laboratoires, projets)', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const { a } = await agent();
    const rename = async (key: string, value: string, label: string) => {
      const def = CONTENT_INDEX.get(key)!;
      if (def.kind !== 'list') throw new Error(key);
      await setEntry(ed, key, { items: def.default.map((d) => ({ value: d.value, label: { fr: d.value === value ? label : d.label } })) }).expect(200);
    };
    await rename('option.format_formation', 'elearning', 'À distance');
    await rename('option.specialites', 'general', 'Omnipratique générale');
    await rename('option.type_financement', 'leasing', 'Crédit-bail');
    await rename('option.unite_prix_immo', 'month', 'mensuel');
    await rename('option.materiaux_labo', 'zircone', 'Zircone monolithique');
    await rename('option.teintier_labo', 'vita_classical', 'Teintier VITA classique');
    await rename('statut.bon_labo', 'sent', 'Transmis');
    await rename('option.delai_projet', 'asap', 'Au plus vite');
    await setEntry(ed, 'finance.avertissement', { fr: 'Simulation sans engagement.' }).expect(200);
    expect((await a.get('/api/academy/meta')).body.formats.elearning).toBe('À distance');
    expect((await a.get('/api/career/meta')).body.specialties.general).toBe('Omnipratique générale');
    const fin = (await a.get('/api/finance/meta')).body;
    expect(fin.types.leasing).toBe('Crédit-bail');
    expect(fin.disclaimer).toBe('Simulation sans engagement.');
    expect((await a.get('/api/immo/meta')).body.priceUnits.month).toBe('mensuel');
    const lab = (await a.get('/api/lab/meta')).body;
    expect(lab.materials.zircone).toBe('Zircone monolithique');
    expect(lab.shadeSystems.vita_classical.label).toBe('Teintier VITA classique');
    expect(lab.shadeSystems.vita_classical.values).toContain('A2');
    expect(lab.statuses.sent).toBe('Transmis');
    expect((await a.get('/api/pros/meta')).body.timelines.asap).toBe('Au plus vite');
  });

  it('types de compte : masquables (sauf tous), retirés du dictionnaire public, l’API garde le type', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const def = CONTENT_INDEX.get('option.type_compte')!;
    if (def.kind !== 'list') throw new Error('liste attendue');
    expect(def.mode).toBe('hideable');
    const items = def.default.map((d) => ({ value: d.value, label: { fr: d.label }, description: { fr: d.description! }, ...(d.value === 'advertiser' ? { hidden: true } : {}) }));
    await setEntry(ed, 'option.type_compte', { items }).expect(200);
    const { a } = await agent();
    const types = (await a.get('/api/content/dictionary')).body.lists['option.type_compte'] as { value: string }[];
    expect(types.map((t) => t.value)).not.toContain('advertiser');
    expect(types).toHaveLength(10); // 11 types dont « Architecte / entreprise de travaux » (parcours-24, 20/12), « Annonceur » masqué
    // L'inscription d'un annonceur reste acceptée par l'API (comptes existants, liens d'invitation)
    await registeredAgent({ email: 'annonceur@example.ma', accountType: 'advertiser', organizationName: 'Pub Dentaire' });
  });

  it('listLabels : ordre de l’admin, valeurs du code toujours présentes', () => {
    expect(Object.keys(listLabels('option.etat_equipement', CONDITIONS))).toEqual(Object.keys(CONDITIONS));
  });
});

describe('rien en dur, lot 4 : historiques au dictionnaire', () => {
  it('suivi d’un projet : texte composé à la lecture, modifiable, variables, retour au défaut ; note de l’équipe gardée', async () => {
    const dentist = await registeredAgent({ email: 'dr@example.ma' });
    const created = await dentist.post('/api/projects', designBrief());
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    const [ev] = await db.select().from(projectEvents).where(eq(projectEvents.requestId, id));
    expect(ev).toMatchObject({ type: 'received', note: null, messageKey: 'historique.projet.recue' });
    const timeline = async () => (await dentist.a.get(`/api/projects/mine/${id}`).expect(200)).body.timeline as { type: string; note: string | null }[];
    expect((await timeline())[0]!.note).toBe('Demande reçue par l’équipe Wisal.');

    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await setEntry(ed, 'historique.projet.recue', { fr: 'Votre demande est bien arrivée chez Wisal.' }).expect(200);
    expect((await timeline())[0]!.note).toBe('Votre demande est bien arrivée chez Wisal.');
    // Variables : {nombre} obligatoire
    expect((await setEntry(ed, 'historique.projet.transmise_plusieurs', { fr: 'Demande transmise.' })).status).toBe(400);
    await setEntry(ed, 'historique.projet.transmise_plusieurs', { fr: 'Transmise à {nombre} pros.' }).expect(200);
    await db.insert(projectEvents).values({ requestId: id, type: 'forwarded', messageKey: 'historique.projet.transmise_plusieurs', messageVars: { nombre: 3 } });
    await db.insert(projectEvents).values({ requestId: id, type: 'in_progress', note: 'Chantier prévu le 5 janvier.' });
    const t = await timeline();
    expect(t.map((e) => e.note)).toEqual(['Votre demande est bien arrivée chez Wisal.', 'Transmise à 3 pros.', 'Chantier prévu le 5 janvier.']);
    await resetEntry(ed, 'historique.projet.recue').expect(200);
    expect((await timeline())[0]!.note).toBe('Demande reçue par l’équipe Wisal.');
    // Non servis au site (texte composé par l'API)
    const { a } = await agent();
    expect((await a.get('/api/content/dictionary')).body.texts['historique.projet.recue']).toBeUndefined();
  });

  it('historyText : note saisie prioritaire, clé inconnue ignorée', () => {
    expect(historyText({ note: 'Motif saisi', messageKey: 'historique.commande.rembourse' })).toBe('Motif saisi');
    expect(historyText({ note: null, messageKey: 'historique.commande.rembourse' })).toBe(textOf('historique.commande.rembourse'));
    expect(historyText({ note: null, messageKey: 'historique.inconnu' })).toBeNull();
    expect(historyText({ note: null })).toBeNull();
  });

  it('reprise (migration 0047) : phrases d’origine converties en clés, notes saisies intactes, idempotente', async () => {
    const dentist = await registeredAgent({ email: 'dr2@example.ma' });
    const id = (await dentist.post('/api/projects', designBrief())).body.id as string;
    await db.delete(projectEvents).where(eq(projectEvents.requestId, id));
    await db.insert(projectEvents).values([
      { requestId: id, type: 'received', note: 'Demande reçue par l’équipe Wisal.' },
      { requestId: id, type: 'forwarded', note: 'Votre demande a été transmise à 4 professionnels sélectionnés.' },
      { requestId: id, type: 'in_progress', note: 'Note libre de l’équipe.' },
    ]);
    const file = readFileSync(new URL('../drizzle/0047_rien_en_dur_4_historiques.sql', import.meta.url), 'utf8');
    for (let i = 0; i < 2; i++) for (const stmt of file.split('--> statement-breakpoint')) await db.execute(sql.raw(stmt));
    const rows = await db.select().from(projectEvents).where(eq(projectEvents.requestId, id));
    const by = Object.fromEntries(rows.map((r) => [r.type, r]));
    expect(by.received).toMatchObject({ note: null, messageKey: 'historique.projet.recue' });
    expect(by.forwarded).toMatchObject({ note: null, messageKey: 'historique.projet.transmise_plusieurs', messageVars: { nombre: 4 } });
    expect(by.in_progress).toMatchObject({ note: 'Note libre de l’équipe.', messageKey: null });
    expect(historyText(by.forwarded!)).toBe('Votre projet a été présenté à 4 professionnels. Ils ne voient vos coordonnées qu’avec votre accord.');
    // Commandes : même reprise
    expect(file).toContain('supply_order_events');
    expect(supplyOrderEvents.messageKey.name).toBe('message_key');
  });
});
