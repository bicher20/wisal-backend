#!/usr/bin/env python3
"""Vérification statique de la configuration Dokploy de Wisal (sans démon Docker ni Traefik) :

1. le compose (rendu par `docker compose config`, ou passé en JSON) : aucun port publié, durcissement, réseaux,
   alias, santé, volumes nommés, moindre privilège des variables ;
2. le fichier dynamique Traefik (traefik/wisal.yml) : références de middlewares/services, certificats, et une
   SIMULATION du choix de routeur de Traefik (règles Host/Path/PathPrefix/Method, priorités) sur des requêtes types.

Usage : python3 deploy/dokploy/tests/verifier-config.py   → CONFIG_DOKPLOY_OK
"""
import json
import os
import re
import subprocess
import sys

import yaml

ICI = os.path.dirname(os.path.abspath(__file__))
DOK = os.path.dirname(ICI)
erreurs = []


def verifier(cond, message):
    print(("  ok  " if cond else "  KO  ") + message)
    if not cond:
        erreurs.append(message)


# ------------------------------------------------------------------ 1. Compose
print("Compose")
sortie = subprocess.run(
    ["docker", "compose", "-f", os.path.join(DOK, "docker-compose.yml"), "--env-file", os.path.join(DOK, "env.exemple"),
     "--profile", "secours", "config", "--format", "json"],
    capture_output=True, text=True)
verifier(sortie.returncode == 0, "docker compose config sans erreur" + ("" if sortie.returncode == 0 else " : " + sortie.stderr[:300]))
if sortie.returncode != 0:
    sys.exit(1)
c = json.loads(sortie.stdout)
svc = c["services"]
attendus = {"postgres", "redis", "openfga-migrate", "openfga", "clamav", "api", "worker", "statique", "photon", "sauvegarde"}
verifier(set(svc) == attendus, f"services attendus ({', '.join(sorted(attendus))})")
verifier(all(not s.get("ports") for s in svc.values()), "aucun port publié sur l'hôte")
verifier(all("no-new-privileges:true" in (s.get("security_opt") or []) for s in svc.values()), "no-new-privileges partout")
for n in ("api", "worker", "statique", "sauvegarde"):
    verifier("ALL" in (svc[n].get("cap_drop") or []), f"{n} : cap_drop ALL")
    verifier(svc[n].get("read_only") is True, f"{n} : système de fichiers en lecture seule")
for n in ("statique", "sauvegarde"):
    verifier(svc[n].get("user") == "1000:1000", f"{n} : utilisateur non root 1000")
for n, s in svc.items():
    if n != "openfga-migrate":
        verifier(bool(s.get("healthcheck", {}).get("test")), f"{n} : healthcheck")
reseaux = c["networks"]
verifier(reseaux["backend"].get("internal") is True, "réseau backend interne (sans Internet)")
verifier(reseaux["dokploy-network"].get("external") is True, "dokploy-network externe (Traefik de Dokploy)")
for n in ("postgres", "redis", "openfga", "openfga-migrate"):
    verifier(set(svc[n]["networks"]) == {"backend"}, f"{n} : réseau interne uniquement")
for n in ("clamav", "photon"):
    verifier("dokploy-network" not in svc[n]["networks"] and "backend" not in svc[n]["networks"], f"{n} : ni Traefik ni bases")
verifier("dokploy-network" not in svc["sauvegarde"]["networks"], "sauvegarde : pas sur le réseau de Traefik")
alias = {n: (svc[n]["networks"].get("dokploy-network") or {}).get("aliases") or [] for n in ("api", "statique")}
verifier("wisal-api" in alias["api"], "alias wisal-api sur dokploy-network")
verifier("wisal-statique" in alias["statique"], "alias wisal-statique sur dokploy-network")
verifier({"4000"} <= set(map(str, svc["api"].get("expose", []))), "api expose 4000")
verifier({"8080", "8081"} <= set(map(str, svc["statique"].get("expose", []))), "statique expose 8080 et 8081")
for nom in ("pgdata", "redisdata", "clamdb", "storage", "photondata", "sauvegardes"):
    verifier(nom in c.get("volumes", {}), f"volume nommé {nom}")
