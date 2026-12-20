# Inventaire des rubriques, catégories et profils (données d'exemple)

Source : schéma Drizzle (`wisal-backend/src/db/schema*.ts`) et schémas Zod des modules (`src/modules/*/*.schema.ts`, `lab.constants.ts`), état du dépôt `main` au 18/12/2026 (commit 07f7c83). Les libellés sont ceux affichés sur le site.
Colonne « Exemples prévus » : ce que charge `npm run seed:demo` (au moins 3 par catégorie).

## 1. Rubriques à annonces (table `listings`)

### Immo (`rubric = immo`)
| Axe | Valeurs (clé → libellé) | Exemples prévus |
|---|---|---|
| Transaction | rent → Location · sale → Vente · lease_transfer → Cession de droit au bail · part_time → Temps partiel / partage de cabinet | ≥ 3 par transaction |
| Type de bien | bare_premises → Local nu · medical_floor → Plateau médical · equipped_cabinet → Cabinet déjà équipé · medical_center_unit → Local dans un centre médical · professional_apartment → Appartement à usage professionnel · villa → Villa à usage professionnel | ≥ 3 par type (18 annonces) |
| Unité de prix | month, total, half_day | toutes utilisées |
| Statuts | draft, pending_review, published, rejected, expired, archived | publiées + 1 en attente de modération + 1 refusée (démo de la modération) |
| Détails | étage, ascenseur, salles possibles, eau/évacuations, kVA, parking, accessibilité, clim, vitrine, usage pro, disponibilité, charges, dépôt, équipements inclus, créneaux | renseignés selon le type |

### Cession / Transfer (`rubric = transfer`)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Transaction | full_sale → Cession totale · progressive_sale → Cession progressive · collaboration → Collaboration en vue de cession · association → Association · wanted → Recherche de cabinet (repreneur) | 3 par transaction (15) |
| Type de cabinet | general, orthodontics, implantology, pediatric, periodontics, multi | chaque type ≥ 2 |
| Chiffre d'affaires | lt_500k, 500k_1m, 1m_2m, 2m_4m, gt_4m | variés |
| Motif / délai | retirement, relocation, career_change, health, other / immediate, lt_6_months, 6_12_months, gt_12_months | variés |

### Emploi / Career (`rubric = career`)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Contrat | cdi, cdd, replacement → Remplacement, shift → Vacations / temps partiel, collaboration → Collaboration libérale, internship → Stage | 3 par contrat (18) |
| Métier | dentist, orthodontist, oral_surgeon, pediatric_dentist, dental_assistant, secretary, prosthetist, radiology_tech, sales, practice_manager, other | tous couverts au moins une fois ; assistant(e), praticien ≥ 3 |
| Niveau | student (stage), junior (premier emploi 0-2 ans), experienced, senior | stages = student ; premiers emplois = junior ≥ 3 |
| Rémunération | month, day, percent (rétrocession) | les trois |
| Autres | spécialités (9), langues, avantages | variés |
| Candidats | `candidate_profiles` (visibilité applications_only / searchable / hidden), candidatures `job_applications` (submitted → hired/rejected) | 4 profils candidats, 6 candidatures à statuts variés |

### Campus (`campus`)
| Contenu | Source | Exemples prévus |
|---|---|---|
| Stages | offres Career `transaction = internship` | 3 (comptés dans Career) + affichés dans Campus |
| Premiers emplois | offres Career `experienceLevel = junior` | ≥ 3 |
| Événements | `campus_events.kind` : fair → Salon / forum, open_day → Portes ouvertes, congress → Congrès / journée scientifique, workshop → Atelier, other → Autre | 3 par type (15) |
| Guides | `cms_pages` type `guide`, rubric `campus` | 3 |

## 2. Formation / Academy
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Format | in_person → Présentiel · live_online → En ligne (direct) · elearning → E-learning | 4 par format (12) |
| Thème | implantologie, parodontologie, endodontie, orthodontie, prothese, esthetique, pedodontie, chirurgie, radiologie, hygiene, urgences, gestion | les 12 couverts |
| Public | dentist, assistant, prosthetist, student | tous couverts |
| Niveau | all, beginner, intermediate, advanced | tous couverts |
| Sessions | `academy_sessions` (ville, lieu ou lien, places, prix MAD, date limite) | 1 à 2 par formation présentielle / en direct ; e-learning sans session datée |
| Statuts | draft, pending_review, published, rejected, archived | publiées + 1 en attente de validation |

