/**
 * Reçu de commande et devis en PDF (pdfkit : JavaScript pur, sans navigateur, maintenu).
 * Police Helvetica intégrée : couvre les accents français ; les mentions légales du vendeur viennent des paramètres.
 */
import PDFDocument from 'pdfkit';
import { vatBreakdown, vatLabel } from './supply.pricing.js';

const NAVY = '#02315F';
const BLUE = '#054A87';
const GREY = '#4A5D73';

export const mad = (cents: number) => `${new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;
const date = (d: Date) => new Intl.DateTimeFormat('fr-MA', { dateStyle: 'long', timeZone: 'Africa/Casablanca' }).format(d);

type Line = { productName: string; variantLabel: string; sku: string; unitPriceCents: number; qty: number; lineTotalCents: number; vatRateBp?: number | null };

export type PdfDoc = {
  kind: 'receipt' | 'quote';
  number: string;
  issuedAt: Date;
  validUntil?: Date;
  seller: { name: string; legalMentions: string; contactEmail: string; contactPhone: string };
  customer: { name: string; email: string; phone?: string; address?: string; city?: string };
  lines: Line[];
  subtotalCents: number;
  discountCents?: number;
  shippingCents?: number;
  totalCents: number;
  paymentLabel?: string;
  /** Taux de TVA des frais de livraison (points de base). */
  shippingVatRateBp?: number;
};

export function renderPdf(d: PdfDoc): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48, info: { Title: `${d.kind === 'quote' ? 'Devis' : 'Reçu'} ${d.number}`, Author: d.seller.name } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(20).text(d.seller.name, 48, 48);
    doc.fillColor(GREY).font('Helvetica').fontSize(9).text(d.seller.legalMentions, { width: 280 });
    if (d.seller.contactEmail || d.seller.contactPhone) doc.text([d.seller.contactEmail, d.seller.contactPhone].filter(Boolean).join(' · '));

    doc.fillColor(BLUE).font('Helvetica-Bold').fontSize(16).text(d.kind === 'quote' ? 'DEVIS' : 'REÇU DE COMMANDE', 350, 48, { width: 197, align: 'right' });
    doc.fillColor(NAVY).font('Helvetica').fontSize(10).text(`N° ${d.number}`, 350, 70, { width: 197, align: 'right' }).text(`Date : ${date(d.issuedAt)}`, { width: 197, align: 'right' });
    if (d.validUntil) doc.text(`Valable jusqu’au ${date(d.validUntil)}`, { width: 197, align: 'right' });

    let y = 150;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(NAVY).text('Client', 48, y);
    doc.font('Helvetica').fillColor('#0E2238').text([d.customer.name, d.customer.email, d.customer.phone, d.customer.address, d.customer.city].filter(Boolean).join('\n'), 48, y + 14, { width: 300 });

    y = 250;
    const cols = { name: 48, vat: 282, qty: 330, unit: 380, total: 470 };
    doc.rect(48, y, 499, 20).fill('#E6F0F8');
    doc.fillColor(NAVY).font('Helvetica-Bold').fontSize(9);
    doc
      .text('Désignation', cols.name + 6, y + 6)
      .text('TVA', cols.vat, y + 6, { width: 44, align: 'right' })
      .text('Qté', cols.qty, y + 6, { width: 40, align: 'right' })
      .text('P.U. TTC', cols.unit, y + 6, { width: 80, align: 'right' })
      .text('Total TTC', cols.total, y + 6, { width: 71, align: 'right' });
    y += 26;
    doc.font('Helvetica').fillColor('#0E2238');
    for (const l of d.lines) {
      if (y > 720) {
        doc.addPage();
        y = 48;
      }
      const label = `${l.productName} — ${l.variantLabel}\nRéf. ${l.sku}`;
      const h = Math.max(24, doc.heightOfString(label, { width: 225 }) + 6);
      doc.text(label, cols.name + 6, y, { width: 225 });
      doc.text(vatLabel(l.vatRateBp ?? 2000), cols.vat, y, { width: 44, align: 'right' });
      doc.text(String(l.qty), cols.qty, y, { width: 40, align: 'right' }).text(mad(l.unitPriceCents), cols.unit, y, { width: 80, align: 'right' }).text(mad(l.lineTotalCents), cols.total, y, { width: 71, align: 'right' });
      y += h;
      doc.moveTo(48, y - 3).lineTo(547, y - 3).strokeColor('#E2E8F0').stroke();
    }
    y += 8;
    const row = (label: string, value: string, bold = false) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fillColor(bold ? NAVY : '#0E2238').fontSize(bold ? 11 : 10);
      doc.text(label, 330, y, { width: 130, align: 'right' }).text(value, cols.total - 10, y, { width: 81, align: 'right' });
      y += bold ? 18 : 15;
    };
    if (y > 640) {
      doc.addPage();
      y = 48;
    }
    row('Sous-total TTC', mad(d.subtotalCents));
    if (d.discountCents) row('Remise', `- ${mad(d.discountCents)}`);
    if (d.shippingCents !== undefined) row('Livraison', d.shippingCents ? mad(d.shippingCents) : 'Offerte');
    // Ventilation HT / TVA par taux (prix TTC) : obligatoire sur les factures et reçus au Maroc
    const vat = vatBreakdown(d.lines, d.discountCents ?? 0, d.shippingCents ?? 0, d.shippingVatRateBp);
    row('Total HT', mad(vat.totalHtCents));
    for (const r of vat.rates) row(`TVA ${vatLabel(r.rateBp)}${vat.rates.length > 1 ? ` (base ${mad(r.htCents)})` : ''}`, mad(r.vatCents));
    row(d.kind === 'quote' ? 'Total TTC estimé (hors livraison)' : 'Total TTC', mad(d.totalCents), true);
    if (d.paymentLabel) {
      y += 6;
      doc.font('Helvetica').fontSize(9).fillColor(GREY).text(`Paiement : ${d.paymentLabel}`, 48, y);
    }
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(GREY)
      .text(d.kind === 'quote' ? 'Devis établi à partir des prix en vigueur ; les frais de livraison sont calculés à la commande selon la ville.' : 'Document généré par Wisal.ma. Conservez-le avec votre numéro de commande.', 48, 780, { width: 499, align: 'center' });
    doc.end();
  });
}
