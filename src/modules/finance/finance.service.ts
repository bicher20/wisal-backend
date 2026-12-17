/**
 * Calculs Finance. Tous les montants sont indicatifs : ils ne constituent pas une offre de crédit.
 */
export type Row = { month: number; payment: number; interest: number; principal: number; remaining: number };

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Mensualité constante (annuité) : P·r / (1 − (1+r)^−n), avec valeur résiduelle éventuelle (leasing). */
export function monthlyPayment(principal: number, annualRate: number, months: number, residual = 0): number {
  const r = annualRate / 100 / 12;
  if (r === 0) return (principal - residual) / months;
  const f = Math.pow(1 + r, months);
  return ((principal - residual / f) * r) / (1 - 1 / f);
}

export function simulate(input: { type: 'credit' | 'leasing'; amount: number; durationMonths: number; annualRate: number; downPayment: number; residualPercent: number }) {
  const financed = input.amount - input.downPayment;
  const residual = input.type === 'leasing' ? (financed * input.residualPercent) / 100 : 0;
  const payment = monthlyPayment(financed, input.annualRate, input.durationMonths, residual);
  const r = input.annualRate / 100 / 12;
  const schedule: Row[] = [];
  let remaining = financed;
  for (let m = 1; m <= input.durationMonths; m++) {
    const interest = remaining * r;
    const principal = payment - interest;
    remaining = Math.max(0, remaining - principal);
    schedule.push({ month: m, payment: round2(payment), interest: round2(interest), principal: round2(principal), remaining: round2(m === input.durationMonths ? residual : remaining) });
  }
  const totalPaid = payment * input.durationMonths + residual;
  return {
    financed: round2(financed),
    monthlyPayment: round2(payment),
    residualValue: round2(residual),
    totalCost: round2(totalPaid - financed),
    totalPaid: round2(totalPaid),
    annualRate: input.annualRate,
    schedule,
  };
}

/** Capacité d'emprunt approximative : mensualité max = revenus × taux d'endettement max − charges. */
export function capacity(input: { monthlyIncome: number; monthlyCharges: number; durationMonths: number; annualRate: number; maxDebtRatio: number }) {
  const maxPayment = Math.max(0, input.monthlyIncome * input.maxDebtRatio - input.monthlyCharges);
  const r = input.annualRate / 100 / 12;
  const principal = r === 0 ? maxPayment * input.durationMonths : (maxPayment * (1 - Math.pow(1 + r, -input.durationMonths))) / r;
  return { maxMonthlyPayment: Math.round(maxPayment), maxLoan: Math.floor(principal / 1000) * 1000, maxDebtRatio: input.maxDebtRatio, annualRate: input.annualRate };
}
