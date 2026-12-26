// Formulaire d'aménagement ou de travaux, commun aux parcours 11 et 13. Quatre étapes et un récapitulatif depuis le 27/12/2026 ; d'un seul tenant avant.
import { attendreCase, attendreEtat, attendreTexte, cases, choisir, cliquer, cocher, element, estCochee, saisir } from './navigateur.mjs';

export const FORMULAIRE = 'form:has(input[name="surfaceM2"])';
const ENVOYER = `${FORMULAIRE} button[type="submit"]`, RECAP = '[data-testid="projet-recap"]';

/**
 * Remplit le formulaire ouvert et l'envoie ; rend la référence. `ville`, `surface`, `fauteuils` : à omettre quand le projet de cabinet les a déjà remplis.
 * `contact` : champs d'un visiteur sans compte. `coche` : début du libellé à cocher. `refuse` : la case d'accord de ce professionnel doit être
 * proposée et décochée ; elle le reste. `avantEnvoi` : contrôle sur la dernière étape.
 */
export async function envoyerProjet(page, meta, { ville, surface, fauteuils, contact = {}, coche, refuse, message, avantEnvoi = () => undefined }) {
  await element(page, `${FORMULAIRE} input[name="surfaceM2"]`);
  // Lu à l'écran : le formulaire dit lui-même qu'il a des étapes
  const parEtapes = await page.evaluate(() => /Étape 1 sur 4/i.test(document.body.innerText));
  const suivante = async (n) => {
    if (!parEtapes) return;
    await cliquer(page, ENVOYER);
    await attendreTexte(page, `Étape ${n} sur 4`);
  };
  const cocherCase = async () => {
    const i = (await cases(page, FORMULAIRE)).findIndex((l) => l.startsWith(coche));
    if (i < 0) throw new Error(`Case « ${coche} » absente du formulaire`);
    await cocher(page, FORMULAIRE, i);
  };
  const demarrage = meta.timelines.within_3_months, local = meta.premises.found_elsewhere, accord = coche?.startsWith('J’accepte');

  if (ville) await choisir(page, 'Ville', ville);
  await choisir(page, 'Votre local', local);
  for (const [champ, valeur] of Object.entries({ surfaceM2: surface, chairs: fauteuils })) if (valeur) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  await suivante(2);
  if (coche && !accord) await cocherCase();
  await saisir(page, `${FORMULAIRE} textarea[name="message"]`, message);
  await suivante(3);
  await choisir(page, 'Démarrage souhaité', demarrage);
  await suivante(4);
  if (parEtapes) await attendreEtat(page, 'récapitulatif complet', (sel, attendus) => attendus.every((t) => document.querySelector(sel)?.innerText.includes(t)), RECAP, [local, demarrage, message, ...[ville, surface].filter(Boolean)]);
  for (const [champ, valeur] of Object.entries(contact)) await saisir(page, `${FORMULAIRE} input[name="${champ}"]`, valeur);
  if (accord) await cocherCase();
  if (refuse && (await estCochee(page, FORMULAIRE, await attendreCase(page, FORMULAIRE, refuse)))) throw new Error(`Accord pour « ${refuse} » coché sans geste de la personne`);
  await avantEnvoi();
  await cliquer(page, ENVOYER, { envoie: 'POST /api/projects' });
  await attendreTexte(page, ['L’équipe Wisal étudie votre projet', 'L’équipe Wisal lit votre demande']);
  return /WSL-\d{4}-[A-Z0-9]{6}/.exec(await page.evaluate(() => document.body.innerText))[0];
}
