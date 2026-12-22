# Textes légaux — état au 21/12/2026

> Les cinq textes (mentions légales, confidentialité, CGU, cookies, CGV), en français et en arabe, sont **définitifs
> (v1)** et **validés par le client** le 21/12/2026. Publiés par `npm run seed:legal` (sans bandeau) ; une page encore
> marquée « version provisoire » est mise à niveau automatiquement, une page déjà corrigée dans l'admin n'est jamais
> écrasée. Statut, lois, choix et déclarations CNDP : **[NOTE-VALIDATION.md](NOTE-VALIDATION.md)**.
> Ancienne liste de questions (17-19/12) : voir l'historique Git de ce fichier.

## A. Informations de la société (Paramètres › Société et contact, modifiables dans l'admin)

- [x] ALL MEDICAL — société à responsabilité limitée à associé unique (SARL AU), capital 100 000 MAD
- [x] RC Meknès n° 39985 (Tribunal de première instance de Meknès) ; siège Rue 13 n° C4, Hay Moulay Ismail RCD, Meknès
- [x] Directeur de la publication : M. Mouhsine Chbiki, gérant (orthographe arabe proposée : السيد محسن شبيكي, modifiable)
- [x] Téléphone et WhatsApp : +212 6 61 94 31 27 ; équipe 7 j/7, 9 h – 19 h ; rappel sous 2 heures
- [x] E-mails : contact@wisal.ma (contact, réclamations, coordonnées bancaires sur demande) et donnees@wisal.ma
      (données personnelles) — **boîtes à créer chez Capconnect** et à relier au domaine (MX/SPF dans Cloudflare)
- [ ] ICE et IF : champs vides dans l'admin ; la ligne n'apparaît nulle part tant qu'ils ne sont pas renseignés
- [x] Hébergeur : netcup GmbH, Karlsruhe, HRB 705547 Mannheim ; serveurs en Allemagne (UE)
- [x] Jamais de CIN ni de date de naissance du gérant (extrait du RC) : aucun champ prévu

## B. Avant la mise en ligne

- [ ] Déclarations CNDP F-214, F-211, F-113 et F-118 (transfert à l'étranger) déposées par ALL MEDICAL ; numéros des
      récépissés ajoutés dans la politique de confidentialité (voir NOTE-VALIDATION.md)
- [ ] Relecture par un avocat recommandée (points prioritaires dans NOTE-VALIDATION.md)
- [ ] `npm run seed:legal` (ou `node dist/scripts/seed-legal.js` dans le conteneur api) lancé sur chaque environnement
- [ ] Vérifier sur le site : /mentions-legales, /confidentialite, /conditions, /cookies, /cgv et /ar/…
- [ ] Mesure d'audience : si l'outil dépose un cookie ou un identifiant persistant, bandeau de consentement à ajouter
