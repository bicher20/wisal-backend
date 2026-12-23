# Stockage léger (vague « storage-light », BACKLOG #35 à #39)

Demande de Marouane (20/12/2026) : occuper moins de disque — photos, CV, documents — sans perte de qualité visible ni de
fonctionnalité. Branche `feat/stockage-leger` (API, admin, site).

## 1. Inventaire des envois (avant le chantier)

| Envoi | Où (API) | Formats | Taille max (avant → après) | Traitement avant | Traitement après | Stockage | Durée de vie |
|---|---|---|---|---|---|---|---|
| Photos d'annonces (Immobilier, Cession, Emploi) | `listings.service` | JPEG, PNG, WebP, AVIF | 10 Mo → réglable (≤ 10) | WebP q80 1600 px + vignette 480×360, EXIF retiré | idem, qualité/taille réglables ; reprise des anciennes | public `listings/<annonce>/<uuid>-lg|sm.webp` | suppression de l'annonce ; corbeille 30 j |
| Photos Équipement, Fournitures, prestataires, laboratoires, inspirations | `equip`, `supply.admin`, `admin-content.pros`, `lab`, `designbuild` | idem | idem | idem | idem | public `products/`, `supply/`, `pros/`, `labs/`, `inspirations/` | suppression ; corbeille 30 j |
| Médiathèque : images | `mediatheque` | idem | 10 Mo → réglable | idem (lg + sm) | idem | public `cms/<uuid>` | bouton « Ménage » (inutilisés > 24 h) ; **nouveau** : automatique après N jours (réglage, 0 = jamais) |
| Médiathèque : vidéos | `mediatheque/video.ts` | MP4, MOV, WebM | 80 Mo → réglable (≤ 80), 30 s, 20 Mo après compression | ffmpeg H.264 CRF 28, 1280 px sur le grand côté, son AAC 96 kb/s (première piste), sans métadonnées + affiche WebP ; sous-titres `.vtt` facultatifs | idem | public `cms/<uuid>.mp4` | idem |
| CV du profil candidat | `career.service` | PDF, JPEG, PNG, WebP, Word, Excel | 25 Mo → **5 Mo** (réglable) | aucun (fichier tel quel) | PDF optimisé, scans sans GPS, dédoublonnage | privé `career_cv/<user>/<uuid>.pdf` | remplacé → effacé ; **nouveau** : ménage des CV plus cités |
| CV joint à une candidature | `career.service` | idem | 25 → **5 Mo** | aucun | idem | privé `career_application/<offre>/…` | **24 mois** (réglable, loi 09-08, 0 = désactivé) ; purge de l'offre en corbeille |
| Data room de cession | `transfer.routes` | PDF, images, Word, Excel | 25 Mo (réglable) | aucun | optimisé + dédoublonnage | privé `data_room/<annonce>/…` | suppression de l'annonce ; **nouveau** : purge en corbeille efface aussi les documents |
| Pièces de financement | `finance.routes` | idem | 25 Mo | aucun | idem | privé `lead/<lead>/…` | lead |
| Demandes et devis Design + Build | `designbuild.routes` | PDF (devis), idem (demande) | 25 Mo | aucun | idem | privé `project_request/`, `project_quote/` | demande |
| Fichiers des bons Lab | `lab.routes` | STL, PLY, PDF, JPEG, PNG, WebP | 50 Mo (réglable) | aucun | **STL/PLY compressés sans perte (Brotli)**, PDF/scans optimisés | privé `lab_order/<bon>/<uuid>.stl.br` | bon |
| Avatars, logos d'organisation, pièces jointes de messagerie, justificatifs de vérification | — | — | — | **n'existent pas** dans l'API (pas d'envoi de fichier) | — | — | — |