verifier(any(v.get("source") == "storage" and v.get("read_only") for v in svc["statique"]["volumes"]), "statique : stockage en lecture seule")
verifier(any(v.get("source") == "storage" and v.get("read_only") for v in svc["sauvegarde"]["volumes"]), "sauvegarde : stockage en lecture seule")
verifier(all(not (v.get("type") == "bind" and not v["source"].startswith("/")) for s in svc.values() for v in s.get("volumes", [])),
         "aucun fichier du dépôt monté par chemin relatif")
env_api = svc["api"]["environment"]
verifier(not any(k.startswith("BACKUP_") for k in env_api), "api : aucune variable de sauvegarde (moindre privilège)")
verifier(env_api.get("TRUST_PROXY_HOPS") == "1", "api : 1 proxy de confiance (Traefik)")
verifier(env_api.get("NODE_ENV") == "production", "api : NODE_ENV=production")
verifier(env_api.get("CLAMAV_HOST") == "clamav", "api : antivirus obligatoire")
verifier("POSTGRES_PASSWORD" not in env_api and "PGPASSWORD" not in env_api, "api : mot de passe PostgreSQL seulement dans DATABASE_URL")
verifier(svc["worker"]["image"] == svc["api"]["image"], "worker et API : même image")
verifier("secours" in svc["photon"].get("profiles", []), "photon : profil « secours » (éteint par défaut)")
# Publication automatique du modèle OpenFGA au démarrage (sans OPENFGA_MODEL_ID à saisir) : l'échec bloque le démarrage
import tempfile
verifier("OPENFGA_MODEL_ID" not in env_api, "api : OPENFGA_MODEL_ID jamais saisi (déterminé au démarrage)")
with tempfile.TemporaryDirectory() as faux:
    open(os.path.join(faux, "node"), "w").write(
        "#!/bin/sh\ncase \"$1\" in dist/scripts/authz-sync.js) [ -n \"$ECHEC\" ] && exit 1;"
        " echo 'export OPENFGA_MODEL_ID=01ABCDEFGHJKMNPQRSTVWXYZ02' ;; *) echo \"lance $1 modele=$OPENFGA_MODEL_ID\" ;; esac\n")
    os.chmod(os.path.join(faux, "node"), 0o755)
    for n, attendu in (("api", "lance dist/src/server.js modele=01ABCDEFGHJKMNPQRSTVWXYZ02"), ("worker", "lance dist/src/worker.js modele=01ABCDEFGHJKMNPQRSTVWXYZ02")):
        cmd = svc[n]["command"]
        verifier(cmd[:2] == ["sh", "-c"] and "authz-sync.js" in cmd[2], f"{n} : publication du modèle OpenFGA avant le démarrage")
        script = cmd[2].replace("$$", "$")
        ok_run = subprocess.run(["sh", "-c", script], env={"PATH": faux + ":/usr/bin:/bin", "ECHEC": ""}, capture_output=True, text=True)
        verifier(ok_run.returncode == 0 and attendu in ok_run.stdout, f"{n} : démarre avec l'identifiant de modèle publié")
        ko_run = subprocess.run(["sh", "-c", script], env={"PATH": faux + ":/usr/bin:/bin", "ECHEC": "1"}, capture_output=True, text=True)
        verifier(ko_run.returncode != 0 and "lance" not in ko_run.stdout, f"{n} : ne démarre pas si la publication échoue")
env_sauv = svc["sauvegarde"]["environment"]
verifier("BACKUP_RESTIC_PASSWORD" in env_sauv and "BACKUP_AGE_RECIPIENTS" not in env_sauv, "sauvegarde : dépôt restic chiffré (mot de passe obligatoire)")
verifier((env_sauv.get("BACKUP_KEEP_DAILY"), env_sauv.get("BACKUP_KEEP_WEEKLY"), env_sauv.get("BACKUP_KEEP_MONTHLY")) == ("7", "4", "6"),
         "sauvegarde : rotation GFS 7 quotidiennes / 4 hebdomadaires / 6 mensuelles par défaut")
