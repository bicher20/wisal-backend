import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { depuisBase64, ErreurFournisseur, erreurReseau, type DemandeGeneration, type FormatVisuel, type FournisseurId, type ImageGenerationProvider, type Taille } from './provider.js';

/** Tailles demandées aux modèles de diffusion (multiples de 64, raisonnables sur CPU) ; la médiathèque réduit ensuite. */
const TAILLES_DIFFUSION: Record<FormatVisuel, Taille> = {
  '16:9': { largeur: 1024, hauteur: 576 },
  '4:3': { largeur: 1024, hauteur: 768 },
  '1:1': { largeur: 1024, hauteur: 1024 },
  '9:16': { largeur: 576, hauteur: 1024 },
};

// ------------------------------------------------------------------ Factice (tests, CI, développement)

/** Couleurs de la charte (docs/07-identite-visuelle.md). */
const MARINE = '#02315F';
const SARCELLE = '#067C77';

/**
 * Raison pour laquelle le fournisseur factice est refusé, ou null. En production (recette comprise : NODE_ENV=production),
 * il est interdit sauf activation explicite (VISUELS_FACTICE_AUTORISE=true) : sinon un aplat factice pourrait être validé
 * puis publié comme illustration. Lu à chaque appel (pas de constante figée au chargement).
 */
export function facticeInterdit(): string | null {
  return env.NODE_ENV === 'production' && !env.VISUELS_FACTICE_AUTORISE
    ? 'Aucun fournisseur d’images réel configuré (VISUELS_FOURNISSEUR) : le fournisseur factice est désactivé en production.'
    : null;
}

/**
 * Image déterministe produite par sharp : aplat marine, bande sarcelle et texte du format. Aucun appel réseau.
 * Même demande = mêmes octets (empreinte du prompt et de la graine dans la position de la bande).
 */
export const facticeProvider: ImageGenerationProvider = {
  id: 'factice',
  tailleExacte: true,
  taille: (format) => TAILLES_DIFFUSION[format],
  indisponible: facticeInterdit,
  async generer(d: DemandeGeneration) {
    const { largeur, hauteur } = TAILLES_DIFFUSION[d.format];
    const empreinte = createHash('sha256').update(`${d.prompt}|${d.graine}`).digest();
    const fichiers: Buffer[] = [];
    for (let n = 1; n <= d.variantes; n++) {
      const y = Math.round(hauteur * (0.2 + ((empreinte[n] ?? 0) / 255) * 0.5));
      const svg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${largeur}" height="${hauteur}">` +
          `<rect x="0" y="${y}" width="${largeur}" height="${Math.round(hauteur * 0.12)}" fill="${SARCELLE}"/>` +
          `<rect x="${Math.round(largeur * 0.06)}" y="${Math.round(hauteur * 0.08)}" width="${Math.round(largeur * 0.3)}" height="${Math.round(hauteur * 0.06)}" fill="#ffffff"/>` +
          `<text x="${Math.round(largeur * 0.06)}" y="${Math.round(hauteur * 0.9)}" font-family="sans-serif" font-size="${Math.round(hauteur * 0.08)}" fill="#ffffff">Wisal ${d.format} · ${n}</text>` +
          `</svg>`,
      );
      fichiers.push(await sharp({ create: { width: largeur, height: hauteur, channels: 3, background: MARINE } }).composite([{ input: svg }]).png().toBuffer());
    }
    return { fichiers, modele: 'factice-1', parametres: { largeur, hauteur, graine: d.graine } };
  },
};

// ------------------------------------------------------------------ stable-diffusion.cpp (serveur séparé, HTTP)

/**
 * Paramètres pour FLUX.1-schnell (modèle distillé : 4 étapes, guidage 1). Un autre modèle se règle ici, pas dans l'appel.
 * stable-diffusion.cpp (MIT) tourne dans son propre conteneur ; il n'est jamais embarqué dans l'API.
 */
export const SDCPP_PARAMETRES = { steps: 4, cfg_scale: 1, sampler_name: 'euler' } as const;
const reponseSdcpp = z.object({ images: z.array(z.string().min(1)).min(1) });

