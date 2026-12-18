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

// ------------------------------------------------------------------ TVA (prix TTC)

/** Taux de TVA marocains en points de base (0, 7, 10, 14, 20 %) ; 20 % par défaut. */
export const VAT_RATES_BP = [0, 700, 1000, 1400, 2000] as const;
export const DEFAULT_VAT_BP = 2000;

/** Part hors taxes d'un montant TTC, arrondie au centime. */
export const htFromTtc = (ttcCents: number, rateBp: number) => Math.round((ttcCents * 10_000) / (10_000 + rateBp));

export type VatRateRow = { rateBp: number; htCents: number; vatCents: number; ttcCents: number };
export type VatBreakdown = { rates: VatRateRow[]; totalHtCents: number; totalVatCents: number; totalTtcCents: number };

/**
 * Ventilation HT / TVA d'un document TTC (reçu, devis) par taux.
 * La remise (code promo) est répartie entre les taux au prorata des montants TTC (reste au taux le plus lourd) ;
 * les frais de livraison sont soumis au taux `shippingRateBp`. Le total TTC est exactement celui du document.
 */
export function vatBreakdown(lines: { lineTotalCents: number; vatRateBp?: number | null }[], discountCents = 0, shippingCents = 0, shippingRateBp = DEFAULT_VAT_BP): VatBreakdown {
  const groups = new Map<number, number>();
  for (const l of lines) {
    const r = l.vatRateBp ?? DEFAULT_VAT_BP;
    groups.set(r, (groups.get(r) ?? 0) + l.lineTotalCents);
  }
  const subtotal = [...groups.values()].reduce((s, v) => s + v, 0);
  const discount = Math.max(0, Math.min(discountCents, subtotal));
  if (discount > 0 && subtotal > 0) {
    const entries = [...groups.entries()].sort((a, b) => b[1] - a[1]);
    let allocated = 0;
    const shares = entries.map(([r, v]) => {
      const d = Math.floor((discount * v) / subtotal);
      allocated += d;
      return [r, d] as const;
    });
    shares[0] = [shares[0]![0], shares[0]![1] + (discount - allocated)];
    for (const [r, d] of shares) groups.set(r, groups.get(r)! - d);
  }
  if (shippingCents > 0) groups.set(shippingRateBp, (groups.get(shippingRateBp) ?? 0) + shippingCents);
  const rates = [...groups.entries()]
    .filter(([, ttc]) => ttc > 0)
    .sort((a, b) => b[0] - a[0])
    .map(([rateBp, ttcCents]) => {
      const htCents = htFromTtc(ttcCents, rateBp);
      return { rateBp, htCents, vatCents: ttcCents - htCents, ttcCents };
    });
  return {
    rates,
    totalHtCents: rates.reduce((s, r) => s + r.htCents, 0),
    totalVatCents: rates.reduce((s, r) => s + r.vatCents, 0),
    totalTtcCents: rates.reduce((s, r) => s + r.ttcCents, 0),
  };
}

/** « 20 % », « 7 % », « 5,5 % ». */
export const vatLabel = (bp: number) => `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(bp / 100)} %`;
