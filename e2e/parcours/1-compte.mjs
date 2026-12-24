// Parcours 1 : inscription par code reçu par e-mail, déconnexion, connexion, déconnexion.
import { logMark, otpFor, SITE } from '../e2e-env.mjs';
import { adresse, motDePasse } from './donnees.mjs';
import { aller, attendreChemin, attendreEtat, attendreTexte, cliquer, saisir, saisirCode } from './navigateur.mjs';

export const nom = 'Compte : inscription par code, déconnexion, connexion';

async function deconnecter(page) {
  await cliquer(page, 'nav[aria-label="Mon espace"] ::-p-text(Se déconnecter)', { envoie: 'POST /api/auth/logout' });
  await attendreChemin(page, '/');
  // L'espace est vraiment fermé : il renvoie à la connexion
  await aller(page, `${SITE}/espace`);
  await attendreChemin(page, '/connexion');
}

export async function parcours({ navigateur, etape }) {
  const page = await navigateur.page();
  const email = adresse('inscription'), password = motDePasse();

  await aller(page, `${SITE}/inscription`);
  for (const [champ, valeur] of Object.entries({ firstName: 'Yasmine', lastName: 'Exemple', organizationName: 'Cabinet Exemple', email, phone: '0612345678', password })) await saisir(page, `input[name="${champ}"]`, valeur);
  let repere = logMark();
  await cliquer(page, 'form:has(input[name="firstName"]) button[type="submit"]', { envoie: 'POST /api/auth/register' });
  await attendreTexte(page, 'Dernière étape');
  etape('inscription envoyée');
  await saisirCode(page, await otpFor(email, { after: repere }));
  await attendreChemin(page, '/espace');
  await attendreTexte(page, 'Yasmine');
  etape('code accepté, espace ouvert');

  await deconnecter(page);
  etape('déconnexion');

  await aller(page, `${SITE}/connexion`);
  await saisir(page, 'input[name="email"]', email);
  await saisir(page, 'input[autocomplete="current-password"]', password);
  repere = logMark();
  await cliquer(page, 'form:has(input[name="email"]) button[type="submit"]', { envoie: 'POST /api/auth/login' });
  // Appareil déjà reconnu : l'espace s'ouvre ; sinon un second code est demandé
  await attendreEtat(page, 'espace ou demande de code', () => location.pathname === '/espace' || !!document.querySelector('input[autocomplete="one-time-code"]'));
  if (new URL(page.url()).pathname !== '/espace') await saisirCode(page, await otpFor(email, { after: repere }));
  await attendreChemin(page, '/espace');
  await attendreTexte(page, 'Yasmine');
  etape('connexion par mot de passe');

  await deconnecter(page);
  etape('seconde déconnexion');
}