Volumes mesurés sur la copie de `wisal_dev` (`wisal_storage`, 20/12) : public 1,6 Mo (522 photos WebP d'exemple, 5 Ko en
moyenne : images synthétiques), privé 130 Ko (24 documents). Reprise appliquée : privé **130 → 54 Ko (−59 %)**, surtout par
dédoublonnage (12 copies d'un même fichier de démonstration) ; photos inchangées (déjà conformes). Les données de dev sont
trop petites pour être représentatives : les gains réels sont mesurés sur un corpus de vraies photos et de documents types (§ 3).

## 2. Décisions (benchmark, à valider par Marouane)

1. **Photos : WebP conservé, AVIF écarté** (banc d’essai de l’agent STORAGE, hors dépôt : 13 vraies photos de scikit-image, scikit-learn, matplotlib et deux photos d’appareil, SSIM sur la luminance) :

   | Réglage | Poids total | Gain | SSIM moyen | SSIM min | Temps d'encodage |
   |---|---:|---:|---:|---:|---:|
   | WebP q80 (actuel) | 531 Ko | — | 0,9759 | 0,9472 | 0,8 s |
   | WebP q80 effort 6 + smartSubsample | 529 Ko | 0,4 % | 0,9746 | 0,9457 | 2,6 s |
   | WebP q76 | 450 Ko | 15,3 % | 0,9685 | 0,9275 | 2,5 s |
   | AVIF q60 | 396 Ko | 25,5 % | 0,9736 | 0,9602 | **18,6 s** |
   | AVIF q55 | 324 Ko | 39,1 % | 0,9649 | 0,9454 | 16,5 s |

   AVIF gagnerait ~25 % à qualité égale, mais : encodage ~20 × plus lent (10 photos d'annonce = dizaines de secondes sur
   2 cœurs), et **non lu par les aperçus de liens WhatsApp / Facebook / LinkedIn** (image de partage des annonces) ni par
   certains clients e-mail — une perte de fonctionnalité. WebP q80 est déjà le bon compromis ; les vignettes et les tailles
   d'écran sont servies par `next/image` (site) à partir de la grande taille. Qualité et taille restent réglables dans l'admin.
2. **Originaux jamais conservés** (déjà le cas) ; métadonnées EXIF/XMP/ICC et **position GPS toujours retirées**, y compris
   sur les scans et photos envoyés comme documents (nouveau).
3. **PDF : qpdf (Apache 2.0, paquet Debian) + pdf-lib (MIT) ; Ghostscript écarté** : Ghostscript a un historique de failles
   d'exécution de code sur des PDF piégés et une licence AGPL ; qpdf ne réinterprète pas le contenu. Photos JPEG internes
   au-delà de 2 500 px réduites (≈ 210 ppp sur A4 : texte net), flux recompressés, objets inutilisés retirés, linéarisation.
   **PDF signé ou chiffré jamais modifié** (une signature électronique serait invalidée). Contrôles : `qpdf --check`, même
   nombre de pages ; échec ou gain < 2 % → original gardé tel quel. Depuis le 23/12/2026 : processus séparés de l'API, un
   PDF à la fois, coupés au-delà de 300 Mo de mémoire réelle ou de 60 s (original gardé).
4. **CV : 5 Mo** (au lieu de 25) avec un message qui donne la solution (« Exportez-le en PDF… réduisez la photo »). Le site
   affiche et vérifie la même limite que l'API (`GET /api/uploads/limits`, réglable dans l'admin).
5. **Dédoublonnage SHA-256** du fichier envoyé (même CV renvoyé pour plusieurs candidatures, même pièce déposée deux
   fois) : une ligne par envoi (droits et contexte propres), un seul fichier sur le disque, effacé avec sa dernière ligne.
   Les doublons existants sont regroupés par la reprise. Désactivable.
