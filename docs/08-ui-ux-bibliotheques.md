# Wisal — UI/UX : principes et bibliothèques (17/12/2026)

Objectif validé avec Marouane : une interface **moderne, facile à utiliser, qui ne fait pas « généré par IA »**, avec des bibliothèques open source éprouvées de GitHub.

## Pourquoi un site paraît « IA », et ce qu'on fait à la place
| Signe « IA » | Chez Wisal |
| --- | --- |
| shadcn/ui laissé par défaut (gris, arrondis identiques, Inter partout) | shadcn/ui sert seulement de base de code ; jetons de l'identité choisie (couleurs, typo, arrondis, ombres) appliqués à chaque composant |
| Icônes Lucide partout | Phosphor Icons (dessin plus singulier, plusieurs graisses) |
| Dégradés violets, glassmorphism, emojis, cartes à bordure gauche | Interdits (règle dans `AGENTS.md`) |
| Héros génériques « Révolutionnez votre… » | Textes concrets, chiffres réels, vraies annonces dès l'accueil |
| Animations partout | Mouvement rare et utile (ouverture de panneau, confirmation), coupé si « réduire les animations » |

## Bibliothèques retenues
| Besoin | Bibliothèque |
| --- | --- |
| Composants accessibles (menus, dialogues, onglets) | Radix UI via shadcn/ui, entièrement restylés |
| Icônes | Phosphor Icons |
| Formulaires et validation | React Hook Form + Zod (schémas partagés avec le backend) |
| Données serveur, cache | TanStack Query |
| Tableaux de l'admin et du CRM (tri, filtres, colonnes, export) | TanStack Table |
| Pipeline CRM en colonnes (glisser-déposer) | dnd-kit |
| Recherche rapide dans l'admin (Ctrl+K) | cmdk |
| Filtres d'annonces dans l'URL (partageables, retour arrière) | nuqs |
| Galerie photos des annonces | Embla Carousel |
| Cartes | Leaflet + react-leaflet + regroupement des marqueurs |
| Dates et calendrier | date-fns + react-day-picker (locale fr) |
| Éditeur du CMS et du blog | Tiptap |
| Envoi de fichiers (glisser-déposer, progression) | Uppy |
| Graphiques des tableaux de bord | Recharts, stylé aux couleurs Wisal |
| Notifications à l'écran | Sonner, restylé |
| Animations ponctuelles | Motion (ex-Framer Motion) |

Chaque ajout de bibliothèque : licence vérifiée (MIT/Apache), maintenance active, poids mesuré ; rien d'inutile.

## Principes UX
- Inspiré des meilleurs de chaque rubrique (benchmark avant chaque écran) : recherche et filtres type Mubawab/Idealista, fiches annonce type Leboncoin, espace cession type BizBuySell, CRM type Pipedrive.
- Mobile d'abord, même qualité sur tablette et ordinateur ; zones cliquables ≥ 44 px ; filtres en panneau sur mobile.
- Trois clics maximum pour contacter un annonceur ; formulaires courts, profil complété progressivement.
- Recherches enregistrées et alertes email ; favoris ; historique de consultation.
- États vides utiles, squelettes de chargement, messages d'erreur clairs en français, jamais d'écran blanc.
- Accessibilité AA : contrastes, navigation clavier, libellés, focus visible.
- Performance : pages publiques rendues côté serveur, images optimisées, objectif LCP < 2,5 s sur mobile.
- Tests : Playwright sur les parcours clés + tests d'utilisabilité avec 5 praticiens avant le lancement.
