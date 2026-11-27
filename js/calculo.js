// Cálculo da concentração de uso e do texto de diluição de cada produto da FAES.
// Usado pelo painel do escritório (OS prevista) e pelo aplicativo do técnico (correção no local).
//
// Concentração de uso (% p/v ou p/p do ingrediente ativo depois de diluir):
//   concentração do produto (%) × quantidade do produto ÷ volume da calda (na mesma unidade)
//   Ex.: produto 25% (250 g/L), 25 ml em 10 L de água → 25 × 25 ÷ 10.000 = 0,0625%
// Produto de pronto uso (gel, isca, pó, bloco): concentração de uso = concentração do produto.

const num = v => {
  const n = Number(String(v ?? '').trim().replace(/\./g, (m, i, s) => (s.includes(',') ? '' : '.')).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};

/** "25%", "2,5 %", "250 g/L", "25 g/kg", "500 mg/kg" → percentual (número) ou NaN. */
export function percentualDoProduto(texto) {
  const s = String(texto || '').toLowerCase().replace(/\s+/g, ' ').trim();
  let m = s.match(/([\d.,]+)\s*%/);
  if (m) return num(m[1]);
  m = s.match(/([\d.,]+)\s*(g|mg)\s*\/\s*(l|kg)/);
  if (m) return num(m[1]) / (m[2] === 'mg' ? 10000 : 10);
  return NaN;
}

// Converte quantidade do produto e volume da calda para a mesma base (ml ou g)
const BASE = { ml: 1, g: 1, L: 1000, kg: 1000 };

/** Concentração de uso em % (número) ou NaN quando não dá para calcular. */
export function concentracaoUso(item) {
  const pct = percentualDoProduto(item.concentracao_produto);
  if (!(pct > 0)) return NaN;
  if (item.modo === 'pronto_uso') return pct;
  const dose = num(item.dose_produto) * (BASE[item.dose_unidade] || NaN);
  const calda = num(item.volume_calda) * (BASE[item.calda_unidade] || NaN);
  if (!(dose > 0) || !(calda > 0)) return NaN;
  return pct * dose / calda;
}

/** 0.0625 → "0,0625%" (até 4 algarismos significativos). */
export function formatarPercentual(p) {
  if (!Number.isFinite(p)) return '';
  const s = p >= 1 ? p.toFixed(2) : Number(p.toPrecision(3)).toString();
  return s.replace(/\.?0+$/, '').replace('.', ',') + '%';
}

const fmtNum = v => String(v ?? '').trim().replace('.', ',');

/** Texto da coluna "Observações (diluição)" da FAES. */
export function textoDiluicao(item) {
  const partes = [];
  if (item.modo === 'pronto_uso') partes.push('Produto de pronto uso (sem diluição)');
  else if (item.dose_produto && item.volume_calda) {
    partes.push(`Uso de ${fmtNum(item.dose_produto)} ${item.dose_unidade || ''} do produto em ${fmtNum(item.volume_calda)} ${item.calda_unidade || ''} de ${item.diluente || 'água'}`.replace(/\s+/g, ' '));
  }
  if (String(item.observacoes || '').trim()) partes.push(String(item.observacoes).trim());
  return partes.join('. ');
}

/** Preenche concentracao_uso (quando calculável) e observacoes_diluicao no item. */
export function recalcular(item) {
  const c = concentracaoUso(item);
  item.concentracao_calculada = Number.isFinite(c) ? 'sim' : 'nao';
  if (Number.isFinite(c)) item.concentracao_uso = formatarPercentual(c);
  item.observacoes_diluicao = textoDiluicao(item);
  return item;
}

export const UNIDADES_DOSE = ['ml', 'g'];
export const UNIDADES_CALDA = ['L', 'ml', 'kg', 'g'];
