import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Audit « rien en dur » de l'API (lot 4, 19/12/2026) : aucun texte destiné aux utilisateurs écrit en dur dans les
 * modules. Un texte visible passe par le dictionnaire (textOf, listLabels, listItems, notifText, renderMail, AppError →
 * messages d'erreur extraits) ou appartient à une exception justifiée :
 *  - fichier source d'un catalogue éditable dans l'admin, ou module réservé à l'équipe (EXCEPTIONS_FICHIERS) ;
 *  - constante de valeurs par défaut d'une liste du dictionnaire ou d'une taxonomie : « // @dictionnaire <clé> » ;
 *  - exception de code : « // rien-en-dur: <raison> ».
 * Ne sont pas des textes visibles : messages AppError (extraits), journaux, validations Zod techniques, SQL.
 */
const SRC = path.resolve(__dirname, '../src/modules');

export const EXCEPTIONS_FICHIERS: Record<string, string> = {
  'content/content.registry.ts': 'Déclarations du dictionnaire (valeurs par défaut éditables).',
  'stats/stats.catalog.ts': 'Plan de marquage : libellés et descriptions de l’écran Statistiques (équipe) ; « [masqué] » = valeur stockée dans l’outil de mesure, jamais affichée sur le site.',
  'stats/stats.service.ts': 'En-têtes des exports CSV de l’écran Statistiques (équipe).',
  'stats/stats.routes.ts': 'Export CSV de l’écran Statistiques (équipe).',
  'stats/stats.searchconsole.ts': 'Messages techniques internes (journal, état « non connecté » de l’écran Statistiques).',
  'stats/stats.umami.ts': 'Messages techniques internes (journal).',
  'stats/stats.jobs.ts': 'Requête SQL de purge (technique).',
  'health/worker.temoin.ts': 'Messages techniques internes (journal du worker), jamais renvoyés par l’API.',
  'emails/emails.reprise.ts': 'Motif d’échec du journal des envois (équipe), comme les erreurs du fournisseur.',
  'content/content.registry.more.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.espace.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.forms.ts': 'Déclarations du dictionnaire (généré depuis le site).',
  'content/content.registry.site.ts': 'Déclarations du dictionnaire (généré depuis le site).',
  'content/content.registry.notifications.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.listes.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.historiques.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.crm-suivi.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.ux-demandes.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.api.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.categories.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.matching.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.juridique.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.projets.ts': 'Déclarations du dictionnaire.',
  'content/content.registry.ux-navigation.ts': 'Déclarations du dictionnaire.',
  'content/content.defs.ts': 'Noms des groupes de l’écran « Libellés et listes » (admin).',
  'content/content.service.ts': 'Messages de validation de l’écran « Libellés et listes » (admin).',
  'content/errors.generated.ts': 'Catalogue des messages d’erreur (généré, éditable).',
  'emails/emails.catalog.ts': 'Catalogue des e-mails (éditable dans l’admin, écran E-mails).',
  'emails/emails.templates.ts': 'Messages de validation de l’éditeur d’e-mails (admin).',
  'emails/emails.service.ts': 'Budget d’envoi et liste d’exclusion (écran E-mails de l’équipe).',
  'automations/automations.catalog.ts': 'Catalogue des automatisations (textes éditables dans l’admin, écran Automatisations).',
  'automations/automations.ops.ts': 'Écran Automatisations (équipe).',
  'automations/automations.rules.ts': 'Règles et libellés de l’écran Automatisations (équipe).',
  'automations/automations.reactivation.ts': 'Libellés de l’écran Automatisations (équipe) ; textes envoyés : catalogue éditable.',
  'automations/automations.service.ts': 'Écran Automatisations (équipe).',
  'cms/legal/fr.ts': 'Textes légaux définitifs (v1, validés par le client le 21/12/2026), chargés dans le CMS où ils sont éditables.',
  'cms/legal/ar.ts': 'Textes légaux définitifs en arabe (v1), chargés dans le CMS où ils sont éditables.',
  'media/redaction/articles.ts': 'Articles rédigés (29/12/2026), chargés dans le CMS où ils sont éditables.',
  'media/redaction/seed.ts': 'Note et crédit photo des articles rédigés, chargés dans le CMS avec eux.',
  'cms/cms.schema.ts': 'Attribut technique des liens (rel).',
  'taxonomy/taxonomy.registry.ts': 'Écran « Catégories » de l’admin (noms des listes, aides).',
  'taxonomy/taxonomy.cache.ts': 'Message de validation technique (Zod) d’une valeur hors taxonomie.',
  'admin-content/admin-ops.service.ts': 'Outils de l’équipe (admin).',
  'admin-content/admin-ops.routes.ts': 'Outils de l’équipe (admin).',
  'admin-content/admin-content.service.ts': 'Outils de l’équipe (admin).',
  'admin-content/admin-content.routes.ts': 'Outils de l’équipe (admin).',
  'admin-content/admin-content.schema.ts': 'Outils de l’équipe (admin).',
  'admin-content/admin-accounts.service.ts': 'Outils de l’équipe (admin).',
  'team-notifications/team-notifications.service.ts': 'Notifications de l’équipe (centre de l’admin ; textes : dictionnaire « Notifications »).',
  'settings/settings.service.ts': 'Descriptions des réglages (écran Réglages de l’admin) ; valeurs par défaut des réglages.',
  'seo/seo.service.ts': 'Diagnostics SEO de l’écran Référencement (équipe).',
  'ads/ads.routes.ts': 'Emplacements publicitaires (écran de l’équipe).',
  'geo/geo.usage.ts': 'Compteurs et bascule des services de cartes (écran de l’équipe).',
  'documents/optimize.ts': 'Notes techniques de l’optimisation (journaux, rapport de reprise) et noms d’objets PDF.',
  'documents/pdf.enfant.ts': 'Processus séparé de lecture des PDF (code sorti de documents/optimize.ts) : noms d’objets PDF et surveillance de la mémoire.',
  'stockage/stockage.lifecycle.ts': 'Ménage du stockage : journaux et audit (équipe).',
  'stockage/stockage.reprise.ts': 'Script de reprise (terminal de l’équipe technique).',
  'stockage/stockage.routes.ts': 'Mesure de l’espace (écran Paramètres de l’équipe).',
  'geo/google.provider.ts': 'Messages techniques du fournisseur (journaux, écran de l’équipe).',
  'geo/photon.provider.ts': 'Messages techniques du fournisseur (journaux, écran de l’équipe).',
  'geo/maptiler.provider.ts': 'Messages techniques du fournisseur.',
  'geo/geocoding.service.ts': 'États techniques des fournisseurs ; attribution OSM imposée par la licence.',
  'geo/geocoding.routes.ts': 'Attributions imposées par les fournisseurs (Google, OpenStreetMap).',
  'geo/geo.types.ts': 'Message technique du fournisseur de géocodage.',
  'tags/tags.normalize.ts': 'Table de normalisation des accents (technique).',
  'tags/tags.service.ts': 'Requêtes SQL.',
  'outbox/outbox.processor.ts': 'Journal technique.',
  'documents/files.routes.ts': 'En-tête de sécurité HTTP.',
  'transfer/transfer.nda.ts': 'Texte juridique versionné de l’engagement de confidentialité (empreinte enregistrée à chaque acceptation : toute modification = nouvelle version validée par le conseil).',
  'equip/equip.import.ts': 'Modèle d’import CSV (outil de l’équipe).',
  'visuels/modeles.ts': 'Modèles de prompt versionnés (texte technique envoyé au fournisseur d’images, version consignée) et libellés de l’écran Studio visuel (équipe).',
  'visuels/provider.ts': 'Messages techniques des fournisseurs d’images (motif d’échec affiché à l’équipe dans le Studio visuel).',
  'visuels/fournisseurs.ts': 'Messages techniques des fournisseurs d’images (motif d’échec affiché à l’équipe) ; texte de l’image factice.',
  'visuels/visuels.service.ts': 'Studio visuel (équipe) : motifs d’échec techniques et mention des droits enregistrée avec le média généré.',
  'visuels/visuels.reprise.ts': 'Studio visuel (équipe) : motif d’échec d’une génération interrompue.',
};

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.ts') ? [path.join(dir, e.name)] : []));
const FRENCH = (s: string) => /[A-Za-zÀ-ÿ]{2,}/.test(s) && (/[a-zà-ÿ’']{2,}\s+[a-zà-ÿ’']{2,}/i.test(s) || /[À-ÿœ’]/.test(s) || /^[A-ZÉ][a-zà-ÿ]{3,}$/.test(s));
const TECHNIQUE = /^(Helvetica(-Bold)?|Africa\/Casablanca|Wisal)$/;
const CALLS = /AppError|^Error$|logger\.|console\.|^audit$|^fmt$|^z\.|\.(describe|refine|superRefine|min|max|regex|email|url|length|startsWith|includes|endsWith|nonempty|int|positive|nonnegative|gte|lte|gt|lt|check|addIssue|transform|enum|literal|string|number|array|object|strictObject|font|set)$|^(sql|textOf|notifText|teamText|listLabels|listItems|renderMail|text|list|t|withHints|fromRecord|errorMessage|termLabels)$/;

function audit(root = SRC) {
  const findings: string[] = [];
  const markers: string[] = [];
  for (const f of files(root)) {
    const rel = path.relative(root, f).split(path.sep).join('/');
    if (EXCEPTIONS_FICHIERS[rel]) continue;
    const src = readFileSync(f, 'utf8');
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const skip = (n: ts.Node): boolean => {
      for (let p: ts.Node | undefined = n.parent, c: ts.Node = n; p; c = p, p = p.parent) {
        if (ts.isImportDeclaration(p) || ts.isExportDeclaration(p) || ts.isLiteralTypeNode(p)) return true;
        if ((ts.isCallExpression(p) || ts.isNewExpression(p)) && CALLS.test(p.expression.getText())) return true;
        if (ts.isPropertyAssignment(p) && p.name === c) return true;
        if (ts.isTaggedTemplateExpression(p)) return true;
        if (ts.isStatement(p) || ts.isPropertyAssignment(p) || ts.isVariableDeclaration(p)) {
          const cm = src.slice(p.getFullStart(), p.getStart());
          if (/@dictionnaire [a-z0-9_.-]+|@taxonomie [a-z0-9_.-]+/.test(cm)) return true;
          const r = /rien-en-dur: (.+)/.exec(cm);
          if (r) {
            markers.push(`${rel} : ${r[1]!.trim()}`);
            return true;
          }
        }
      }
      return false;
    };
    const visit = (n: ts.Node) => {
      if ((ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) && FRENCH(n.text) && !TECHNIQUE.test(n.text) && !skip(n)) findings.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.text.slice(0, 100)}`);
      else if (ts.isTemplateExpression(n) && FRENCH(n.head.text + n.templateSpans.map((s) => s.literal.text).join(' ')) && !skip(n)) findings.push(`${rel}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.getText().slice(0, 100)}`);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return { findings, markers: [...new Set(markers)] };
}

describe('rien en dur : textes de l’API', () => {
  it('aucun texte destiné aux utilisateurs écrit en dur hors dictionnaire et exceptions justifiées', () => {
    const { findings, markers } = audit();
    // Exceptions justifiées : fichiers listés ci-dessus et repères « rien-en-dur: » (raison obligatoire)
    expect(markers.every((m) => m.split(' : ')[1]!.length > 10)).toBe(true);
    expect(findings).toEqual([]);
  });

  it('contrôle négatif : un texte en dur est détecté, un texte du dictionnaire ou justifié ne l’est pas', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rien-en-dur-api-'));
    writeFileSync(
      path.join(dir, 'x.ts'),
      [
        "export const a = { message: 'Merci pour votre demande.' };",
        "export const b = textOf('api.x');",
        '// rien-en-dur: exemple justifié',
        "export const c = 'Phrase justifiée';",
        '// @dictionnaire option.exemple',
        "export const D = { x: 'Valeur par défaut' };",
        "export const e = () => { throw AppError.badRequest('X', 'Message extrait.'); };",
      ].join('\n'),
    );
    const { findings, markers } = audit(dir);
    expect(findings).toEqual(['x.ts:1 Merci pour votre demande.']);
    expect(markers).toEqual(['x.ts : exemple justifié']);
  });
});