6. **Empreintes 3D STL/PLY : Brotli qualité 5** au stockage (qualité 5 ≈ 9 : même taux, 10 × plus rapide ; STL de 49 Mo
   en 1,4 s), décompression à la volée au téléchargement (#37).
7. **Un seul mécanisme de ménage** : l'automatisation hebdomadaire « Ménage du stockage » (ex-« fichiers orphelins »)
   fait, dans l'ordre : durée des candidatures (si réglée), documents orphelins (contexte disparu, CV plus cité), médias
   inutilisés (si réglé, même fonction que le bouton de la médiathèque), fichiers temporaires, fichiers orphelins sur le
   disque. **Mode par défaut passé de « rapport » à « quarantaine »** (fichiers déplacés dans `storage/quarantaine/<date>`,
   documents avec leur ligne en JSON pour restauration, effacés après 30 jours) : sans cela le ménage ne libère rien.
8. **Corbeille** : durée fixe de 30 jours (affichée partout dans l'admin) ; la purge définitive d'une annonce efface
   désormais aussi ses documents (data room, CV des candidatures), lignes et fichiers.
9. **Candidatures (loi 09-08)** : effacement (lettre, historique, CV non réutilisé) après N mois sans changement de statut ;
   **24 mois par défaut depuis le 21/12/2026** (durée validée par le client ; 0 = désactivé), comme l'anonymisation des
   comptes inactifs, activée le même jour.
10. **Sauvegardes** : vignettes `*-sm.webp`, `*.tmp-*` et quarantaine exclues (≈ 10–30 % des photos selon leur taille) ;
    vignettes recréées après restauration par le script de reprise. Depuis le 20/12 (#65) : sauvegardes incrémentales
    dédupliquées restic (une photo n'est stockée qu'une fois), voir `docs/sauvegardes.md` du dépôt wisal-deploy.
11. **Serveur statique (Caddy)** : pas de compression des photos/vidéos (déjà compressées) ; compression zstd/gzip des
    seuls JSON de la carte (`style-*.json`, `provenance.json`) — brotli n'existe pas dans le Caddy standard, zstd est
    équivalent ; cache `immutable` conservé (chaque fichier a une adresse unique ; un média remplacé change d'adresse
    `?v=`) ; écritures interrompues `*.tmp-*` jamais servies.
12. **Cache d'images du site** plafonné à 2 Go (Next.js prend sinon jusqu'à 50 % du disque libre).

## 3. Avant / après (mesuré par le script de l’agent STORAGE sur un corpus réel, hors dépôt)

| Type | Fichiers | Avant (total) | Après (total) | Moyenne avant → après | Gain | Note |
|---|---:|---:|---:|---:|---:|---|
| Photos : fichier envoyé → stocké (grande + vignette) | 13 | 1665 Ko | 784 Ko | 128 → 60 Ko | 52,9 % | original jamais conservé |
| Photos : ancienne chaîne → nouvelle (mêmes réglages) | 13 | 784 Ko | 784 Ko | 60 → 60 Ko | 0,0 % | déjà WebP optimisé |
| Sauvegarde des photos (vignettes exclues) | 13 | 784 Ko | 531 Ko | 60 → 41 Ko | 32,3 % | petites photos : part des vignettes élevée |
| PDF : CV avec photo | 2 | 1761 Ko | 425 Ko | 880 → 213 Ko | 75,8 % | photo réduite, texte intact |
| PDF : scan 300 ppp | 1 | 1472 Ko | 439 Ko | 1472 → 439 Ko | 70,1 % | scan réduit à 2 500 px |
| PDF : texte seul | 1 | 2 Ko | 2 Ko | — | 0,0 % | déjà compact : gardé tel quel |
| Photo de document (JPEG + GPS) | 1 | 1474 Ko | 494 Ko | — | 66,5 % | GPS retiré |
| Empreinte 3D STL (synthétique) | 1 | 15625 Ko | 2519 Ko | — | 83,9 % | sans perte ; un vrai scan compresse moins (≈ 40–60 % attendus) |
| Même CV envoyé 3 fois | 3 | 2016 Ko | 78 Ko | — | 96,1 % | dédoublonnage |
| **Documents (total)** | | **22349 Ko** | **3957 Ko** | | **82,3 %** | |

Qualité : SSIM des photos stockées contre l'envoi redimensionné **0,9755 en moyenne** (minimum 0,9479 sur une texture
d'herbe). PDF : texte toujours extractible (`pdftotext`), nombre de pages identique, linéarisation vérifiée ; scan relu
visuellement à 200 ppp (net). butteraugli non disponible sur la machine.

## 4. Outils

- `scripts/stockage-reprise.ts` : reprise idempotente (simulation par défaut, `--appliquer`) ; 2e passage = 0 changement
  (testé sur la copie de dev et en test automatique).
- `GET /api/admin/stockage/usage` (super admin) : espace par dossier et zone, gain des documents, quarantaine.
- `GET /api/uploads/limits` (public) : limites d'envoi pour le site.
- Réglages `storage.images`, `storage.limits`, `storage.documents`, `storage.retention` (admin → Paramètres → Stockage).
- Tests : `tests/stockage/stockage.test.ts` ; e2e : `e2e/e2e-stockage.mjs` (photo, CV, data room, admin).

## 5. Questions ouvertes

- Durée de conservation des candidatures : 24 mois, activée le 21/12/2026.
- Mode « quarantaine » par défaut du ménage (au lieu de « rapport ») : à confirmer.
- #39 restant hors de ce lot (VACUUM planifié, rétention des journaux d'audit, sauvegardes incrémentales) : traité le 20/12
  par #65, voir `docs/sauvegardes.md` du dépôt wisal-deploy. La durée de la corbeille est réglable (#66, `trash.retentionDays`).