## 3. Financement / Finance
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Objet de la demande | premises → Achat du local · transfer → Reprise de cabinet · equipment → Équipement · works → Travaux d'aménagement · cash → Trésorerie d'installation | 3 demandes par objet (15 leads CRM) |
| Type | credit, leasing, unknown | variés |
| Situation | installed, installing, student | variées |
| Taux indicatifs | réglage `finance.indicativeRates` | non modifié (réglage réel de l'équipe) |

## 4. Équipement / Equip (catalogue `products` + `equip_categories`)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Catégories (racines) | fauteuils, radiologie, sterilisation, instruments-rotatifs, numerique, aspiration-compresseurs, mobilier (+ sous-catégories : panoramiques, cone beam, capteurs, autoclaves, thermodésinfecteurs, turbines, contre-angles, micromoteurs, scanners, imprimantes 3D, usineuses) | 3 par catégorie racine (21) |
| État | new → Neuf · demo → Démonstration · refurbished → Reconditionné · used → Occasion | chaque état ≥ 3 |
| Vendeur | wisal (catalogue) · practitioner (revente entre praticiens, `pending_review` → modération) | 3 reventes de praticiens |
| Prix | shown, from, quote | les trois |

## 5. Fournitures / Supply (boutique)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Catégories | `supply_categories` (arborescence gérée par l'admin ; aucune catégorie réelle en base) | 4 catégories d'exemple, 3 à 4 produits chacune |
| Variantes | `supply_variants` (taille, teinte, conditionnement ; stock, prix TTC en centimes) | 1 à 3 par produit |
| Promotions | codes `supply_promo_codes` (percent / fixed), ventes flash `supply_flash_sales`, prix barré | 3 codes, 1 vente flash |
| Commandes | pending → confirmed → shipped → delivered / cancelled ; cod ou cmi | non créées (parcours e2e) |

## 6. Laboratoires / Lab
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Catégories de travaux | fixed → Prothèse fixe · removable → Prothèse amovible · ortho → Orthodontie et gouttières · digital → Numérique (CFAO) · appliances → Appareils et gouttières | chaque catégorie proposée par ≥ 3 laboratoires (5 laboratoires) |
| Types de travaux | 25 types (couronne, bridge, facette, complète, stellite, gouttières, guide chirurgical…) | répartis |
| Matériaux | 15 (zircone, e.max, cobalt-chrome, PMMA…) | répartis |
| Commandes | sent, received, in_production, try_in, shipped, delivered, cancelled | 4 commandes à statuts variés |

## 7. Aménagement : Design (conception) et Build (travaux)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Pros Design | services : space_planning, interior_design, sterilization_room, radiology_room, furniture, lighting, signage, permits, project_management, 3d_rendering | 4 profils publiés |
| Pros Build | métiers : dental_plumbing, electricity, radiation_protection, hvac, joinery, flooring, painting, partitions, compressed_air, turnkey | 4 profils publiés |
| Galerie d'inspiration | `inspirations` (design / build, tags texte libre) | 4 par rubrique |
| Demandes de projet | `project_requests` (délai, statut du local, budget) | 3 |

## 8. Actualités / Media
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Catégories éditoriales | actualites, installation, gestion-du-cabinet, equipement, formation, reglementation | 3 articles par catégorie (18) |
| Types | article, guide | 3 guides |
| Tags | `media_article_meta.tags` (texte libre) | 2 à 4 par article |

## 9. « À la une » (mises en avant)
| Axe | Valeurs | Exemples prévus |
|---|---|---|
| Nature | sponsored → Sponsorisée · editorial → Sélection Wisal | 3 de chaque |
| Formules (vente en ligne) | réglage `promotions.offers` (défaut : semaine 7 j, mois 30 j) | non modifié ; mises en avant d'exemple sur les annonces d'exemple |
| Statut | active, paused, ended | active + 1 en pause |

## 10. Comptes et profils
| Profil (`users.account_type`) | Organisation | Compte de démonstration (mot de passe aléatoire) | Comptes d'exemple sans mot de passe connu |
|---|---|---|---|
| practitioner (praticien / cabinet) | cabinet | 1 | 4 cabinets |
| student (étudiant) | — | 1 | 2 |
| candidate (candidat) | — | 1 | 3 |
| agency (agence immobilière) | agency | 1 | 1 |
| owner (propriétaire) | — | 1 | 1 |
| buyer (repreneur) | — | 1 | — |
| supplier (vendeur / fournisseur) | supplier | 1 | — |
| lab (laboratoire) | lab | 1 | 4 |
| training_org (organisme de formation) | training_org | 1 | 2 |
| advertiser (annonceur) | advertiser | — (aucun parcours propre) | — |
| Pros Design / Build | design_firm / contractor | 1 (design) | 7 |
| Équipe (`kind = staff`) | relations : super_admin, moderator, sales, editor, notifications_manager, staff | non créé par le seed (comptes réels via `admin:create` ; TOTP obligatoire) | — |

## 11. Tags
- Existant au 18/12 : tags en texte libre dans Actualités (`media_article_meta.tags`) et dans la galerie Aménagement (`inspirations.tags`). Ailleurs : listes fermées propres à chaque rubrique (spécialités Career, thèmes Academy, services Design/Build, travaux Lab).
- Tags communs gérés par l'admin : en cours par l'agent TAGS (branche `feat/tags`). Étape « tags » du seed : voir le rapport.

## Lancer, contrôler, purger

```bash
DEMO_ACCOUNTS_FILE=/chemin/local/comptes-demo.txt npm run seed:demo   # crée ce qui manque (le worker doit tourner pour l'outbox)
DB=<base> node e2e/check-demo-seed.mjs                                  # ≥ 3 exemples par catégorie → DEMO_SEED_OK
npm run seed:demo -- --supprimer                                        # ou admin : Paramètres > Données d'exemple
```

Purge (#60, 19/12, RELIQUATS-4) : dans la même transaction, la suppression retire aussi les références polymorphes devenues
orphelines (sans clé étrangère possible) : lignes de la **corbeille** (`content_trash`, sinon restauration cassée) et
**signalements** (`reports`) qui visent un contenu qui n'existe plus (`purgeOrphanReferences`). Le **journal d'audit**
(append-only) et les **paiements** (pièces comptables) ne sont jamais touchés ; le nombre d'orphelins retirés est consigné
dans l'entrée `demo.examples_purged` (`meta.orphans`).

## Illustrations des exemples
Générées localement par `scripts/demo-client/images.ts` (sharp, aplats aux couleurs de la charte : marine, sarcelle foncé,
neutres ; aucune photo d'un autre site). **Sans tampon « EXEMPLE » dans l'image** depuis la refonte visuelle du 20/12/2026
(choix de Marouane) : le badge « Exemple » en pastille du site et de l'admin suffit ; un tampon incrusté doublait ce
marquage et gênait le favori des cartes. Pour régénérer les images d'une base locale : `npm run seed:demo -- --supprimer`
puis `npm run seed:demo`.