verifier(env_sauv.get("BACKUP_CHECK_WEEKDAY") == "7" and env_sauv.get("BACKUP_CHECK_SUBSET") == "5%", "sauvegarde : vérification d'intégrité hebdomadaire")
for n in ("api", "worker"):
    verifier(not any(k.startswith("BACKUP_") and k != "BACKUP_STATUS_FILE" for k in svc[n]["environment"]), f"{n} : pas d'accès au mot de passe des sauvegardes")
verifier(svc["worker"]["environment"].get("BACKUP_STATUS_FILE") == "/sauvegardes/.derniere-reussite", "worker : fichier témoin des sauvegardes (alerte des automatisations)")
cmd_pg = " ".join(svc["postgres"].get("command") or [])
verifier("autovacuum_vacuum_scale_factor=0.05" in cmd_pg and "autovacuum_analyze_scale_factor=0.02" in cmd_pg, "postgres : autovacuum réglé")
dockerfile = open(os.path.join(DOK, "sauvegarde", "Dockerfile"), encoding="utf-8").read()
version = re.search(r"^ARG RESTIC_VERSION=(\d+\.\d+\.\d+)$", dockerfile, re.M)
empreintes = re.findall(r"^ARG RESTIC_SHA256_(AMD64|ARM64)=([0-9a-f]{64})$", dockerfile, re.M)
verifier(bool(version) and version and tuple(map(int, version.group(1).split("."))) >= (0, 17, 0), "restic : version épinglée (≥ 0.17)")
verifier({a for a, _ in empreintes} == {"AMD64", "ARM64"}, "restic : empreintes SHA-256 épinglées (amd64, arm64)")
verifier('sha256sum -c -' in dockerfile and "github.com/restic/restic/releases/download/" in dockerfile, "restic : binaire officiel vérifié par empreinte à la construction")
script = open(os.path.join(DOK, "sauvegarde", "sauvegarde.sh"), encoding="utf-8").read()
verifier("--exclude '*-sm.webp'" in script and "quarantaine" in script and "--exclude '*.tmp-*'" in script, "sauvegarde : vignettes, temporaires et quarantaine exclus")
verifier("pg_dump -d \"$base\" -Fc" in script, "sauvegarde : pg_dump format personnalisé")
dep = svc["sauvegarde"].get("depends_on", {})
verifier("api" in dep and "api" in svc["statique"].get("depends_on", {}), "le volume storage est créé par l'API (propriétaire uid 1000)")
brut = open(os.path.join(DOK, "docker-compose.yml"), encoding="utf-8").read()
vars_compose = set(re.findall(r"\$\{([A-Z0-9_]+)", brut))
vars_exemple = set(re.findall(r"^#?\s*([A-Z0-9_]+)=", open(os.path.join(DOK, "env.exemple"), encoding="utf-8").read(), re.M))
internes = {"SITE_REVALIDATE_URL", "PHOTON_URL", "TILES_HOST_DIR", "BACKUP_NFS_HOST_DIR"}
manquantes = sorted(vars_compose - vars_exemple - internes)
verifier(not manquantes, "chaque variable du compose figure dans env.exemple" + (f" (manquantes : {manquantes})" if manquantes else ""))

doc = open(os.path.join(DOK, "..", "..", "docs", "09-deploiement.md"), encoding="utf-8").read()
non_doc = sorted(v for v in vars_compose - internes if v not in doc)
verifier(not non_doc, "chaque variable du compose est expliquée dans docs/09-deploiement.md" + (f" (absentes : {non_doc})" if non_doc else ""))
exemple_txt = open(os.path.join(DOK, "env.exemple"), encoding="utf-8").read()
mdp = re.search(r"^BACKUP_RESTIC_PASSWORD=(.*)$", exemple_txt, re.M)
verifier(bool(mdp) and "FACTICE" in mdp.group(1), "env.exemple : mot de passe des sauvegardes factice (refusé par le script)")
for motif in ("AGE-SECRET-KEY-1", "re_[A-Za-z0-9]{20}", "AIza[0-9A-Za-z_-]{30}"):
    verifier(not re.search(motif, open(os.path.join(DOK, "env.exemple"), encoding="utf-8").read() + doc), f"aucun secret réel ({motif}) dans env.exemple ni la doc")

