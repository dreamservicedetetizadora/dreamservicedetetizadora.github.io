// Código de integridade (SHA-256) da FAES.
// A MESMA regra existe no servidor (apps-script/src/Util.js canonico_ e Faes.js conteudoParaPapel_):
// se uma letra da FAES mudar depois da assinatura, o código muda e o servidor recusa.

/** JSON com as chaves em ordem alfabética (igual ao canonico_ do servidor). */
export function canonico(v) {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return '[' + v.map(canonico).join(',') + ']';
  if (typeof v === 'object') {
    return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonico(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

export async function sha256Texto(texto) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texto)));
}

export async function sha256Bytes(bufferOuBlob) {
  const buf = bufferOuBlob instanceof ArrayBuffer ? bufferOuBlob
    : (ArrayBuffer.isView(bufferOuBlob) ? bufferOuBlob : await bufferOuBlob.arrayBuffer());
  return hex(await crypto.subtle.digest('SHA-256', buf));
}

/** Campos das seções 1 a 4 (o que o avaliador assina). */
export const CAMPOS_SECOES_1_A_4 = ['id', 'numero', 'cliente', 'tipo_avaliacao', 'data_avaliacao',
  'area_interna_descricao', 'area_interna_m2', 'area_externa_descricao', 'area_externa_m2', 'areas_vicinais',
  'pragas', 'pragas_outros', 'outras_especies', 'avaliador'];

/** Parte do conteúdo que cada assinatura "prende". */
export function conteudoParaPapel(c, papel) {
  if (papel === 'avaliador') {
    const r = {};
    for (const k of CAMPOS_SECOES_1_A_4) if (Object.prototype.hasOwnProperty.call(c, k)) r[k] = c[k];
    return r;
  }
  if (papel === 'controlador' || papel === 'executor') { // executor = funcionário do comprovante de jardinagem
    const r = { ...c };
    delete r.assinaturas;
    delete r.cliente_nome_legivel;
    return r;
  }
  return c;
}

export const hashDoPapel = (c, papel) => sha256Texto(canonico(conteudoParaPapel(c, papel)));
