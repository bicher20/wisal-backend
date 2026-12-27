/**
 * Ce que le public peut croire (27/12/2026) : seule règle pour dire qu'un contenu est un exemple, et s'il peut porter une preuve de
 * confiance (« vérifié », « contrôlé », « sponsorisé »). Toute réponse publique passe par ici : un exemple n'en porte jamais.
 */
import { sql, type SQL } from 'drizzle-orm';

/** Contenu d'exemple en SQL : marqué lui-même, ou publié par un compte ou une structure d'exemple. */
// rien-en-dur: condition SQL, jamais affichée
const compte = (colonne: string) => `exists (select 1 from users ex_u where ex_u.id = ${colonne} and ex_u.is_example)`;
// rien-en-dur: condition SQL, jamais affichée
const structure = (colonne: string) => `exists (select 1 from organizations ex_o where ex_o.id = ${colonne} and ex_o.is_example)`;
const regle = (...conditions: string[]) => (): SQL<boolean> => sql.raw(`(${conditions.join(' or ')})`) as SQL<boolean>;

export const EXEMPLE = {
  listing: regle('listings.is_example', compte('listings.owner_id'), structure('listings.organization_id')),
  product: regle('products.is_example', compte('products.seller_id')),
  course: regle('academy_courses.is_example', structure('academy_courses.organization_id'), compte('academy_courses.created_by_id')),
  pro: regle('pro_profiles.is_example', structure('pro_profiles.organization_id')),
  lab: regle('lab_profiles.is_example', structure('lab_profiles.organization_id')),
  organization: regle('organizations.is_example'),
  lead: regle('leads.is_example', compte('leads.requester_id')),
} as const;

/** Preuve de confiance montrée au public : la vérification existe, et le contenu n'est pas un exemple. */
export const preuve = (exemple: boolean, verifie: boolean | null | undefined): boolean => verifie === true && !exemple;

/** La même règle en SQL (filtre « vérifiés seulement », ordre des annuaires). */
export const structureVerifiee = (exemple: SQL<boolean>): SQL<boolean> => sql<boolean>`(organizations.verification_status = 'approved' and not ${exemple})`;

/**
 * Étiquette publique d'une mise en avant. « Sponsorisé » : payée en ligne, ou saisie comme payée par l'équipe (virement) ; jamais
 * pour un exemple, ni si sa commande n'est pas payée. Sinon « Sélection Wisal », que le site n'écrit pas sur un exemple.
 */
export const miseEnAvantPublique = (exemple: boolean, kind: 'sponsored' | 'editorial', impayee: boolean): 'sponsored' | 'editorial' => (kind === 'sponsored' && !exemple && !impayee ? 'sponsored' : 'editorial');
