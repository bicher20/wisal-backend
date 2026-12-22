# Juridique et contact (21/12/2026, agent JURIDIQUE-CONTACT)

Décisions de Marouane du 21/12/2026 : identité légale et contact partout, bouton WhatsApp, coordonnées bancaires sur
demande, textes juridiques définitifs, durées de conservation actives, sujet « encaissement pour tiers » retiré.
Statut juridique et CNDP : `docs/legal/NOTE-VALIDATION.md`.

## Réglages (Paramètres › Société et contact)

| Clé | Contenu | Utilisé par |
|---|---|---|
| `company.identity` | raison sociale, forme (fr/ar), capital, n° RC, ville et tribunal du RC (fr/ar), siège (fr/ar), directeur de la publication (fr/ar), ICE (15 chiffres ou vide), IF (chiffres ou vide) | pages légales (jetons), pied des e-mails, reçus et devis PDF, `GET /api/site/info` |
| `contact.public` | téléphone, e-mail de contact, e-mail « données », horaires affichés (fr/ar) | pied de page du site, pages légales, mentions de paiement, vendeur Fournitures par défaut |
| `whatsapp.widget` | bouton flottant actif, bouton de paiement actif, numéro, messages `page` / `listing` / `order` / `payment`, pages incluses / exclues (préfixes) | bouton flottant, bouton « Payer via WhatsApp », pied de page |
| `legal.termsVersion` | « v1 » (défaut) | acceptation des CGU (#59) |
| `supply.seller` | champs vides = repris de l'identité et du contact | boutique, reçus, devis |

Un enregistrement de `company.identity`, `contact.public`, `whatsapp.widget` ou `legal.termsVersion` revalide aussitôt le
site (étiquettes `site-info` et `cms-legal`).

## Jetons des pages légales

Remplacés par `GET /api/cms/pages/legal/:slug` (langue de la page) : `{{societe.nom}}`, `{{societe.forme}}`,
`{{societe.capital}}`, `{{societe.rc}}`, `{{societe.rc_ville}}`, `{{societe.tribunal}}`, `{{societe.siege}}`,
`{{societe.ice}}`, `{{societe.if}}`, `{{societe.directeur}}`, `{{contact.telephone}}`, `{{contact.telephone_lien}}`
(tel:+212…), `{{contact.email}}`, `{{contact.email_donnees}}`, `{{contact.horaires}}`, `{{cgu.version}}`.
Un élément de liste, un paragraphe ou une ligne de tableau qui contient un jeton **vide** est retiré (ICE, IF). Valeurs
échappées ; jeton inconnu laissé visible (faute de frappe repérable dans l'aperçu). L'équipe peut utiliser ces jetons
dans ses propres modifications des textes (Contenus › Pages).

## API

- `GET /api/site/info` (public, cache 60 s) : `company` (ICE/IF absents s'ils sont vides, `legalLine`), `contact`
  (`phone`, `phoneHref`, `email`, `privacyEmail`, `hours`), `whatsapp` (`number` en chiffres, `floating`, `messages`,
  `include`, `exclude`, `paymentButton`, ou `null` si les deux boutons sont coupés), `termsVersion`.
- `npm run seed:legal` : textes v1 publiés ; met à niveau une page encore marquée « provisoire »/« projet préliminaire »
  (nouvelle version, l'ancienne reste dans l'historique) ; ne touche jamais une page validée ou corrigée par l'équipe.
- Migration `0055_juridique_contact.sql` (données ; numérotée 0053 sur la branche d'intégration, renumérotée 0055 à
  la fusion dans main, après `0053_crm_relances` et `0054_recherche_postgres`, contenu identique) : réglages enregistrés avec les anciens défauts alignés (CGU « 1 » →
  « v1 », candidatures 0 → 24 mois, mention « ICE : [à compléter] » vidée, comptes inactifs désactivés avec les délais
  d'origine → actifs, 24 mois). Une valeur choisie par l'équipe n'est jamais modifiée. Pas de retour arrière (données).
- Pied des e-mails : texte `email.pied.editeur` = « Édité par {societe} » (variable obligatoire) ; ligne légale
  `societe.ligne_legale` + `societe.ice` / `societe.if` (si renseignés) + `societe.siege` (dictionnaire, groupe PDF).

## Site

- `SiteInfoProvider` (mise en page racine) ; `getSiteInfo()` mis en cache (étiquette `site-info`).
- **Bouton WhatsApp flottant** (`components/whatsapp/whatsapp-button.tsx`) — benchmark Avito, Jumia, Doctolib Maroc :
  rond 56 px vert WhatsApp, en bas à droite, remonté au-dessus des barres d'action fixes (attribut `data-bottom-bar` :
  contact d'une annonce, candidature, cession, formation, comparateur, assistant de publication), masqué à l'impression,
  absent des pages exclues (connexion, inscription, mot de passe, acceptation des CGU, aperçu). Nom accessible
  « Écrire à l'équipe Wisal sur WhatsApp ». Message calculé au clic : fiche → titre et lien ; commande → référence ;
  sinon page. Aucun script tiers, aucun cookie.
- **`PaymentHelp`** : « Paiement par virement : coordonnées bancaires uniquement sur demande… » + boutons WhatsApp
  (message citant ce qui est réglé), téléphone, e-mail, horaires. Sur : crédits, panier, formation payante, commande
  (sans la mention virement), échec de paiement.
- Pied de page : bloc « Nous contacter » (téléphone, WhatsApp, e-mail, horaires).
- Pages légales : liens `tel:` lisibles de gauche à droite en arabe.
- Accessibilité : bouton Panier, nom accessible = texte visible + nombre d'articles (axe `label-content-name-mismatch`).

## Admin

Onglet **Paramètres › Société et contact** (identité, contact, boutons WhatsApp) ; aides mises à jour (CGU v1, heures
ouvrées 7 j/7, vendeur Fournitures « vide = identité de la société »).

## Durées de conservation (activées)

Comptes inactifs : automatisation `inactive_accounts` active par défaut, avertissement à 24 mois, anonymisation 30 jours
après ; candidatures et CV : `storage.retention.cvApplicationMonths` = 24 ; journal des e-mails 12 mois ; audit 60 mois.

## Choix visibles à valider par Marouane

1. Bouton WhatsApp : vert WhatsApp, icône seule, en bas à droite ; aussi sur les pages légales et l'espace personnel.
2. Adresses e-mail : contact@wisal.ma et donnees@wisal.ma (à créer chez Capconnect).
3. Politique de remboursement : crédits non utilisés 14 jours, formations jusqu'à J-7.
4. Arabe : orthographe « محسن شبيكي » du gérant (modifiable).

## Benchmark (sources consultées pour la structure des textes)

Conditions et politiques publiques d'Avito.ma, Jumia.ma, Doctolib, Leboncoin et Indeed (statut d'hébergeur,
licence sur les contenus, modération, limitation de responsabilité, médiation, droit de rétractation) ; procédure de
notification des traitements de la CNDP (24/07/2025, formulaires F-112, F-113, F-211, F-214, F-118). Aucun texte
n'a été copié : rédaction propre adaptée au fonctionnement de Wisal.