# ------------------------------------------------------------------ 2. Traefik
print("Traefik (traefik/wisal.yml)")
t = yaml.safe_load(open(os.path.join(DOK, "traefik", "wisal.yml"), encoding="utf-8"))["http"]
routeurs, mws, services = t["routers"], t["middlewares"], t["services"]
for nom, r in routeurs.items():
    for m in r.get("middlewares", []):
        verifier(m in mws, f"{nom} : middleware {m} défini")
    verifier(r["service"] in services or r["service"] == "noop@internal", f"{nom} : service {r['service']} défini")
    if "websecure" in r["entryPoints"]:
        verifier(r.get("tls", {}).get("certResolver") == "letsencrypt", f"{nom} : certificat Let's Encrypt (résolveur Dokploy)")
hotes = set(re.findall(r"Host\(`([^`]+)`\)", " ".join(r["rule"] for r in routeurs.values())))
verifier(hotes == {"wisal.ma", "www.wisal.ma", "api.wisal.ma", "admin.wisal.ma", "media.wisal.ma", "tiles.wisal.ma"}, "6 noms publics routés")
urls = {n: s["loadBalancer"]["servers"][0]["url"] for n, s in services.items()}
verifier(urls == {"wisal-site": "http://wisal-front:3000", "wisal-admin": "http://wisal-admin:3200", "wisal-api": "http://wisal-api:4000",
                  "wisal-media": "http://wisal-statique:8080", "wisal-tuiles": "http://wisal-statique:8081"},
         "services : noms Dokploy (wisal-front, wisal-admin) et alias du compose")
verifier(mws["wisal-corps-api"]["buffering"]["maxRequestBodyBytes"] == 110 * 1024 * 1024, "API : envois limités à 110 Mio")
verifier(mws["wisal-securite"]["headers"]["stsSeconds"] >= 31536000 and mws["wisal-securite"]["headers"]["contentTypeNosniff"], "HSTS 1 an + nosniff")
verifier(mws["wisal-interdit"]["ipAllowList"]["sourceRange"] == ["127.0.0.1/32"], "middleware de refus systématique")
verifier(mws["wisal-admin-ip"]["ipAllowList"]["sourceRange"] == ["0.0.0.0/0", "::/0"], "liste d'IP admin ouverte par défaut (facultative)")
verifier("rateLimit" in mws["wisal-debit-site"], "limite de débit du site")


def evaluer(regle, hote, chemin, methode):
    """Traduit une règle Traefik (Host, Path, PathPrefix, Method, &&, ||, parenthèses) en expression Python."""
    expr = regle
    expr = re.sub(r"Host\(`([^`]+)`\)", lambda m: repr(hote == m.group(1)), expr)
    expr = re.sub(r"PathPrefix\(`([^`]+)`\)", lambda m: repr(chemin.startswith(m.group(1))), expr)
    expr = re.sub(r"Path\(`([^`]+)`\)", lambda m: repr(chemin == m.group(1)), expr)
    expr = re.sub(r"Method\(`([^`]+)`\)", lambda m: repr(methode == m.group(1)), expr)
    expr = expr.replace("&&", " and ").replace("||", " or ")
    assert re.fullmatch(r"[\sA-Za-z()]*", expr), f"règle non reconnue : {regle}"
    return eval(expr)  # noqa: S307 — expression réduite à True/False/and/or/parenthèses (contrôlé ci-dessus)


def router(entree, hote, chemin, methode="GET", rts=None):
    candidats = []
    for nom, r in (rts or routeurs).items():
        if entree in r["entryPoints"] and evaluer(r["rule"], hote, chemin, methode):
            # Priorité Traefik : explicite, sinon longueur de la règle
            candidats.append((r.get("priority", len(r["rule"])), nom))
    return max(candidats)[1] if candidats else None


def chaine(nom, rts=None):
    return (rts or routeurs)[nom].get("middlewares", []) if nom else []


