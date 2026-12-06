// Score de descoberta, não uma promessa de viralização.
const valid = n => n !== null && n !== undefined && n !== "" && Number.isFinite(Number(n)) && Number(n) >= 0;
const cap = n => Math.max(0, Math.min(1, n));
export function scoreOffer(o, previous) {
  const signals = [];
  const add = (name, weight, value) => signals.push({name, weight, value: cap(value)});
  if (valid(o.sales)) add("volume_vendas", 30, Math.log10(1 + Number(o.sales)) / 5);
  if (valid(o.sales) && previous && valid(previous.sales)) {
    const hours = (Date.parse(o.observed_at) - Date.parse(previous.observed_at)) / 3600000;
    if (hours >= 0.25 && Number(o.sales) >= Number(previous.sales)) {
      add("crescimento_vendas", 25, Math.log10(1 + (Number(o.sales)-Number(previous.sales))/hours*24)/3);
    }
  }
  if (valid(o.discount)) add("desconto_informado", 20, Number(o.discount)/60);
  if (valid(o.rating)) add("avaliacao", 10, Number(o.rating)/5);
  if (valid(o.commission)) add("comissao", 10, Number(o.commission)/0.2);
  const weight = signals.reduce((s,x)=>s+x.weight,0);
  const score = weight ? Math.round(100 * signals.reduce((s,x)=>s+x.weight*x.value,0)/weight) : null;
  return {score, evidence_weight: weight, signals, trend_measured: signals.some(s=>s.name==="crescimento_vendas")};
}
