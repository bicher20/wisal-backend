# Sécurité de Wisal.ma — état au 18/12/2026

Synthèse de l'audit de sécurité du 18/12/2026 (référentiels : OWASP ASVS 4/5 niveau 2, OWASP API Security Top 10 2023, CWE Top 25).
Le rapport détaillé (scénarios, preuves, commandes) est conservé par l'équipe projet ; ce document ne décrit que ce qui est en place.

## Ce qui protège la plateforme

### Comptes et sessions
- Mots de passe hachés avec Argon2id (paramètres OWASP) ; temps de réponse identique que l'adresse existe ou non (connexion, inscription).
- Jeton d'accès de 15 minutes (HS256, algorithme imposé) + jeton de renouvellement rotatif ; réutilisation d'un ancien jeton = révocation de toute la famille de sessions.
- Session vérifiée en base à chaque requête : déconnexion, compte désactivé ou mot de passe changé coupent l'accès immédiatement.
- Cookies `httpOnly`, `Secure` en production, `SameSite=Lax`, limités au domaine de l'API ; protection CSRF par double soumission sur toute requête qui modifie des données ; CORS limité au site et à l'admin.
- Codes envoyés par e-mail (confirmation, connexion, mot de passe oublié, connexion sans mot de passe) : générateur cryptographique, stockés hachés, 10 minutes, usage unique, 5 essais par code, **20 essais ratés au plus par jour et par compte** (protège contre les essais répartis sur de nombreuses adresses IP), compteurs mis à jour de façon atomique.
- Équipe Wisal : double authentification (application TOTP) obligatoire ; secret chiffré (AES-256-GCM) ; un code ne sert qu'une fois ; **verrouillage 15 minutes après 10 codes erronés** ; codes de secours à usage unique.
- Un compte jamais confirmé ne garde pas un mot de passe choisi par un tiers (connexion Google, nouvelle inscription avec la même adresse).

### Droits d'accès
- Toutes les autorisations passent par OpenFGA (refus par défaut si le service ne répond pas) ; chaque objet (annonce, data room, document, bon de travail, candidature) est contrôlé individuellement.
- **Moindre privilège pour l'équipe** : seuls les modérateurs agissent sur les annonces et structures des membres ; les candidatures (CV) ne sont lisibles que par la structure qui recrute (et les super admins) ; les rédacteurs et gestionnaires de notifications n'ont accès à aucune donnée privée des membres. Dans « Contenus des rubriques » de l'admin, le rédacteur ne gère que les contenus publiés par Wisal (`can_manage_wisal_content` : pages, formations de Wisal et leurs sessions) ; annonces, cessions, offres d'emploi, fiches pros et formations des organismes, avec leurs exports, relèvent de `can_manage_content` (modération) — constat tech-01 du 19/12/2026.
- Paiements CMI : montant fixé par le serveur, signature SHA-512 vérifiée en temps constant, statut « payé » uniquement par le rappel signé de la banque, rappels idempotents, paiements abandonnés expirés.

### Fichiers
- Type détecté par le contenu ; SVG refusés ; photos réencodées en WebP (métadonnées et position GPS supprimées) ; noms de fichiers aléatoires.
- Documents privés (CV, pièces de financement, data rooms, fichiers Lab) : antivirus ClamAV obligatoire en production, téléchargement par lien signé de 5 minutes lié à l'utilisateur, `Content-Disposition: attachment`, `nosniff`, CSP `sandbox`, accès journalisés.

### Contenus et navigateur
- HTML saisi dans l'admin nettoyé par liste blanche ; e-mails : toutes les valeurs saisies par les utilisateurs sont échappées ; JSON-LD échappé ; exports CSV protégés contre l'injection de formules.
- Liens saisis par les membres (site web) : `http(s)` uniquement.
- Redirections après connexion (`?suite=`) : chemins internes uniquement (caractères de contrôle refusés).
- En-têtes : HSTS, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. **Politique de sécurité du contenu (CSP)** sur le site (domaines limités) et l’admin (scripts à nonce) : livrée dans une demande de fusion séparée (`fix/securite-csp`), active dès sa fusion.

### Journaux et données personnelles
- Jamais de mot de passe, code, jeton, cookie, jeton interne du site, adresse e-mail de suivi de commande ni lien signé dans les journaux.
- Export des données personnelles et suppression du compte en libre-service (loi 09-08) : profil candidat, CV, alertes, newsletter et liaison Google effacés ; les pièces comptables et candidatures déjà envoyées restent rattachées à un compte anonymisé.

### Serveur (deploy/)
- Seuls les ports 22/80/443 sont ouverts (pare-feu netcup + ufw) ; PostgreSQL, Redis et OpenFGA sur un réseau Docker interne sans accès Internet ; mots de passe obligatoires (Redis compris).
- Conteneurs sans gain de privilèges (`no-new-privileges`), API, worker, serveur statique et sauvegarde sans capacité Linux et en lecture seule.
- Traefik (Dokploy, `deploy/dokploy/traefik/wisal.yml`) : HTTPS automatique, en-têtes de sécurité, taille des envois vers l'API limitée, **limite de débit par IP devant le site**, route interne de revalidation non exposée, **liste d'adresses IP autorisées pour l'admin** (facultative, admin.* et `/api/admin/*`). Panneau Dokploy sur sous-domaine dédié, 2FA, port 3000 fermé.
- Modèle d'autorisation OpenFGA publié automatiquement à chaque démarrage (pas de version oubliée en production).
- VPS : SSH par clé uniquement (utilisateur de déploiement seul, 3 essais), pare-feu ufw, fail2ban, mises à jour de sécurité automatiques.
- Sauvegardes quotidiennes **incrémentales chiffrées (restic, AES-256 authentifié)**, mot de passe du dépôt gardé hors ligne par Marouane ; aucune copie distante en clair. Différence avec l’ancien modèle age (le serveur peut relire l’historique) : docs/09-deploiement.md 13.0.

## Contrôles automatiques
- `tests/securite.test.ts` : non-régression des attaques corrigées (force brute répartie, rejeu, pré-détournement de compte, journaux, suppression de compte, droits de l'équipe).
- `npm audit --omit=dev` sur les trois dépôts : aucune vulnérabilité ; recherche de secrets dans l'historique git : aucun secret réel.

## À faire lors de la mise en production
Voir la liste « Actions serveur » du rapport d'audit : mise à jour du modèle OpenFGA, clé de chiffrement des sauvegardes, liste d'IP de l'admin (facultative), vérification TLS (SSL Labs) et de la CSP avec la clé Google Maps.