cas = [
    ("websecure", "wisal.ma", "/", "GET", "wisal-site"),
    ("websecure", "wisal.ma", "/api/revalidate", "POST", "wisal-site-revalidation"),
    ("websecure", "wisal.ma", "/api/revalidate/tag", "POST", "wisal-site-revalidation"),
    ("websecure", "wisal.ma", "/api/revalidatex", "GET", "wisal-site"),
    ("websecure", "www.wisal.ma", "/immo", "GET", "wisal-www"),
    ("websecure", "api.wisal.ma", "/api/immo/listings", "GET", "wisal-api"),
    ("websecure", "api.wisal.ma", "/api/immo/listings", "POST", "wisal-api-envois"),
    ("websecure", "api.wisal.ma", "/api/files/abc", "GET", "wisal-api"),
    ("websecure", "api.wisal.ma", "/api/admin/overview", "GET", "wisal-api-admin"),
    ("websecure", "api.wisal.ma", "/api/admin/users", "POST", "wisal-api-admin"),
    ("websecure", "api.wisal.ma", "/api/administrateur", "GET", "wisal-api"),
    ("websecure", "admin.wisal.ma", "/connexion", "GET", "wisal-admin"),
    ("websecure", "media.wisal.ma", "/immo/a.webp", "GET", "wisal-media"),
    ("websecure", "tiles.wisal.ma", "/current.pmtiles", "GET", "wisal-tuiles"),
    ("websecure", "pirate.example", "/", "GET", None),
    ("web", "wisal.ma", "/", "GET", "wisal-http"),
    ("web", "tiles.wisal.ma", "/x", "GET", "wisal-http"),
]
for entree, hote, chemin, methode, attendu in cas:
    obtenu = router(entree, hote, chemin, methode)
    verifier(obtenu == attendu, f"{entree} {methode} {hote}{chemin} → {attendu} (obtenu {obtenu})")
verifier("wisal-interdit" in chaine("wisal-site-revalidation"), "revalidation refusée depuis Internet")
verifier("wisal-admin-ip" in chaine("wisal-admin") and "wisal-admin-ip" in chaine("wisal-api-admin"), "liste d'IP sur admin.* et /api/admin/*")
verifier("wisal-admin-ip" not in chaine("wisal-api") and "wisal-admin-ip" not in chaine("wisal-site"), "liste d'IP absente du public")
verifier("wisal-debit-site" in chaine("wisal-site"), "limite de débit devant le site")
verifier("wisal-noindex" in chaine("wisal-admin"), "admin non indexé")
verifier("wisal-corps-api" in chaine("wisal-api-envois") and "wisal-corps-api" not in chaine("wisal-api"),
         "limite de taille sur les envois seulement (téléchargements en flux intacts)")
verifier(all("wisal-compression" not in chaine(n) for n in ("wisal-media", "wisal-tuiles")), "pas de compression sur media/tuiles (Range)")
verifier(all("wisal-securite" in chaine(n) for n, r in routeurs.items() if "websecure" in r["entryPoints"]), "en-têtes de sécurité sur tous les routeurs HTTPS")
verifier(chaine("wisal-http") == ["wisal-vers-https"], "HTTP redirigé vers HTTPS")

# ------------------------------------------------------------------ 3. Recette (test.wisal.ma) : même compose, autre instance
print("Recette (recette/env.exemple + traefik/wisal-recette.yml)")


def rendre(env_file):
    r = subprocess.run(["docker", "compose", "-f", os.path.join(DOK, "docker-compose.yml"), "--env-file", env_file, "config", "--format", "json"],
                       capture_output=True, text=True)
    verifier(r.returncode == 0, f"docker compose config ({os.path.relpath(env_file, DOK)})" + ("" if r.returncode == 0 else " : " + r.stderr[:300]))
    return json.loads(r.stdout) if r.returncode == 0 else None


