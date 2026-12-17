# Textes légaux et CMS multilingue (décembre 2026)

- **CMS multilingue** : colonne `locale` (`fr` | `ar` | `en`, français par défaut) sur `cms_pages`. Une traduction = même type + même adresse, autre langue ; adresse unique par type et par langue. La langue est fixée à la création (non modifiable ensuite). Historique des versions inchangé (30 versions par page et par langue).
- **API publique** : `GET /api/cms/pages/:type/:slug?locale=ar` ; `fallback=1` renvoie le français si la langue demandée n'est pas publiée (avec `requestedLocale`) ; sans `fallback`, 404. Réponse : `locale`, `version`, `updatedAt`, `availableLocales` (pour le sélecteur de langue). Listes : `?locale=` (français par défaut).
- **Plan du site** : pages légales à la racine (`/confidentialite`), autres langues préfixées (`/ar/confidentialite`).
- **Textes légaux** : 5 projets préliminaires FR + AR, amorcés en **brouillon** par `npm run seed:legal`, jamais publiés automatiquement ; publication uniquement depuis l'admin après approbation du client. Questions et informations manquantes : `docs/legal/CHECKLIST.md`.
- Choix pris par défaut (à valider par Marouane) : pas de repli automatique pour les textes légaux (un texte juridique arabe ne doit pas être remplacé par le français sans le dire) ; adresses identiques en français et en arabe.
