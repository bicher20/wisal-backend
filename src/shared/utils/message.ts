/**
 * Message à variables pour les erreurs métier (« rien en dur ») : `fmt('{n} photos maximum.', { n: 10 })`.
 * Le gabarit sert de clé dans le dictionnaire des messages (Contenus > Libellés et listes > Messages d'erreur) :
 * l'équipe peut le reformuler en gardant les variables ; le code ne change pas.
 */
export type MsgVars = Record<string, string | number>;

export class Msg {
  constructor(
    readonly template: string,
    readonly vars: MsgVars,
  ) {}
  toString(): string {
    return fillMsg(this.template, this.vars);
  }
}

export function fillMsg(template: string, vars: MsgVars): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** Gabarit littéral obligatoire (lu par scripts/errors-extract.ts pour tenir le dictionnaire à jour). */
export const fmt = (template: string, vars: MsgVars) => new Msg(template, vars);