rec = rendre(os.path.join(DOK, "recette", "env.exemple"))
prod = c
if rec:
    rs, ps = rec["services"], prod["services"]
    for n in ("postgres", "api", "worker", "statique", "sauvegarde"):
        verifier(rs[n]["image"].endswith("-test") and not ps[n]["image"].endswith("-test"), f"{n} : image distincte en recette ({rs[n]['image']}), inchangée en production ({ps[n]['image']})")
    al = lambda cfg, n: (cfg[n]["networks"].get("dokploy-network") or {}).get("aliases") or []
    verifier(al(rs, "api") == ["wisal-api-test"] and al(rs, "statique") == ["wisal-statique-test"], "recette : alias wisal-api-test et wisal-statique-test")
    verifier(not (set(al(rs, "api") + al(rs, "statique")) & set(al(ps, "api") + al(ps, "statique"))), "aucun alias réseau partagé entre production et recette")
    er, ep = rs["api"]["environment"], ps["api"]["environment"]
    verifier((er["WEB_URL"], er["ADMIN_URL"], er["API_PUBLIC_URL"], er["MEDIA_PUBLIC_URL"]) ==
             ("https://test.wisal.ma", "https://admin-test.wisal.ma", "https://api-test.wisal.ma", "https://media-test.wisal.ma"), "recette : adresses à un seul niveau (certificat Cloudflare *.wisal.ma)")
    verifier((ep["WEB_URL"], ep["ADMIN_URL"], ep["API_PUBLIC_URL"], ep["MEDIA_PUBLIC_URL"]) ==
             ("https://wisal.ma", "https://admin.wisal.ma", "https://api.wisal.ma", "https://media.wisal.ma"), "production : adresses inchangées (déduites de WISAL_DOMAIN)")
    verifier(bool(er.get("EMAIL_REDIRECT_TO")) and ep.get("EMAIL_REDIRECT_TO") == "", "e-mails redirigés en recette, jamais en production")
    verifier(er.get("DEMO_DATA_ALLOWED") == "true" and ep.get("DEMO_DATA_ALLOWED") == "false", "données d'exemple : autorisées en recette, interdites en production")
    verifier(er["DEMO_ACCOUNTS_FILE"].startswith("/tmp/"), "comptes de démonstration écrits en mémoire (/tmp, système en lecture seule)")
    verifier(er["CMI_TEST_MODE"] == "true" and "testpayment" in er["CMI_GATEWAY_URL"], "recette : CMI en mode test")
    verifier(not er.get("GOOGLE_CLIENT_ID"), "recette : connexion Google désactivée")
    verifier(er["SITE_REVALIDATE_URL"] == "http://wisal-front-test:3000/api/revalidate", "recette : revalidation du site de recette")
    src = [v.get("source") for v in rs["sauvegarde"]["volumes"] if v.get("target") == "/externe"]
    verifier(src == ["/srv/wisal/externe/recette"], "recette : dépôt de sauvegardes séparé (/srv/wisal/externe/recette)")
    brut_rec = open(os.path.join(DOK, "recette", "env.exemple"), encoding="utf-8").read()
    vars_rec = set(re.findall(r"^#?\s*([A-Z0-9_]+)=", brut_rec, re.M))
    manq = sorted(vars_compose - vars_rec - {"PHOTON_URL", "TILES_HOST_DIR"})
    verifier(not manq, "recette/env.exemple couvre les variables du compose" + (f" (manquantes : {manq})" if manq else ""))
    verifier(not re.search(r"re_[A-Za-z0-9]{20}|AIza[0-9A-Za-z_-]{30}", brut_rec), "recette/env.exemple sans secret réel")

tr = yaml.safe_load(open(os.path.join(DOK, "traefik", "wisal-recette.yml"), encoding="utf-8"))["http"]
fusion = dict(routeurs); fusion.update(tr["routers"])
verifier(not (set(tr["routers"]) & set(routeurs)) and not (set(tr["services"]) & set(services)), "recette : noms de routeurs et services distincts de la production")
for nom, r in tr["routers"].items():
    for m in r.get("middlewares", []):
        verifier(m in mws, f"{nom} : middleware {m} défini (wisal.yml)")
    verifier(r["service"] in tr["services"] or r["service"] == "noop@internal", f"{nom} : service {r['service']} défini")
    if "websecure" in r["entryPoints"]:
        verifier(r.get("tls", {}).get("certResolver") == "letsencrypt", f"{nom} : certificat Let's Encrypt")
        verifier("wisal-securite" in r["middlewares"], f"{nom} : en-têtes de sécurité")
        verifier("wisal-noindex" in r["middlewares"] or "wisal-interdit" in r["middlewares"], f"{nom} : jamais indexé")
