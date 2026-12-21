/**
 * Pied de page des e-mails (admin-14) : textes par défaut, modifiables dans l'admin (dictionnaire, groupe « E-mails »,
 * clés `email.pied.*`). Fichier SANS IMPORT : lu par le registre du dictionnaire au chargement.
 * La marque « Wisal.ma » et les liens restent fixes ; tout le texte autour est éditable.
 */
export const EMAIL_FOOTER_DEFAULTS = {
  raison_equipe: 'Vous recevez cet e-mail en tant que membre de l’équipe Wisal.ma.',
  raison_inscription: 'Vous recevez cet e-mail car vous êtes inscrit(e) à ce type de messages sur Wisal.ma.',
  raison_action: 'Vous recevez cet e-mail suite à une action liée à votre compte ou à votre demande sur Wisal.ma.',
  preferences: 'Préférences de notification',
  preferences_equipe: 'Régler les notifications de l’équipe',
  desinscription: 'Se désinscrire',
  slogan: 'L’écosystème dentaire au Maroc',
  /** {societe} : ligne légale de l'éditeur, construite depuis Paramètres › Société et contact (ICE et IF si renseignés). */
  editeur: 'Édité par {societe}',
};

/** Éditeur utilisé quand les réglages sont illisibles (aperçus hors base, panne) : jamais de « {societe} » affiché. */
export const EMAIL_PUBLISHER_FALLBACK = 'ALL MEDICAL SARL AU, Meknès';

/** Textes du pied avec la variable {societe} remplie. */
export const withPublisher = (t: EmailFooterTexts, societe: string): EmailFooterTexts => ({ ...t, editeur: t.editeur.split('{societe}').join(societe) });

/** Pied par défaut, prêt à afficher. */
export const footerFallback = (): EmailFooterTexts => withPublisher(EMAIL_FOOTER_DEFAULTS, EMAIL_PUBLISHER_FALLBACK);

export type EmailFooterTexts = typeof EMAIL_FOOTER_DEFAULTS;

export const EMAIL_FOOTER_LABELS: Record<keyof EmailFooterTexts, string> = {
  raison_equipe: 'Pied des e-mails : raison de l’envoi (équipe Wisal)',
  raison_inscription: 'Pied des e-mails : raison de l’envoi (lettres et relances auxquelles on est inscrit)',
  raison_action: 'Pied des e-mails : raison de l’envoi (e-mail lié à une action ou une demande)',
  preferences: 'Pied des e-mails : lien « préférences de notification » (utilisateurs)',
  preferences_equipe: 'Pied des e-mails : lien « régler les notifications » (équipe)',
  desinscription: 'Pied des e-mails : lien de désinscription',
  slogan: 'Pied des e-mails : slogan après la marque',
  editeur: 'Pied des e-mails : ligne de l’éditeur ({societe} = raison sociale, forme, capital, RC, ICE/IF s’ils sont renseignés, siège : Paramètres › Société et contact)',
};
