/**
 * Calculs de prix purs (sans base de données) : testables unitairement et identiques pour le panier, la commande et le devis.
 * Tous les montants sont des entiers en centimes de dirham.
 */

export type Tier = { minQty: number; unitPriceCents: number };

/** Prix unitaire pour une quantité : meilleur palier atteint, vente flash appliquée sur le prix de base, on garde le plus bas. */
export function unitPrice(basePriceCents: number, qty: number, tiers: Tier[], flashPercent: number | null): number {
  let best = basePriceCents;
  for (const t of tiers) if (qty >= t.minQty && t.unitPriceCents < best) best = t.unitPriceCents;
  if (flashPercent && flashPercent > 0) best = Math.min(best, Math.round((basePriceCents * (100 - flashPercent)) / 100));
  return Math.max(1, best);
}

export type PromoRule = { kind: 'percent' | 'fixed'; value: number; minSubtotalCents: number };

/** Remise d'un code promo, jamais supérieure au sous-total (la livraison n'est pas remisée). */
export function promoDiscount(subtotalCents: number, promo: PromoRule | null): number {
  if (!promo || subtotalCents < promo.minSubtotalCents) return 0;
  const d = promo.kind === 'percent' ? Math.floor((subtotalCents * Math.min(promo.value, 90)) / 100) : promo.value;
  return Math.max(0, Math.min(d, subtotalCents));
}

/** Frais de livraison : gratuits au-delà du seuil (calculé sur le sous-total après remise), sinon tarif de la ville. */
export function shippingFee(subtotalAfterDiscountCents: number, cityFeeCents: number, freeThresholdCents: number): number {
  if (freeThresholdCents > 0 && subtotalAfterDiscountCents >= freeThresholdCents) return 0;
  return cityFeeCents;
}

export function totals(lines: { unitPriceCents: number; qty: number }[], promo: PromoRule | null, cityFeeCents: number, freeThresholdCents: number) {
  const subtotalCents = lines.reduce((s, l) => s + l.unitPriceCents * l.qty, 0);
  const discountCents = promoDiscount(subtotalCents, promo);
  const shippingCents = shippingFee(subtotalCents - discountCents, cityFeeCents, freeThresholdCents);
  return { subtotalCents, discountCents, shippingCents, totalCents: subtotalCents - discountCents + shippingCents };
}

/** Normalisation des noms de ville pour la recherche du tarif (« Fès » = « fes » = « FES »). */
export const cityKey = (city: string) =>
  city
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
