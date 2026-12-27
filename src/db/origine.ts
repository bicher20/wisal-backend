import { pgEnum } from 'drizzle-orm/pg-core';

/**
 * Origine d'une image de catalogue (27/12/2026). Seules `photo` et `partenaire` sont de vraies photos : le site ne montre et ne
 * compte que celles-là (règle : src/modules/uploads/origine.ts).
 * photo : prise par l'annonceur ou l'équipe · partenaire : fournie par le vendeur ou le fabricant · capture : capture d'écran du
 * produit · document : plan, brochure, devis · illustration : dessin, rendu ou image d'ambiance.
 */
export const photoOrigine = pgEnum('photo_origine', ['photo', 'partenaire', 'capture', 'document', 'illustration']);
