/**
 * Lien signé d'accord (`/accords#…`) : il agit au nom du client. Le journal des e-mails n'en garde que la demande concernée, jamais le
 * jeton (U3) ; il est recalculé pour l'adresse de la demande à la reprise ou au renvoi (`retablirLiens`).
 */
const SIGNE = /\/accords#([A-Za-z0-9_-]+)\.[A-Za-z0-9_-]+/g;
export const LIEN_MASQUE = /\/accords#demande:([0-9a-f-]{36})/g;

function demandeDe(charge: string): string | null {
  try {
    const id = (JSON.parse(Buffer.from(charge, 'base64url').toString()) as { l?: unknown }).l;
    return typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

const masquer = (texte: string) =>
  texte.replace(SIGNE, (_m, charge: string) => {
    const id = demandeDe(charge);
    return id ? `/accords#demande:${id}` : '/accords';
  });

/** Objet : le lien n'y a pas sa place, le jeton disparaît sans pouvoir être rétabli (W2). */
export const masquerObjet = (objet: string) => objet.replace(SIGNE, '/accords');

type Contenu = { subject: string; html: string; text: string };
export const masquerLiens = <C extends Contenu>(c: C): C => ({ ...c, subject: masquerObjet(c.subject), html: masquer(c.html), text: masquer(c.text) });