export const sdcppProvider: ImageGenerationProvider = {
  id: 'sdcpp',
  tailleExacte: true,
  taille: (format) => TAILLES_DIFFUSION[format],
  indisponible: () => (env.SDCPP_URL ? null : 'SDCPP_URL absente : serveur stable-diffusion.cpp non configuré.'),
  async generer(d: DemandeGeneration) {
    const { largeur, hauteur } = TAILLES_DIFFUSION[d.format];
    const corps = { prompt: d.prompt, negative_prompt: d.negatif, width: largeur, height: hauteur, ...SDCPP_PARAMETRES, seed: d.graine, batch_size: d.variantes };
    let res: Response;
    try {
      res = await fetch(`${env.SDCPP_URL!.replace(/\/$/, '')}/sdapi/v1/txt2img`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(env.SDCPP_API_KEY ? { authorization: `Bearer ${env.SDCPP_API_KEY}` } : {}) },
        body: JSON.stringify(corps),
        signal: d.signal,
      });
    } catch (err) {
      throw erreurReseau(err, d.signal, 0, d.variantes);
    }
    if (!res.ok) throw new ErreurFournisseur(`Le serveur de génération a répondu ${res.status}.`, 0);
    let json: unknown;
    try {
      json = await res.json();
    } catch (err) {
      if (d.signal.aborted) throw erreurReseau(err, d.signal, 0, d.variantes);
      throw new ErreurFournisseur('Réponse illisible du serveur de génération.');
    }
    const p = reponseSdcpp.safeParse(json);
    if (!p.success) throw new ErreurFournisseur('Réponse inattendue du serveur de génération (aucune image).');
    if (p.data.images.length < d.variantes) throw new ErreurFournisseur('Réponse incomplète : moins d’images que de variantes demandées.');
    const { prompt: _p, negative_prompt: _n, ...parametres } = corps;
    return { fichiers: p.data.images.slice(0, d.variantes).map(depuisBase64), modele: env.SDCPP_MODELE ?? 'stable-diffusion.cpp', parametres };
  },
};

// ------------------------------------------------------------------ OpenAI (API d'images, côté serveur seulement)

/**
 * Tailles demandées à l'API d'images ; l'image est ensuite recadrée au format exact.
 * À revérifier sur la documentation officielle le jour de l'intégration, comme le modèle (VISUELS_OPENAI_MODELE) : rien n'est supposé.
 */
const TAILLES_OPENAI: Record<FormatVisuel, Taille> = {
  '16:9': { largeur: 1536, hauteur: 1024 },
  '4:3': { largeur: 1536, hauteur: 1024 },
  '1:1': { largeur: 1024, hauteur: 1024 },
  '9:16': { largeur: 1024, hauteur: 1536 },
};
const reponseOpenai = z.object({ data: z.array(z.object({ b64_json: z.string().optional(), url: z.url().optional() })).min(1) });

export const openaiProvider: ImageGenerationProvider = {
  id: 'openai',
  tailleExacte: false,
  taille: (format) => TAILLES_OPENAI[format],
  indisponible: () =>
    !env.OPENAI_API_KEY ? 'OPENAI_API_KEY absente : génération OpenAI non configurée.' : !env.VISUELS_OPENAI_MODELE ? 'VISUELS_OPENAI_MODELE absent : modèle d’images non choisi.' : null,
  async generer(d: DemandeGeneration) {
    const t = TAILLES_OPENAI[d.format];
    const size = `${t.largeur}x${t.hauteur}`;
    const modele = env.VISUELS_OPENAI_MODELE!;
    const fichiers: Buffer[] = [];
    // Une image par appel : compatible avec les modèles qui n'acceptent qu'une image à la fois.
    for (let n = 0; n < d.variantes; n++) {
      let res: Response;
      try {
        res = await fetch(`${env.OPENAI_BASE_URL.replace(/\/$/, '')}/images/generations`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${env.OPENAI_API_KEY}` },
          // Le prompt négatif n'existe pas dans cette API : les interdits sont déjà dans le modèle de prompt.
          body: JSON.stringify({ model: modele, prompt: d.prompt, n: 1, size }),
          signal: d.signal,
        });
      } catch (err) {
        throw erreurReseau(err, d.signal, n, 1);
      }
      if (!res.ok) throw new ErreurFournisseur(`L’API d’images a répondu ${res.status}.`, n);
      // À partir d'ici, cette image a été produite : elle compte même si sa réponse est inutilisable
      const p = reponseOpenai.safeParse(await res.json().catch(() => null));
      const item = p.success ? p.data.data[0] : undefined;
      if (item?.b64_json) fichiers.push(depuisBase64(item.b64_json));
      else if (item?.url) {
        const img = await fetch(item.url, { signal: d.signal }).catch((err: unknown) => {
          throw erreurReseau(err, d.signal, n + 1, 0);
        });
        if (!img.ok) throw new ErreurFournisseur('Image de l’API d’images introuvable.', n + 1);
        fichiers.push(
          Buffer.from(
            await img.arrayBuffer().catch((err: unknown) => {
              throw erreurReseau(err, d.signal, n + 1, 0);
            }),
          ),
        );
      } else throw new ErreurFournisseur('Réponse inattendue de l’API d’images (aucune image).', n + 1);
    }
    return { fichiers, modele, parametres: { size, n: d.variantes } };
  },
};

const PROVIDERS: Record<FournisseurId, ImageGenerationProvider> = { factice: facticeProvider, sdcpp: sdcppProvider, openai: openaiProvider };

export function fournisseur(id: FournisseurId): ImageGenerationProvider {
  return PROVIDERS[id];
}
