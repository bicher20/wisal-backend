import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db/client.js';
import { emailTemplates, notifications } from '../src/db/schema.js';
import { CONTENT_INDEX } from '../src/modules/content/content.registry.js';
import { refreshContentCache } from '../src/modules/content/content.service.js';
import { EMAIL_DEFS, EMAIL_INDEX } from '../src/modules/emails/emails.catalog.js';
import { renderMail, templateErrors } from '../src/modules/emails/emails.templates.js';
import { styleBody } from '../src/shared/email/design/body.js';
import { applySections, renderBody, syntaxErrors } from '../src/shared/email/render.js';
import { devOutbox } from '../src/shared/email/mailer.js';
import { agent, registeredAgent, resetDb, staffAgent } from './helpers.js';

type Staff = Awaited<ReturnType<typeof staffAgent>>;
const put = (s: Staff, p: string, body: unknown) => s.a.put(p).set('X-CSRF-Token', s.csrf).send(body as object);
const del = (s: Staff, p: string) => s.a.delete(p).set('X-CSRF-Token', s.csrf);

beforeEach(async () => {
  await resetDb();
  await db.execute(sql`truncate table content_entries, content_entry_versions`);
  await refreshContentCache(db, true);
});

describe('moteur des modèles d’e-mails', () => {
  it('passages conditionnels, inverses, imbriqués ; paragraphe vide retiré ; bouton placé', () => {
    const vars = { a: 'x', b: '', c: 'y' };
    expect(applySections('{{#a}}A{{#c}}C{{/c}}{{/a}}{{^b}}pas B{{/b}}{{#b}}B{{/b}}', vars)).toBe('ACpas B');
    expect(renderBody({ subject: 's', body: '<p>Un</p><p>{{#b}}masqué{{/b}}</p><p>{{bouton}}</p><p>Fin</p>', buttonLabel: 'Ouvrir {{a}}' }, vars, 'https://wisal.ma/{{a}}')).toBe('<p>Un</p><p><a href="https://wisal.ma/x">Ouvrir x</a></p><p>Fin</p>');
    // Sans {{bouton}} : bouton ajouté à la fin ; sans texte de bouton : aucun bouton
    expect(renderBody({ subject: 's', body: '<p>Un</p>', buttonLabel: 'Go' }, {}, 'https://wisal.ma')).toBe('<p>Un</p><p><a href="https://wisal.ma">Go</a></p>');
    expect(renderBody({ subject: 's', body: '<p>Un</p><p>{{bouton}}</p>', buttonLabel: '' }, {}, 'https://wisal.ma')).toBe('<p>Un</p>');
    // Valeurs échappées (sauf fragments *Html construits par le code)
    expect(renderBody({ subject: 's', body: '<p>{{n}}</p><ul>{{listeHtml}}</ul>' }, { n: '<b>', listeHtml: '<li>ok</li>' })).toBe('<p>&lt;b&gt;</p><ul><li>ok</li></ul>');
  });

  it('erreurs de syntaxe détectées', () => {
    expect(syntaxErrors('{{#a}}x')).toHaveLength(1);
    expect(syntaxErrors('{{#a}}x{{/b}}')).toHaveLength(1);
    expect(syntaxErrors('{{a}')).toHaveLength(1);
    expect(syntaxErrors('{{#a}}x{{/a}} {{b}}')).toEqual([]);
  });

  it('note discrète de l’éditeur : même rendu que l’ancien texte gris', () => {
    expect(styleBody('<p class="note">Ignorez cet e-mail.</p>')).toBe(styleBody('<p style="color:#666">Ignorez cet e-mail.</p>'));
  });

  it('chaque modèle par défaut est valide (variables connues, obligatoires présentes, passages fermés)', () => {
    for (const d of EMAIL_DEFS) {
      expect(templateErrors(d.key, { subject: d.subject, preheader: d.preheader ?? '', body: d.body, buttonLabel: d.button?.label ?? '' }), d.key).toEqual([]);
      for (const v of d.vars) if (!d.automation) expect(v.label.length, `${d.key}.${v.name}`).toBeGreaterThan(3);
    }
    expect(EMAIL_DEFS.filter((d) => !d.automation).length).toBeGreaterThanOrEqual(39);
  });

  it('aucun e-mail n’est plus construit en dur : plus aucun appel à layout() dans les modules', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
    const offenders = files('src/modules').filter((f) => /\blayout\(/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('chaque clé de modèle utilisée par le code est déclarée', () => {
    const src = readdirSync('src/modules', { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.ts')).map((e) => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
    for (const m of src.matchAll(/renderMail\([^,]+, '([a-z_]+)'/g)) expect(EMAIL_INDEX.has(m[1]!), m[1]).toBe(true);
    for (const m of src.matchAll(/notif(?:Text|teamText)?\((?:tx|db)(?: as Db)?, '([a-z_.]+)'/g)) expect(CONTENT_INDEX.has(`notif.${m[1]}.titre`), m[1]).toBe(true);
    for (const m of src.matchAll(/teamText\((?:tx|db)(?: as Db)?, '([a-z_.]+)'/g)) expect(CONTENT_INDEX.has(`notif.${m[1]}.titre`), m[1]).toBe(true);
    // Variantes construites par le code
    for (const k of ['projet_in_progress', 'projet_completed', 'projet_cancelled', 'fiche_pro_approve', 'fiche_pro_reject', 'fiche_pro_suspend', 'annonce_publish', 'annonce_unpublish', 'annonce_request_changes', 'annonce_archive', 'formation_publish', 'formation_unpublish', 'formation_request_changes', 'formation_archive', 'equipe.quota_cartes', 'equipe.quota_cartes_bascule', 'equipe.quota_emails_jour', 'equipe.quota_emails_mois', 'credit_ajoute', 'credits_ajoutes', 'credits_ajustes'])
      expect(CONTENT_INDEX.has(`notif.${k}.titre`), k).toBe(true);
    for (const d of EMAIL_DEFS) if (!d.automation && d.key.startsWith('supply_order_')) expect(d.subject).toMatch(/^Commande \{\{code\}\} /);
  });
});

describe('Contenus → E-mails automatiques', () => {
  it('sans modification : texte par défaut (celui d’avant), variables documentées', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const list = await ed.get('/api/admin/cms/email-templates').expect(200);
    const ack = list.body.items.find((i: { key: string }) => i.key === 'lead_ack');
    expect(ack).toMatchObject({ group: 'leads', hasButton: true, custom: null, default: { subject: 'Votre demande {{reference}} est bien reçue', buttonLabel: 'Suivre ma demande' } });
    expect(ack.vars.map((v: { name: string }) => v.name)).toEqual(['firstName', 'reference', 'rubric', 'link', 'callback']);
    expect(list.body.groups.academy).toBe('Formation');
    expect(list.body.items.find((i: { key: string }) => i.key === 'verify_email').vars.find((v: { name: string }) => v.name === 'code').required).toBe(true);
    const m = await renderMail(db, 'search_alert', { firstName: 'Salma', total: 2, plural: '1', alertName: 'Casa', itemsHtml: '<li>a</li><li>b</li>', link: 'https://wisal.ma/espace/alertes' });
    expect(m.subject).toBe('2 nouvelles annonces pour « Casa »');
    expect(m.html).toContain('class="btn"');
    expect(m.html).toContain('Gérer mes alertes');
    const one = await renderMail(db, 'search_alert', { firstName: 'Salma', total: 1, plural: '', alertName: 'Casa', itemsHtml: '<li>a</li>', link: 'https://wisal.ma' });
    expect(one.subject).toBe('1 nouvelle annonce pour « Casa »');
  });

  it('modification (objet, préheader, corps, bouton) utilisée à l’envoi réel, puis retour au défaut', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await put(ed, '/api/admin/cms/email-templates/lead_ack', {
      subject: 'Merci {{firstName}} — {{reference}}',
      preheader: 'Votre demande {{rubric}} est entre de bonnes mains',
      body: '<h1>Merci !</h1><p>Demande {{rubric}} bien reçue.</p><p>{{bouton}}</p><p class="note">Réponse sous 24 h.</p><script>alert(1)</script>',
      buttonLabel: 'Voir ma demande',
    }).expect(204);
    const dr = await registeredAgent({ firstName: '<b>Amal</b>' });
    await dr.post('/api/leads', { rubric: 'immo', type: 'contact_annonce' }).expect(201);
    const mail = devOutbox.find((x) => x.tag === 'lead_ack')!;
    expect(mail.subject).toMatch(/^Merci <b>Amal<\/b> — WSL-/);
    expect(mail.html).toContain('Votre demande Immobilier est entre de bonnes mains');
    expect(mail.html).toContain('>Merci !</h1>');
    expect(mail.html).toMatch(/class="btn"[^>]*>Voir ma demande</);
    expect(mail.html).toContain('class="muted"');
    expect(mail.html).not.toContain('<script>');
    const row = (await db.select().from(emailTemplates).where(eq(emailTemplates.key, 'lead_ack')))[0]!;
    expect(row.buttonLabel).toBe('Voir ma demande');
    await del(ed, '/api/admin/cms/email-templates/lead_ack').expect(204);
    devOutbox.length = 0;
    await dr.post('/api/leads', { rubric: 'immo', type: 'contact_annonce', message: 'Autre demande' }).expect(201);
    expect(devOutbox.find((x) => x.tag === 'lead_ack')!.subject).toMatch(/^Votre demande WSL-.* est bien reçue$/);
  });

  it('variables manquantes, inconnues ou passages mal fermés : refusés', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const missing = await put(ed, '/api/admin/cms/email-templates/verify_email', { subject: 'Votre code', body: '<p>Bonjour {{firstName}}</p>' });
    expect(missing.status).toBe(400);
    expect(missing.body).toMatchObject({ code: 'INVALID_TEMPLATE' });
    expect(missing.body.message).toContain('{{code}}');
    const unknown = await put(ed, '/api/admin/cms/email-templates/lead_ack', { subject: 'Demande {{reference}}', body: '<p>Bonjour {{prenom}}</p>' });
    expect(unknown.status).toBe(400);
    expect(unknown.body.message).toContain('{{prenom}}');
    expect((await put(ed, '/api/admin/cms/email-templates/lead_ack', { subject: 'Demande', body: '<p>{{#rubric}}x</p>' })).status).toBe(400);
    expect((await put(ed, '/api/admin/cms/email-templates/geo_quota', { subject: 'Quota', body: '<p>{{bouton}}</p>' })).status).toBe(400);
    expect(await db.select().from(emailTemplates)).toHaveLength(0);
  });

  it('droits : rédacteur (can_edit_content) seulement', async () => {
    const sales = await staffAgent('vente@wisal.ma', 'sales');
    expect((await sales.get('/api/admin/cms/email-templates')).status).toBe(403);
    expect((await put(sales, '/api/admin/cms/email-templates/lead_ack', { subject: 'Demande {{reference}}', body: '<p>x</p>' })).status).toBe(403);
    expect((await del(sales, '/api/admin/cms/email-templates/lead_ack')).status).toBe(403);
    const user = await registeredAgent();
    expect((await user.get('/api/admin/cms/email-templates')).status).toBe(403);
    const { a } = await agent();
    expect((await a.get('/api/admin/cms/email-templates')).status).toBe(401);
  });

  it('aperçu d’un brouillon non enregistré : enveloppe réelle, données d’exemple, erreurs signalées', async () => {
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    const p = await ed.post('/api/admin/emails/previews/template/academy_registration', { subject: 'Inscrit : {{course}}', body: '<p>{{where}}</p><p>{{#paidOnline}}Payé{{/paidOnline}}</p><p>{{bouton}}</p>', buttonLabel: 'Mon espace' }).expect(200);
    expect(p.body.subject).toBe('Inscrit : Implantologie : les bases chirurgicales');
    expect(p.body.html).toContain('Casablanca, Hôtel Atlas');
    expect(p.body.html).toMatch(/class="btn"[^>]*>Mon espace</);
    expect(p.body.errors).toEqual([]);
    const bad = await ed.post('/api/admin/emails/previews/template/academy_registration', { subject: 'X {{inconnue}}', body: '<p>x</p>' }).expect(200);
    expect(bad.body.errors[0]).toContain('{{inconnue}}');
    // Aperçu du texte actuel (par défaut) de chaque modèle
    for (const k of ['staff_invite', 'daily_digest', 'supply_order_shipped', 'email_quota', 'auto_lead_unhandled']) {
      const r = await ed.get(`/api/admin/emails/previews/${k}`);
      expect(r.status, k).toBe(200);
      expect(r.body.html).toContain('data:image/png;base64,');
    }
  });
});

describe('notifications (dictionnaire « Notifications »)', () => {
  it('texte par défaut, puis texte de l’équipe avec variables ; variable supprimée refusée', async () => {
    const dr = await registeredAgent({ email: 'dr@exemple.ma' });
    await dr.post('/api/leads', { rubric: 'immo', type: 'contact_annonce' }).expect(201);
    const [n1] = await db.select().from(notifications).where(eq(notifications.type, 'lead.received'));
    expect(n1!.title).toBe('Demande bien reçue');
    expect(n1!.body).toMatch(/^Référence WSL-.*\. Un conseiller Wisal vous rappelle sous 2 h \(7 j\/7 de 9 h à 19 h, hors jours fériés\)\.$/);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    expect(CONTENT_INDEX.get('notif.demande_recue.texte')?.group).toBe('notifications');
    const bad = await put(ed, '/api/admin/dictionary/entries/notif.demande_recue.texte', { value: { fr: 'Merci, nous vous rappelons.' } });
    expect(bad.status).toBe(400);
    await put(ed, '/api/admin/dictionary/entries/notif.demande_recue.titre', { value: { fr: 'C’est noté !' } }).expect(200);
    await put(ed, '/api/admin/dictionary/entries/notif.demande_recue.texte', { value: { fr: 'Dossier {reference} : un conseiller vous rappelle.' } }).expect(200);
    await dr.post('/api/leads', { rubric: 'equip', type: 'devis' }).expect(201);
    const all = await db.select().from(notifications).where(eq(notifications.type, 'lead.received'));
    const last = all.find((n) => n.id !== n1!.id)!;
    expect(last.title).toBe('C’est noté !');
    expect(last.body).toMatch(/^Dossier WSL-\S+ : un conseiller vous rappelle\.$/);
    // Textes réservés à l'API : jamais servis au site
    const { a } = await agent();
    const dict = await a.get('/api/content/dictionary').expect(200);
    expect(dict.body.texts['notif.demande_recue.titre']).toBeUndefined();
  });
});

describe('formulaires, filtres et pages ville (dictionnaire)', () => {
  it('textes des formulaires et des filtres servis au site, modifiables, retour au défaut', async () => {
    const forms = [...CONTENT_INDEX.values()].filter((d) => d.group === 'forms');
    expect(forms.length).toBeGreaterThan(400);
    expect(CONTENT_INDEX.get('filtre.immo.budget_max')).toMatchObject({ kind: 'text', default: 'Budget max' });
    expect(CONTENT_INDEX.get('form.compte.creer_mon_compte')).toMatchObject({ default: 'Créer mon compte', path: '/inscription' });
    expect(CONTENT_INDEX.get('option.transaction_courte')).toMatchObject({ kind: 'list', mode: 'labels' });
    const { a } = await agent();
    expect((await a.get('/api/content/dictionary')).body.texts['filtre.immo.budget_max']).toBe('Budget max');
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    await put(ed, '/api/admin/dictionary/entries/filtre.immo.budget_max', { value: { fr: 'Budget maximum', ar: 'الميزانية القصوى' } }).expect(200);
    await refreshContentCache(db, true);
    expect((await a.get('/api/content/dictionary')).body.texts['filtre.immo.budget_max']).toBe('Budget maximum');
    expect((await a.get('/api/content/dictionary?locale=ar')).body.texts['filtre.immo.budget_max']).toBe('الميزانية القصوى');
    await del(ed, '/api/admin/dictionary/entries/filtre.immo.budget_max').expect(200);
    await refreshContentCache(db, true);
    expect((await a.get('/api/content/dictionary')).body.texts['filtre.immo.budget_max']).toBe('Budget max');
  });

  it('phrases générées des pages ville : modèles à variables, variable obligatoire', async () => {
    const intro = CONTENT_INDEX.get('ville.immo.phrase_plusieurs');
    expect(intro).toMatchObject({ group: 'cities', vars: ['nombre', 'ville'] });
    for (const r of ['immo', 'transfer', 'career']) for (const k of ['titre', 'phrase_aucune', 'phrase_une', 'phrase_plusieurs', 'seo_titre', 'seo_description_aucune', 'seo_description_une', 'seo_description_plusieurs']) expect(CONTENT_INDEX.has(`ville.${r}.${k}`), `${r}.${k}`).toBe(true);
    const ed = await staffAgent('redaction@wisal.ma', 'editor');
    expect((await put(ed, '/api/admin/dictionary/entries/ville.immo.titre', { value: { fr: 'Locaux dentaires' } })).status).toBe(400);
    await put(ed, '/api/admin/dictionary/entries/ville.immo.titre', { value: { fr: 'Locaux dentaires à {ville}' } }).expect(200);
    const sales = await staffAgent('vente@wisal.ma', 'sales');
    expect((await put(sales, '/api/admin/dictionary/entries/ville.immo.titre', { value: { fr: 'X {ville}' } })).status).toBe(403);
  });
});