hotes_rec = set(re.findall(r"Host\(`([^`]+)`\)", " ".join(r["rule"] for r in tr["routers"].values())))
verifier(hotes_rec == {"test.wisal.ma", "admin-test.wisal.ma", "api-test.wisal.ma", "media-test.wisal.ma"} and not (hotes_rec & hotes), "4 noms de recette, aucun en commun avec la production")
verifier(all(h.count(".") == 2 for h in hotes_rec), "noms de recette à un seul niveau sous wisal.ma")
verifier({n: s["loadBalancer"]["servers"][0]["url"] for n, s in tr["services"].items()} ==
         {"wisal-test-site": "http://wisal-front-test:3000", "wisal-test-admin": "http://wisal-admin-test:3200",
          "wisal-test-api": "http://wisal-api-test:4000", "wisal-test-media": "http://wisal-statique-test:8080"}, "recette : services vers les instances -test")
cas_rec = [
    ("websecure", "test.wisal.ma", "/", "GET", "wisal-test-site"),
    ("websecure", "test.wisal.ma", "/api/revalidate", "POST", "wisal-test-site-revalidation"),
    ("websecure", "admin-test.wisal.ma", "/connexion", "GET", "wisal-test-admin"),
    ("websecure", "api-test.wisal.ma", "/health", "GET", "wisal-test-api"),
    ("websecure", "api-test.wisal.ma", "/api/immo/listings", "POST", "wisal-test-api-envois"),
    ("websecure", "media-test.wisal.ma", "/immo/a.webp", "GET", "wisal-test-media"),
    ("web", "test.wisal.ma", "/", "GET", "wisal-test-http"),
    ("websecure", "wisal.ma", "/", "GET", "wisal-site"),
    ("websecure", "api.wisal.ma", "/api/admin/users", "GET", "wisal-api-admin"),
    ("web", "wisal.ma", "/", "GET", "wisal-http"),
]
for entree, hote, chemin, methode, attendu in cas_rec:
    obtenu = router(entree, hote, chemin, methode, fusion)
    verifier(obtenu == attendu, f"(fusion prod + recette) {entree} {methode} {hote}{chemin} → {attendu} (obtenu {obtenu})")
verifier("wisal-panneau-cloudflare" in chaine("wisal-test-site", fusion) and "wisal-panneau-cloudflare" in chaine("wisal-test-admin", fusion),
         "site et admin de recette : uniquement via Cloudflare (Access non contournable)")
verifier("wisal-interdit" in chaine("wisal-test-site-revalidation", fusion), "recette : revalidation refusée depuis Internet")

# ------------------------------------------------------------------ 4. Kit de déploiement et guide J0
print("Kit de déploiement et guide J0")
racine = os.path.join(DOK, "..", "..")
for f in ("deploy/wisal-doctor.sh", "deploy/generer-secrets.sh", "deploy/installer-runner-github.sh"):
    chemin = os.path.join(racine, f)
    verifier(os.path.exists(chemin) and os.access(chemin, os.X_OK), f"{f} présent et exécutable")
    verifier(f in doc, f"{f} expliqué dans docs/09-deploiement.md")
partie = doc.split("## Mise en ligne en 10 étapes", 1)
verifier(len(partie) == 2, "docs/09 : page « Mise en ligne en 10 étapes »")
if len(partie) == 2:
    guide = partie[1].split("\n## ", 1)[0]
    etapes = re.split(r"\n### Étape (\d+) — ", guide)[1:]
    numeros = [int(n) for n in etapes[0::2]]
    completes = 0
    for n, corps in zip(numeros, etapes[1::2]):
        manque = [m for m in ("**Qui**", "**Temps**", "**Vérification**", "wisal-doctor") if m not in corps]
        verifier(not manque, f"étape {n} : qui, temps, vérification par wisal-doctor" + (f" (manque {manque})" if manque else ""))
        completes += not manque
    verifier(numeros == list(range(1, 11)) and completes == 10, "guide J0 : 10 étapes complètes")
    for mot in ("ssh-keygen -t ed25519", "Storage Space", "NFS", "2FA", "Cloudflare Access", "seed-legal", "stockage-reprise",
                "wisal-sauvegarde --verifier", "generer-secrets", "WISAL PRÊT", "PowerShell"):
        verifier(mot in partie[1], f"guide J0 : {mot}")

if erreurs:
    print(f"{len(erreurs)} échec(s)")
    sys.exit(1)
print("CONFIG_DOKPLOY_OK")
