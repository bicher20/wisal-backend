/**
 * Charte des e-mails Wisal.ma (docs/design/charte, décision du 18/12/2026 « gabarit e-mail commun »).
 * Couleurs mesurées sur le logo ; contrastes vérifiés AA (≥ 4,5:1 pour le texte courant) :
 * - texte #1F2E3D sur blanc : 13,9:1 · texte secondaire #4F5F70 sur blanc : 6,6:1 · lien #054A87 sur blanc : 9,0:1
 * - mode sombre : texte #E3EAF1 sur #142131 : 13,3:1 · secondaire #A9B8C7 : 8,0:1 · lien #8CC3F5 : 8,6:1
 * - bouton : blanc sur #054A87 9,0:1 (clair) ; blanc sur #1F6FB8 5,1:1 (sombre)
 */
export const EMAIL_COLORS = {
  navy: '#02315F',
  blue: '#054A87',
  /** Sarcelle : décoratif uniquement (liseré), jamais pour du texte. */
  teal: '#06A8A2',
  text: '#1F2E3D',
  muted: '#4F5F70',
  border: '#DCE4EC',
  page: '#F1F5F9',
  card: '#FFFFFF',
  codeBg: '#EEF4FA',
  codeBorder: '#C5D6E8',
  dark: {
    page: '#0B1520',
    card: '#142131',
    text: '#E3EAF1',
    heading: '#FFFFFF',
    muted: '#A9B8C7',
    link: '#8CC3F5',
    border: '#2A3B4E',
    button: '#1F6FB8',
    codeBg: '#1B2C40',
    codeBorder: '#35506E',
  },
} as const;

/** Lexend (police de la charte) quand le client la charge, sinon Arial/Helvetica (Outlook, Gmail web). */
export const FONT_STACK = "Lexend, 'Segoe UI', Arial, Helvetica, sans-serif";
export const FONT_STACK_ATTR = 'Lexend, Segoe UI, Arial, Helvetica, sans-serif';

export const EMAIL_IDENTITY = {
  brand: 'Wisal.ma',
  slogan: 'L’écosystème dentaire au Maroc',
  publisher: 'ALL MEDICAL SARL AU',
  city: 'Meknès',
} as const;

/** Largeur du gabarit (px) : standard des clients de messagerie, ramenée à 100 % sur mobile. */
export const EMAIL_WIDTH = 600;
