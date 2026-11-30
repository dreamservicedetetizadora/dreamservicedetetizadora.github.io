// FAES digital no celular — versão simplificada (Prompt 3b).
// O escritório já preenche, ao lançar a OS, tudo o que se sabe antes do serviço (cliente, avaliação, local,
// pragas, parecer, produtos com diluição e quantidade previstas). O responsável pela avaliação prévia e a
// assinatura dele vêm do cadastro do escritório. O técnico faz só 3 telas:
//   1. Cheguei (na tela da OS)
//   2. Execução: confirma ou corrige produtos (quantidade, diluição, concentração, observações), fotos, observação
//   3. Assinaturas e Saí: assina como controlador, o cliente assina → FAES travada + Saí registrado
// Tudo funciona sem internet. Ao travar, a FAES e os arquivos entram na fila de envio.
import * as db from './db.js';
import { canonico, sha256Texto, sha256Bytes, hashDoPapel } from './hash.js';
import { comprimirFoto, escolherFoto, pedirAssinatura } from './midia.js';
import { recalcular, UNIDADES_DOSE, UNIDADES_CALDA } from './calculo.js';
import { gerarPdfFaes, gerarPdfComprovante, nomeArquivoPdf, mensagemCliente, preencherTextoCaixa, maisSeisMeses, resumoReservatorios } from './pdf.js';

const FUSO = 'America/Sao_Paulo';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) ? s.split('-').reverse().join('/') : (s || '');
const fmtDataHora = iso => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));
const fmtNum = v => String(v ?? '').replace('.', ',');

export const RAMOS = { condominio: 'Condomínio', residencia: 'Residência', industria: 'Indústria', hospital: 'Hospital', escola: 'Escola', orgao_publico: 'Órgão público', comercio: 'Comércio', outro: 'Outro' };
export const TIPOS = { proposta_tecnica: 'Proposta técnica', monitoramento: 'Monitoramento' };
const MOMENTOS = { antes: 'Antes', durante: 'Durante', depois: 'Depois', outro: 'Outro' };

// ---------------------------------------------------------------------------
// Numeração (bloco reservado por aparelho e por usuário)

export async function dispositivoId() {
  let id = await db.kvLer('dispositivo_id');
  if (!id) { id = uuid(); await db.kvGravar('dispositivo_id', id); }
  return id;
}
const chaveNumeracao = usuarioId => 'numeracao:' + usuarioId;

export async function numerosRestantes(usuarioId) {
  const n = await db.kvLer(chaveNumeracao(usuarioId)) || { faixas: [] };
  return n.faixas.reduce((t, f) => t + (f.fim - f.inicio + 1), 0);
}

/** Com internet: se sobrarem menos de 10 números, reserva mais um bloco. */
export async function garantirNumeros(chamarApi, sessao, minimo = 0) {
  if (minimo > 0) { // virada da numeração: blocos antigos deixam de valer
    const k = chaveNumeracao(sessao.usuario.id);
    const atual = await db.kvLer(k) || { faixas: [] };
    const validas = atual.faixas.filter(f => f.inicio >= minimo);
    if (validas.length !== atual.faixas.length) await db.kvGravar(k, { ...atual, faixas: validas });
  }
  if ((await numerosRestantes(sessao.usuario.id)) >= 10) return;
  const r = await chamarApi('faes.reservar_numeros', { dispositivo_id: await dispositivoId() }, sessao.token);
  if (!r.ok) throw Object.assign(new Error(r.erro.mensagem), { codigo: r.erro.codigo });
  const chave = chaveNumeracao(sessao.usuario.id);
  const n = await db.kvLer(chave) || { faixas: [] };
  n.faixas.push({ inicio: r.dados.inicio, fim: r.dados.fim });
  await db.kvGravar(chave, n);
}

/** Usa o próximo número reservado. Grava ANTES de usar: no pior caso sobra um número sem uso, nunca repete. */
async function usarNumero(usuarioId) {
  const chave = chaveNumeracao(usuarioId);
  const n = await db.kvLer(chave) || { faixas: [] };
  n.faixas = n.faixas.filter(f => f.inicio <= f.fim).sort((a, b) => a.inicio - b.inicio);
  if (!n.faixas.length) return null;
  const numero = n.faixas[0].inicio;
  n.faixas[0].inicio++;
  await db.kvGravar(chave, n);
  return numero;
}

// ---------------------------------------------------------------------------
// Dados da FAES

export async function faesDaOs(osId) {
  const todas = (await db.faesListar()).filter(f => f.os_id === osId);
  return todas.sort((a, b) => b.criada_em.localeCompare(a.criada_em))[0] || null;
}

/** Rascunho da versão antiga (8 etapas): é descartado (só existiam rascunhos de teste). */
export async function descartarRascunhoAntigo(f) {
  if (!f || f.status !== 'rascunho' || f.versao === '2') return f;
  for (const x of f.fotos || []) await db.arquivoApagar(x.arquivo_id);
  if (f.mapeamento) await db.arquivoApagar(f.mapeamento.id);
  for (const a of Object.values(f.assinaturas || {})) if (a && a.arquivo_id) await db.arquivoApagar(a.arquivo_id);
  await db.faesApagar(f.id);
  return null;
}

function enderecoCompleto(l = {}) {
  const linha = [[l.endereco, l.numero].filter(Boolean).join(', '), l.complemento, l.bairro].filter(Boolean).join(' — ');
  return linha + (l.cep ? ' — CEP ' + l.cep : '');
}

/** O que impede o técnico de gerar a FAES desta OS (falta do escritório). */
export function bloqueiosDaOs(os, apoio) {
  const b = [];
  if (!os.faes_previa) b.push('A OS foi lançada antes da FAES simplificada: peça ao escritório para completar a OS.');
  else if ((os.faes_pendencias || []).length) b.push('O escritório ainda não completou a OS. Falta: ' + os.faes_pendencias.join(', ') + '.');
  const jardim = os.faes_previa && os.faes_previa.tipo_documento === 'comprovante_jardim';
  if (!apoio || !apoio.avaliador) b.push('Toque em Atualizar com internet para baixar os dados do documento.');
  else if (!jardim && !apoio.avaliador.assinatura_hash) b.push('O escritório ainda não cadastrou a assinatura do responsável pela avaliação prévia (Configurações do painel).');
  return b;
}

function novoProduto(prod = {}, previsto = {}) {
  return recalcular({
    produto_id: prod.id || previsto.produto_id || '', produto_nome: prod.nome || previsto.produto_nome || '',
    ingrediente_ativo: prod.ingrediente_ativo || '', grupo_quimico: prod.grupo_quimico || '',
    praga_alvo: previsto.praga_alvo ?? prod.praga_alvo ?? '', prazo_assistencia_dias: previsto.prazo_assistencia_dias || '',
    modo: previsto.modo || 'diluido', dose_produto: previsto.dose_produto || '', dose_unidade: previsto.dose_unidade || 'ml',
    volume_calda: previsto.volume_calda || '', calda_unidade: previsto.calda_unidade || 'L', diluente: previsto.diluente || 'água',
    concentracao_produto: previsto.concentracao_produto || prod.concentracao || '', concentracao_uso: previsto.concentracao_uso || '',
    observacoes: previsto.observacoes || '',
    quantidade_prevista: previsto.quantidade_prevista || '', quantidade: previsto.quantidade_prevista || '',
    unidade_medida: previsto.unidade_medida || prod.unidade_medida || '',
    previsto: !!previsto.produto_id, confirmado: false, usado: true
  });
}

export async function iniciarFaes(app, os) {
  const u = app.estado.sessao.usuario;
  const apoio = app.estado.apoio || {};
  const p = os.faes_previa || {};
  if (p.tipo_documento === 'comprovante_jardim') return iniciarComprovante(app, os);
  const c = os.cliente || {}, l = os.local || {};
  const modelo = (apoio.modelos_parecer || []).find(m => m.id === p.parecer_modelo_id);
  const catalogo = Object.fromEntries((apoio.produtos || []).map(x => [x.id, x]));
  const av = apoio.avaliador || {};
  const f = {
    versao: '2', id: uuid(), os_id: os.id, usuario_id: u.id, numero: '', numero_formatado: '',
    dispositivo_id: await dispositivoId(), status: 'rascunho', tela: 'execucao', criada_em: new Date().toISOString(),
    dados: {
      cliente: {
        nome: c.nome || '', ramo_atividade: c.ramo_atividade || '', ramo_atividade_outro: c.ramo_atividade_outro || '',
        endereco: enderecoCompleto(l), municipio: [l.municipio, l.uf].filter(Boolean).join('/'),
        telefone: p.contato_telefone || l.telefone_local || c.telefone || '', contato_nome: p.contato_nome || l.responsavel_local || c.contato_nome || ''
      },
      tipo_avaliacao: p.tipo_avaliacao || '', data_avaliacao: p.data_avaliacao || '',
      area_interna_descricao: p.area_interna_descricao || '', area_interna_m2: p.area_interna_m2 || '',
      area_externa_descricao: p.area_externa_descricao || '', area_externa_m2: p.area_externa_m2 || '', areas_vicinais: p.areas_vicinais || '',
      pragas: [...(p.pragas || [])], pragas_previstas: [...(p.pragas || [])], pragas_outros: p.pragas_outros || '', outras_especies: p.outras_especies || '',
      avaliador: { nome: av.nome || '', funcao: av.funcao || '', assinatura_hash: av.assinatura_hash || '' },
      parecer: { modelo_id: p.parecer_modelo_id || '', texto: p.parecer_texto || '', texto_modelo: modelo ? modelo.texto : '' },
      produtos: (p.produtos_previstos || []).map(x => novoProduto(catalogo[x.produto_id], x)),
      mapeamento_iscas: p.mapeamento_iscas || '',
      croqui_cadastro: l.croqui_hash ? { id: l.croqui_arquivo_id, hash: l.croqui_hash, atualizado_em: l.croqui_atualizado_em } : null,
      data_execucao: hoje(), controlador: { nome: u.nome || '' }, observacao_tecnico: '', cliente_nome_legivel: '',
      // cuidados antes/durante/depois em vigor quando a FAES começou (o cliente declara que recebeu)
      cuidados_cliente: (apoio.textos && apoio.textos.cuidados_cliente) || ''
    },
    fotos: [], mapeamento: null, assinaturas: {}
  };
  if (p.tipo_documento === 'faes_caixa') prepararCaixa(f, p, apoio);
  await db.faesGravar(f);
  return f;
}

const s = v => String(v ?? '').trim();
const mesmaLista = (a, b) => [...a].sort().join('|') === [...b].sort().join('|');

/** Conteúdo oficial (o que é assinado, travado e enviado). Só textos, sempre na mesma forma. */
function montarConteudo(f) {
  if (ehJardim(f)) return montarComprovante(f);
  const c = montarConteudoPragas(f);
  return ehCaixa(f) ? completarCaixa(f, c) : c;
}

function montarConteudoPragas(f) {
  const d = f.dados;
  const parecerAlterado = !d.parecer.modelo_id || s(d.parecer.texto) !== s(d.parecer.texto_modelo);
  const mapa = d.mapeamento_iscas !== 'sim' ? null
    : f.mapeamento ? { origem: 'local', id: f.mapeamento.id, hash: f.mapeamento.hash }
      : d.croqui_cadastro ? { origem: 'cadastro', id: d.croqui_cadastro.id, hash: d.croqui_cadastro.hash } : null;
  return {
    versao: '2', id: f.id, numero: f.numero, numero_formatado: f.numero_formatado, ordem_servico_id: f.os_id, dispositivo_id: f.dispositivo_id,
    cliente: { nome: s(d.cliente.nome), ramo_atividade: s(d.cliente.ramo_atividade), ramo_atividade_outro: s(d.cliente.ramo_atividade_outro),
      endereco: s(d.cliente.endereco), municipio: s(d.cliente.municipio), telefone: s(d.cliente.telefone), contato_nome: s(d.cliente.contato_nome) },
    tipo_avaliacao: s(d.tipo_avaliacao), data_avaliacao: s(d.data_avaliacao),
    area_interna_descricao: s(d.area_interna_descricao), area_interna_m2: s(d.area_interna_m2).replace(',', '.'),
    area_externa_descricao: s(d.area_externa_descricao), area_externa_m2: s(d.area_externa_m2).replace(',', '.'),
    areas_vicinais: s(d.areas_vicinais),
    pragas: d.pragas.map(s), pragas_outros: s(d.pragas_outros), outras_especies: s(d.outras_especies),
    pragas_alteradas_no_local: mesmaLista(d.pragas, d.pragas_previstas) ? 'nao' : 'sim',
    avaliador: { nome: s(d.avaliador.nome), funcao: s(d.avaliador.funcao), assinatura_hash: s(d.avaliador.assinatura_hash) },
    parecer: { modelo_id: s(d.parecer.modelo_id), texto: s(d.parecer.texto), alterado: parecerAlterado ? 'sim' : 'nao' },
    produtos: d.produtos.filter(p => p.usado).map(p => ({
      produto_id: s(p.produto_id), produto_nome: s(p.produto_nome), ingrediente_ativo: s(p.ingrediente_ativo), grupo_quimico: s(p.grupo_quimico),
      praga_alvo: s(p.praga_alvo), prazo_assistencia_dias: s(p.prazo_assistencia_dias),
      modo: p.modo === 'pronto_uso' ? 'pronto_uso' : 'diluido',
      dose_produto: p.modo === 'pronto_uso' ? '' : s(p.dose_produto).replace(',', '.'), dose_unidade: p.modo === 'pronto_uso' ? '' : s(p.dose_unidade),
      volume_calda: p.modo === 'pronto_uso' ? '' : s(p.volume_calda).replace(',', '.'), calda_unidade: p.modo === 'pronto_uso' ? '' : s(p.calda_unidade),
      diluente: p.modo === 'pronto_uso' ? '' : s(p.diluente),
      concentracao_produto: s(p.concentracao_produto), concentracao_uso: s(p.concentracao_uso), concentracao_calculada: p.concentracao_calculada === 'sim' ? 'sim' : 'nao',
      observacoes: s(p.observacoes), observacoes_diluicao: s(p.observacoes_diluicao),
      quantidade_prevista: s(p.quantidade_prevista).replace(',', '.'), quantidade: s(p.quantidade).replace(',', '.'), unidade_medida: s(p.unidade_medida)
    })),
    mapeamento_iscas: s(d.mapeamento_iscas), mapeamento_arquivo: mapa,
    data_execucao: s(d.data_execucao), controlador: { nome: s(d.controlador.nome) },
    observacao_tecnico: s(d.observacao_tecnico),
    cuidados_cliente: s(d.cuidados_cliente),
    fotos: f.fotos.map(x => ({ id: x.id, momento: x.momento, legenda: s(x.legenda), tirada_em: x.tirada_em, latitude: s(x.latitude), longitude: s(x.longitude), hash: x.hash })),
    assinaturas: ['controlador'].filter(p => f.assinaturas[p]).map(p => {
      const a = f.assinaturas[p];
      return { papel: p, nome: a.nome, assinado_em: a.assinado_em, latitude: s(a.latitude), longitude: s(a.longitude), dispositivo: a.dispositivo, hash_arquivo: a.hash_arquivo, hash_conteudo: a.hash_conteudo };
    }),
    cliente_nome_legivel: s(d.cliente_nome_legivel)
  };
}

async function situacaoControlador(f) {
  const papel = papelExec(f);
  const a = f.assinaturas[papel];
  if (!a) return 'falta';
  return a.hash_conteudo === await hashDoPapel(montarConteudo(f), papel) ? 'ok' : 'refazer';
}

const numeroPositivo = v => Number(String(v ?? '').replace(',', '.')) > 0;

/** O que falta na tela de Execução. */
function problemasExecucao(f) {
  if (ehJardim(f)) return problemasJardim(f);
  if (ehCaixa(f)) return problemasCaixa(f);
  const d = f.dados, p = [];
  const usados = d.produtos.filter(x => x.usado);
  usados.forEach(it => {
    const n = it.produto_nome || 'produto sem nome';
    if (!it.produto_id) p.push('escolha o produto não previsto');
    if (!numeroPositivo(it.quantidade)) p.push(`${n}: quantidade utilizada`);
    if (!it.unidade_medida) p.push(`${n}: unidade`);
    if (it.modo !== 'pronto_uso' && (!numeroPositivo(it.dose_produto) || !numeroPositivo(it.volume_calda))) p.push(`${n}: diluição`);
    if (!s(it.concentracao_uso)) p.push(`${n}: concentração de uso`);
    if (!it.confirmado) p.push(`${n}: confirmar a quantidade`);
  });
  if (!d.pragas.length && !s(d.pragas_outros) && !s(d.outras_especies)) p.push('pragas-alvo');
  if (d.mapeamento_iscas === 'sim' && !f.mapeamento && !d.croqui_cadastro) p.push('foto do croqui do mapeamento de iscas');
  return p;
}

// ---------------------------------------------------------------------------
// Tela

let salvarTimer = null;
async function salvar(f) { f.atualizado_em = new Date().toISOString(); await db.faesGravar(f); }
function salvarDepois(f, indicador, depois) {
  clearTimeout(salvarTimer);
  if (indicador) indicador.textContent = 'Salvando…';
  salvarTimer = setTimeout(async () => {
    await salvar(f);
    if (indicador) indicador.textContent = 'Salvo no celular ✓';
    if (depois) depois();
  }, 350);
}

async function urlArquivo(id) {
  const a = id && await db.arquivoObter(id);
  return a ? URL.createObjectURL(a.blob) : '';
}

function passos(atual, f) {
  const nomes = ['Cheguei', 'Execução', 'Assinaturas e Saí'];
  return `<nav class="passos" aria-label="Passos da visita">${nomes.map((t, i) => {
    const n = i + 1;
    const feito = n === 1 || (n === 2 && f.tela === 'assinaturas') || f.status !== 'rascunho';
    return `<span class="passo ${n === atual ? 'atual' : ''} ${feito && n !== atual ? 'feito' : ''}"><b>${feito && n !== atual ? '✓' : n}</b>${t}</span>`;
  }).join('')}</nav>`;
}

function htmlProduto(it, i, apoio) {
  const unidades = apoio.unidades_medida || ['ml', 'L', 'g', 'kg', 'un'];
  const opt = (lista, v) => lista.map(u => `<option ${v === u ? 'selected' : ''}>${u}</option>`).join('');
  if (!it.usado) {
    return `<div class="item-produto nao-usado"><div class="linha-titulo"><span><s>${esc(it.produto_nome)}</s> — não usado</span>
      <button type="button" class="btn btn-pequeno btn-claro" data-usar="${i}">Usei sim</button></div></div>`;
  }
  const escolher = !it.produto_id ? `<label class="campo"><span>Produto *</span><select data-escolher-produto="${i}"><option value="">Escolha…</option>
    ${(apoio.produtos || []).map(p => `<option value="${esc(p.id)}">${esc(p.nome)}</option>`).join('')}</select></label>` : '';
  const diluicao = it.modo === 'pronto_uso' ? 'Pronto uso (sem diluição)'
    : (numeroPositivo(it.dose_produto) && numeroPositivo(it.volume_calda)
      ? `${fmtNum(it.dose_produto)} ${esc(it.dose_unidade)} em ${fmtNum(it.volume_calda)} ${esc(it.calda_unidade)} de ${esc(it.diluente || 'água')}` : '<span class="falta">falta informar</span>');
  return `<div class="item-produto ${it.confirmado ? 'confirmado' : ''}">
    <div class="linha-titulo"><strong>${esc(it.produto_nome || 'Produto não previsto')}</strong>${it.previsto ? '' : '<span class="etiqueta">não previsto</span>'}</div>
    ${escolher}
    <p class="suave">${esc([it.ingrediente_ativo, it.grupo_quimico].filter(Boolean).join(' · ') || 'Ingrediente/grupo: completar no cadastro do produto')}</p>
    <div class="prod-dados">
      <div><span>Diluição</span><strong>${diluicao}</strong></div>
      <div><span>Concentração de uso</span><strong>${it.concentracao_uso ? esc(it.concentracao_uso) : '<span class="falta">falta informar</span>'}</strong></div>
      ${it.observacoes ? `<div class="largo"><span>Observações</span><strong>${esc(it.observacoes)}</strong></div>` : ''}
      ${it.previsto ? `<div><span>Previsto</span><strong>${fmtNum(it.quantidade_prevista)} ${esc(it.unidade_medida)}</strong></div>` : ''}
    </div>
    <div class="duas-colunas">
      <label class="campo"><span>Quantidade utilizada *</span><input inputmode="decimal" data-qtd="${i}" value="${esc(fmtNum(it.quantidade))}"></label>
      <label class="campo"><span>Unidade *</span><select data-prod="${i}" data-chave="unidade_medida"><option value="">—</option>${opt(unidades, it.unidade_medida)}</select></label>
    </div>
    ${it.confirmado ? '<p class="confirmado-texto">✓ Quantidade confirmada</p>'
      : `<button type="button" class="btn btn-verde" data-confirmar="${i}">Confirmar ${it.quantidade ? fmtNum(it.quantidade) + ' ' + esc(it.unidade_medida) : ''}</button>`}
    <details ${it.produto_id && (!it.concentracao_uso || (it.modo !== 'pronto_uso' && !numeroPositivo(it.dose_produto))) ? 'open' : ''}>
      <summary>Corrigir diluição, concentração ou observações</summary>
      <div class="opcoes duas">
        <label class="opcao"><input type="radio" name="modo${i}" data-prod="${i}" data-chave="modo" value="diluido" ${it.modo !== 'pronto_uso' ? 'checked' : ''}> Diluído</label>
        <label class="opcao"><input type="radio" name="modo${i}" data-prod="${i}" data-chave="modo" value="pronto_uso" ${it.modo === 'pronto_uso' ? 'checked' : ''}> Pronto uso</label>
      </div>
      ${it.modo !== 'pronto_uso' ? `<div class="duas-colunas">
        <label class="campo"><span>Produto</span><input inputmode="decimal" data-prod="${i}" data-chave="dose_produto" value="${esc(fmtNum(it.dose_produto))}"></label>
        <label class="campo"><span>Unidade</span><select data-prod="${i}" data-chave="dose_unidade">${opt(UNIDADES_DOSE, it.dose_unidade)}</select></label>
        <label class="campo"><span>Em (calda)</span><input inputmode="decimal" data-prod="${i}" data-chave="volume_calda" value="${esc(fmtNum(it.volume_calda))}"></label>
        <label class="campo"><span>Unidade</span><select data-prod="${i}" data-chave="calda_unidade">${opt(UNIDADES_CALDA, it.calda_unidade)}</select></label>
      </div>
      <label class="campo"><span>Diluente</span><input data-prod="${i}" data-chave="diluente" value="${esc(it.diluente)}"></label>` : ''}
      <label class="campo"><span>Concentração de uso${it.concentracao_calculada === 'sim' ? ' (calculada)' : ''}</span>
        ${it.concentracao_calculada === 'sim' ? `<strong>${esc(it.concentracao_uso)}</strong> <small class="ajuda">Calculada: concentração do produto ${esc(it.concentracao_produto)} × diluição.</small>`
          : `<input data-prod="${i}" data-chave="concentracao_uso" value="${esc(it.concentracao_uso)}" placeholder="ex.: 0,0625%">
             <small class="ajuda">O cadastro deste produto não tem a concentração: digite a concentração de uso.</small>`}</label>
      <label class="campo"><span>Observações</span><textarea rows="2" data-prod="${i}" data-chave="observacoes">${esc(it.observacoes)}</textarea></label>
      <label class="campo"><span>Praga alvo</span><input data-prod="${i}" data-chave="praga_alvo" value="${esc(it.praga_alvo)}"></label>
      <button type="button" class="btn btn-pequeno btn-claro" data-nao-usei="${i}">Não usei este produto</button>
    </details>
  </div>`;
}

/** Desenha a FAES: tela 'execucao' ou 'assinaturas' (rascunho) ou leitura (travada). */
export async function telaFaes(app, faesId, tela) {
  const f = await db.faesObter(faesId);
  if (!f) return app.voltar();
  const apoio = app.estado.apoio || { produtos: [], pragas: [], textos: {}, unidades_medida: ['ml', 'L', 'g', 'kg', 'un'] };
  if (f.status !== 'rascunho') return telaFaesTravada(app, f, apoio);
  if (tela && tela !== f.tela) { f.tela = tela; await salvar(f); }
  return f.tela === 'assinaturas' ? telaAssinaturas(app, f, apoio) : telaExecucao(app, f, apoio);
}

async function telaExecucao(app, f, apoio) {
  const d = f.dados;
  const max = Number((apoio.textos && apoio.textos.fotos_max) || 8);
  const naoConfirmados = d.produtos.filter(x => x.usado && !x.confirmado && x.produto_id && numeroPositivo(x.quantidade));
  const grupos = { artropode: 'Artrópodes', roedor: 'Roedores', outras: 'Outras espécies' };
  const pragasFaes = (apoio.pragas || []).filter(p => p.mostrar_na_faes === 'sim');
  const caixa = p => `<label class="opcao"><input type="checkbox" data-praga="${esc(p.nome)}" ${d.pragas.includes(p.nome) ? 'checked' : ''}> ${esc(p.nome)}</label>`;
  const alteradas = !mesmaLista(d.pragas, d.pragas_previstas);

  app.$app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button">‹ OS</button>
      <h1>Execução</h1>
      <span class="salvo" id="salvo">Salvo no celular ✓</span>
    </header>
    ${passos(2, f)}
    ${!ehJardim(f) && !ehCaixa(f) ? `<section class="bloco faes-form">
      <h2>Produtos utilizados</h2>
      <p class="suave">Confira cada produto: confirme a quantidade prevista ou corrija com a quantidade que usou. Ela vai para a FAES e para o estoque.</p>
      ${naoConfirmados.length > 1 ? `<button type="button" class="btn btn-verde" data-confirmar-todos>Confirmar as ${naoConfirmados.length} quantidades previstas</button>` : ''}
      ${d.produtos.map((it, i) => htmlProduto(it, i, apoio)).join('') || '<p class="suave">Nenhum produto previsto nesta OS.</p>'}
      <button type="button" class="btn btn-claro" data-adicionar-produto>+ Produto não previsto</button>
    </section>
    <section class="bloco faes-form">
      <details ${alteradas ? 'open' : ''}><summary><strong>Pragas-alvo:</strong> ${esc([...d.pragas, d.pragas_outros, d.outras_especies].filter(Boolean).join(', ') || '—')}
        <span class="link">corrigir</span>${alteradas ? ' <span class="etiqueta pend">alteradas no local</span>' : ''}</summary>
        ${Object.entries(grupos).map(([g, t]) => `<h3>${t}</h3><div class="opcoes">${pragasFaes.filter(p => p.grupo === g).map(caixa).join('')}</div>`).join('')}
        <label class="campo"><span>Outros artrópodes</span><input data-campo="pragas_outros" value="${esc(d.pragas_outros)}"></label>
        <label class="campo"><span>Outras espécies de interesse à saúde</span><input data-campo="outras_especies" value="${esc(d.outras_especies)}"></label>
      </details>
    </section>
    ${d.mapeamento_iscas === 'sim' ? `<section class="bloco faes-form"><h2>Mapeamento de iscas</h2>
      ${f.mapeamento ? `<img class="miniatura" alt="Croqui novo" data-img="${esc(f.mapeamento.id)}"><p class="suave">Croqui novo fotografado hoje (vai no lugar do cadastrado).</p>
          ${d.croqui_cadastro ? '<button type="button" class="btn btn-pequeno btn-claro" data-usar-cadastro>Voltar a usar o croqui do cadastro</button>' : ''}`
        : d.croqui_cadastro ? `<p class="assinado ok">✓ Croqui do cadastro do endereço (de ${esc(fmtData(String(d.croqui_cadastro.atualizado_em || '').slice(0, 10)))}) vai na FAES.</p>`
          : '<p class="aviso-laranja">Este endereço não tem croqui cadastrado: fotografe o layout do mapeamento.</p>'}
      <button type="button" class="btn btn-claro" data-foto-mapa>${d.croqui_cadastro && !f.mapeamento ? 'O layout mudou? Fotografar croqui novo' : 'Fotografar croqui'}</button>
    </section>` : ''}` : htmlEspecifico(f, apoio)}
    <section class="bloco faes-form">
      <h2>Fotos</h2>
      <p class="suave">${f.fotos.length} de ${max}. São reduzidas no celular antes de enviar.${ehJardim(f) || ehCaixa(f) ? ' <b>Obrigatório: pelo menos 1 foto de antes e 1 de depois.</b>' : ''}</p>
      ${f.fotos.map((x, i) => `<div class="item-foto">
        <img class="miniatura" alt="Foto ${i + 1}" data-img="${esc(x.arquivo_id)}">
        <div class="item-foto-campos">
          <label class="campo"><span>Momento</span><select data-foto-momento="${i}">${Object.entries(MOMENTOS).map(([k, v]) => `<option value="${k}" ${x.momento === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="campo"><span>Legenda</span><input data-foto-legenda="${i}" value="${esc(x.legenda)}"></label>
          <button type="button" class="btn btn-pequeno btn-claro" data-remover-foto="${i}">Excluir foto</button>
        </div></div>`).join('')}
      ${f.fotos.length < max ? '<button type="button" class="btn btn-gigante" data-tirar-foto>Tirar foto</button>' : ''}
    </section>
    <section class="bloco faes-form">
      <label class="campo"><span>Observação (opcional)</span><textarea rows="3" data-campo="observacao_tecnico" placeholder="Algo que o escritório ou o cliente precisa saber">${esc(d.observacao_tecnico)}</textarea></label>
    </section>
    <div class="navegacao um"><button type="button" class="btn btn-gigante" data-ir-assinaturas>Ir para assinaturas ›</button></div>`;

  app.$app.querySelectorAll('img[data-img]').forEach(async img => { img.src = await urlArquivo(img.dataset.img); });
  const indicador = document.getElementById('salvo');
  // Sempre grava o que está pendente ANTES de redesenhar (senão a tela relê do celular um valor antigo)
  const salvarJa = async () => { clearTimeout(salvarTimer); await salvar(f); };
  const redesenhar = async () => { await salvarJa(); await telaFaes(app, f.id); };
  document.getElementById('btn-voltar').onclick = async () => { await salvarJa(); app.voltar(f.os_id); };

  app.$app.querySelectorAll('[data-campo]').forEach(el => el.addEventListener('input', () => { d[el.dataset.campo] = el.value; salvarDepois(f, indicador); }));

  // Produtos
  app.$app.querySelectorAll('[data-qtd]').forEach(el => el.addEventListener('input', () => {
    const it = d.produtos[Number(el.dataset.qtd)];
    it.quantidade = el.value.replace(',', '.');
    it.confirmado = numeroPositivo(it.quantidade); // corrigir = confirmar com o valor digitado
    salvarDepois(f, indicador);
  }));
  app.$app.querySelectorAll('[data-qtd]').forEach(el => el.addEventListener('change', redesenhar));
  app.$app.querySelectorAll('[data-prod]').forEach(el => {
    const ehTexto = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type !== 'radio');
    el.addEventListener(ehTexto ? 'input' : 'change', () => {
      const it = d.produtos[Number(el.dataset.prod)];
      it[el.dataset.chave] = el.value;
      recalcular(it);
      if (ehTexto) salvarDepois(f, indicador); else redesenhar();
    });
    if (ehTexto) el.addEventListener('change', redesenhar);
  });
  app.$app.querySelectorAll('[data-confirmar]').forEach(b => b.onclick = async () => {
    const it = d.produtos[Number(b.dataset.confirmar)];
    if (!numeroPositivo(it.quantidade) || !it.unidade_medida) { alert('Informe a quantidade utilizada e a unidade.'); return; }
    it.confirmado = true; await salvar(f); redesenhar();
  });
  const todos = app.$app.querySelector('[data-confirmar-todos]');
  if (todos) todos.onclick = async () => {
    if (!confirm('Confirmar que usou exatamente as quantidades previstas de todos os produtos?')) return;
    d.produtos.forEach(it => { if (it.usado && it.produto_id && numeroPositivo(it.quantidade) && it.unidade_medida) it.confirmado = true; });
    await salvar(f); redesenhar();
  };
  app.$app.querySelectorAll('[data-nao-usei]').forEach(b => b.onclick = async () => {
    const i = Number(b.dataset.naoUsei);
    if (!d.produtos[i].previsto) { d.produtos.splice(i, 1); }
    else if (confirm('Este produto não foi usado? Ele sai da FAES e do estoque.')) { d.produtos[i].usado = false; d.produtos[i].confirmado = false; }
    await salvar(f); redesenhar();
  });
  app.$app.querySelectorAll('[data-usar]').forEach(b => b.onclick = async () => { d.produtos[Number(b.dataset.usar)].usado = true; await salvar(f); redesenhar(); });
  const adicionar = app.$app.querySelector('[data-adicionar-produto]');
  if (adicionar) adicionar.onclick = async () => { d.produtos.push(novoProduto({}, {})); await salvar(f); redesenhar(); };
  app.$app.querySelectorAll('[data-escolher-produto]').forEach(sel => sel.addEventListener('change', async () => {
    const i = Number(sel.dataset.escolherProduto);
    const p = (apoio.produtos || []).find(x => x.id === sel.value);
    if (!p) return;
    d.produtos[i] = novoProduto(p, { praga_alvo: p.praga_alvo, unidade_medida: p.unidade_medida, prazo_assistencia_dias: (d.produtos.find(x => x.prazo_assistencia_dias) || {}).prazo_assistencia_dias });
    await salvar(f); redesenhar();
  }));

  // Pragas
  app.$app.querySelectorAll('[data-praga]').forEach(el => el.addEventListener('change', async () => {
    const nome = el.dataset.praga;
    d.pragas = el.checked ? [...new Set([...d.pragas, nome])] : d.pragas.filter(p => p !== nome);
    await salvar(f); redesenhar();
  }));

  // Fotos e croqui
  async function guardarFoto() {
    const arq = await escolherFoto();
    if (!arq) return null;
    indicador.textContent = 'Reduzindo a foto…';
    const blob = await comprimirFoto(arq);
    const id = uuid();
    const hash = await sha256Bytes(blob);
    await db.arquivoGravar({ id, faes_id: f.id, blob, hash, tipo: 'foto' });
    return { id, hash };
  }
  const tirar = app.$app.querySelector('[data-tirar-foto]');
  if (tirar) tirar.onclick = async () => {
    try {
      const salvo = await guardarFoto();
      if (!salvo) return;
      const loc = await app.pegarLocalizacao(5000);
      const momento = f.fotos.length === 0 ? 'antes' : (f.fotos[f.fotos.length - 1].momento || 'durante');
      f.fotos.push({ id: salvo.id, arquivo_id: salvo.id, hash: salvo.hash, momento, legenda: '', tirada_em: new Date().toISOString(),
        latitude: loc ? String(loc.latitude) : '', longitude: loc ? String(loc.longitude) : '' });
      await salvar(f); redesenhar();
    } catch (e) { app.avisar('Erro na foto: ' + e.message); }
  };
  const fotoMapa = app.$app.querySelector('[data-foto-mapa]');
  if (fotoMapa) fotoMapa.onclick = async () => {
    try {
      const salvo = await guardarFoto();
      if (!salvo) return;
      if (f.mapeamento) await db.arquivoApagar(f.mapeamento.id);
      f.mapeamento = { id: salvo.id, hash: salvo.hash };
      await salvar(f); redesenhar();
    } catch (e) { app.avisar('Erro na foto: ' + e.message); }
  };
  const usarCad = app.$app.querySelector('[data-usar-cadastro]');
  if (usarCad) usarCad.onclick = async () => { await db.arquivoApagar(f.mapeamento.id); f.mapeamento = null; await salvar(f); redesenhar(); };
  app.$app.querySelectorAll('[data-foto-momento]').forEach(sel => sel.addEventListener('change', () => { f.fotos[Number(sel.dataset.fotoMomento)].momento = sel.value; salvarDepois(f, indicador); }));
  app.$app.querySelectorAll('[data-foto-legenda]').forEach(inp => inp.addEventListener('input', () => { f.fotos[Number(inp.dataset.fotoLegenda)].legenda = inp.value; salvarDepois(f, indicador); }));
  app.$app.querySelectorAll('[data-remover-foto]').forEach(b => b.onclick = async () => {
    if (!confirm('Excluir esta foto?')) return;
    const [x] = f.fotos.splice(Number(b.dataset.removerFoto), 1);
    await db.arquivoApagar(x.arquivo_id);
    await salvar(f); redesenhar();
  });

  ligarEspecifico(app, f, apoio, indicador, redesenhar);

  app.$app.querySelector('[data-ir-assinaturas]').onclick = async () => {
    clearTimeout(salvarTimer); await salvar(f);
    const pend = problemasExecucao(f);
    if (pend.length) { alert('Antes das assinaturas, falta:\n\n• ' + pend.join('\n• ')); return; }
    await telaFaes(app, f.id, 'assinaturas'); window.scrollTo(0, 0);
  };
}

async function telaAssinaturas(app, f, apoio) {
  const d = f.dados;
  const pend = problemasExecucao(f);
  if (pend.length) return telaFaes(app, f.id, 'execucao');
  const sit = await situacaoControlador(f);
  const c = montarConteudo(f);
  app.$app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button">‹ OS</button>
      <h1>Assinaturas e Saí</h1>
    </header>
    ${passos(3, f)}
    <section class="bloco">
      <h2>Resumo para o cliente</h2>
      <div class="rev-linha"><span>Cliente</span><strong>${esc(c.cliente.nome)}</strong></div>
      <div class="rev-linha"><span>Data de execução</span><strong>${esc(fmtData(c.data_execucao))}</strong></div>
      ${htmlResumo(c)}
      <div class="rev-linha"><span>Fotos</span><strong>${c.fotos.length}</strong></div>
      ${c.observacao_tecnico ? `<div class="rev-texto"><span>Observação do técnico</span><p>${esc(c.observacao_tecnico)}</p></div>` : ''}
      <details class="faes-completa"><summary>Ver documento completo</summary>${await htmlRevisao(c, apoio)}</details>
      <button type="button" class="btn btn-pequeno btn-claro" data-voltar-execucao>‹ Corrigir a execução</button>
    </section>
    <section class="bloco bloco-assinar">
      <h2>${ehJardim(f) ? 'Funcionário executor' : 'Controlador de pragas'}</h2>
      <p>${esc(nomeExecutor(f))}</p>
      ${sit === 'ok' ? `<div class="assinado ok">✓ Assinado em ${esc(fmtDataHora(f.assinaturas[papelExec(f)].assinado_em))}
          <button type="button" class="btn btn-pequeno btn-claro" data-assinar>Assinar de novo</button></div>`
        : `${sit === 'refazer' ? '<div class="erro">Os dados mudaram depois da sua assinatura. Assine de novo.</div>' : ''}
          <button type="button" class="btn btn-gigante" data-assinar>Assinar como ${ehJardim(f) ? 'executor' : 'controlador'}</button>`}
      <h2>Cliente</h2>
      <p class="declaracao">${esc(ehJardim(f) ? d.declaracao : ((apoio.textos && apoio.textos.declaracao_cliente) || ''))}</p>
      <button type="button" class="btn btn-verde btn-gigante" data-finalizar ${sit === 'ok' ? '' : 'disabled'}>Cliente: assinar e gerar ${ehJardim(f) ? 'comprovante' : 'FAES'}</button>
      <p class="suave">${sit === 'ok' ? 'Depois da assinatura do cliente o documento fica travado e a saída é registrada.' : 'Primeiro o ' + (ehJardim(f) ? 'executor' : 'controlador') + ' assina.'}</p>
    </section>`;

  document.getElementById('btn-voltar').onclick = () => app.voltar(f.os_id);
  app.$app.querySelector('[data-voltar-execucao]').onclick = async () => { await telaFaes(app, f.id, 'execucao'); window.scrollTo(0, 0); };
  app.$app.querySelector('[data-assinar]').onclick = async () => {
    if (!f.numero && !(await atribuirNumero(app, f, apoio))) return;
    const jardim = ehJardim(f);
    const r = await pedirAssinatura({ titulo: `Assinatura do ${jardim ? 'funcionário executor' : 'controlador de pragas'} — ${nomeDoc(f)} nº ${f.numero_formatado}`, nome: nomeExecutor(f) });
    if (!r) return;
    if (jardim) d.executor.nome = r.nome; else d.controlador.nome = r.nome;
    await registrarAssinatura(app, f, papelExec(f), r);
    telaFaes(app, f.id);
  };
  const fin = app.$app.querySelector('[data-finalizar]');
  if (fin) fin.onclick = () => finalizar(app, f, apoio);
}

async function registrarAssinatura(app, f, papel, r) {
  const loc = await app.pegarLocalizacao(8000);
  const idArq = uuid();
  const hashArquivo = await sha256Bytes(r.blob);
  await db.arquivoGravar({ id: idArq, faes_id: f.id, blob: r.blob, hash: hashArquivo, tipo: 'assinatura' });
  if (f.assinaturas[papel]) await db.arquivoApagar(f.assinaturas[papel].arquivo_id);
  f.assinaturas[papel] = {
    nome: r.nome, assinado_em: new Date().toISOString(), latitude: loc ? String(loc.latitude) : '', longitude: loc ? String(loc.longitude) : '',
    dispositivo: app.descricaoAparelho(), arquivo_id: idArq, hash_arquivo: hashArquivo, hash_conteudo: ''
  };
  // hash do conteúdo NO MOMENTO da assinatura (a regra do papel define o que entra)
  f.assinaturas[papel].hash_conteudo = await hashDoPapel(montarConteudo(f), papel);
  await salvar(f);
  app.avisar('Assinatura registrada.');
}

async function finalizar(app, f, apoio) {
  const pend = problemasExecucao(f);
  if (await situacaoControlador(f) !== 'ok') pend.push('assinatura do ' + (ehJardim(f) ? 'executor' : 'controlador'));
  if (pend.length) { alert('Ainda falta:\n\n• ' + pend.join('\n• ')); return; }

  const r = await pedirAssinatura({
    titulo: 'Assinatura do cliente', nome: f.dados.cliente_nome_legivel, rotuloNome: 'Nome legível do cliente',
    textoAcima: ehJardim(f) ? f.dados.declaracao : ((apoio.textos && apoio.textos.declaracao_cliente) || '')
  });
  if (!r) return;
  f.dados.cliente_nome_legivel = r.nome;

  const loc = await app.pegarLocalizacao(8000);
  const idArq = uuid();
  const hashArquivo = await sha256Bytes(r.blob);
  await db.arquivoGravar({ id: idArq, faes_id: f.id, blob: r.blob, hash: hashArquivo, tipo: 'assinatura' });
  const conteudo = montarConteudo(f);
  const hash = await sha256Texto(canonico(conteudo));
  f.assinaturas.cliente = {
    nome: r.nome, assinado_em: new Date().toISOString(), latitude: loc ? String(loc.latitude) : '', longitude: loc ? String(loc.longitude) : '',
    dispositivo: app.descricaoAparelho(), arquivo_id: idArq, hash_arquivo: hashArquivo, hash_conteudo: hash
  };
  f.status = 'travada';
  f.travada_em = new Date().toISOString();
  f.conteudo_final = conteudo;
  f.hash_final = hash;
  await salvar(f);

  // Fila: primeiro a FAES, depois cada arquivo (a ordem da fila é respeitada no envio)
  const ac = f.assinaturas.cliente;
  const doc = `${nomeDoc(f)} nº ${f.numero_formatado}`;
  await app.enfileirar(ehJardim(f) ? 'comprovante.enviar' : 'faes.enviar', {
    conteudo, hash_conteudo: hash,
    assinatura_cliente: { nome: ac.nome, assinado_em: ac.assinado_em, latitude: ac.latitude, longitude: ac.longitude, dispositivo: ac.dispositivo, hash_arquivo: ac.hash_arquivo }
  }, doc);
  for (const x of f.fotos) await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'foto', ref: x.id }, `Foto — ${doc}`, x.arquivo_id);
  if (conteudo.mapeamento_arquivo && conteudo.mapeamento_arquivo.origem === 'local') {
    await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'mapeamento', ref: f.mapeamento.id }, `Croqui da FAES nº ${f.numero_formatado}`, f.mapeamento.id);
  }
  for (const p of [papelExec(f), 'cliente']) {
    await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'assinatura', ref: p }, `Assinatura (${p}) — ${doc}`, f.assinaturas[p].arquivo_id);
  }
  await app.registrarSaidaAutomatica(f.os_id, loc);
  try { await gerarPdf(app, f, apoio); } catch (e) { console.warn('PDF:', e); app.avisar('Documento travado, mas o PDF não foi gerado: ' + e.message, 8000); }
  app.avisar(`${doc} ${ehJardim(f) ? 'gerado e travado' : 'gerada e travada'}. Saída registrada.`);
  await telaFaes(app, f.id);
  app.sincronizar();
}

// ---------------------------------------------------------------------------
// FAES completa (leitura) — mesma ordem do modelo oficial. Serve para as versões 1 e 2.

async function htmlRevisao(c, apoio) {
  if (c.tipo_documento === 'comprovante_jardim') return htmlRevisaoComprovante(c);
  const linha = (r, v) => `<div class="rev-linha"><span>${esc(r)}</span><strong>${esc(v || '—')}</strong></div>`;
  const texto = (r, v) => `<div class="rev-texto"><span>${esc(r)}</span><p>${esc(v || '—')}</p></div>`;
  const ramo = c.cliente.ramo_atividade === 'outro' ? 'Outro: ' + c.cliente.ramo_atividade_outro : RAMOS[c.cliente.ramo_atividade];
  const rt = apoio.rt;
  const m2 = v => v ? fmtNum(v) + ' m²' : '';
  return `
    <div class="revisao">
      <p class="rev-titulo">FICHA DE AVALIAÇÃO PARA EXECUÇÃO DO SERVIÇO — FAES${c.numero_formatado ? ' nº ' + esc(c.numero_formatado) : ' (número sai na assinatura)'}</p>
      <h3>1. Dados do cliente</h3>
      ${linha('Cliente', c.cliente.nome)}${linha('Ramo de atividade', ramo)}${linha('Endereço', c.cliente.endereco)}
      ${linha('Município', c.cliente.municipio)}${linha('Telefone de contato', c.cliente.telefone)}
      <h3>2. Tipo de avaliação</h3>
      ${linha('Tipo', TIPOS[c.tipo_avaliacao])}${linha('Data da avaliação', fmtData(c.data_avaliacao))}
      <h3>3. Caracterização do local</h3>
      ${c.tipo_documento === 'faes_caixa' ? htmlCaixaRevisao(c) : ''}
      ${texto('Área interna', c.area_interna_descricao)}${linha('Área interna', m2(c.area_interna_m2))}
      ${texto('Área externa', c.area_externa_descricao)}${linha('Área externa', m2(c.area_externa_m2))}
      ${texto('Áreas vicinais e entorno', c.areas_vicinais)}
      <h3>4. Vetores e pragas</h3>
      ${linha('Pragas', c.pragas.join(', '))}${c.pragas_outros ? linha('Outros artrópodes', c.pragas_outros) : ''}${c.outras_especies ? linha('Outras espécies', c.outras_especies) : ''}
      ${c.pragas_alteradas_no_local === 'sim' ? '<p class="suave">Pragas corrigidas pelo técnico no local.</p>' : ''}
      ${linha('Responsável pela avaliação prévia', c.avaliador.nome + (c.avaliador.funcao ? ' — Função: ' + c.avaliador.funcao : ''))}
      ${c.versao === '2' ? '<p class="suave">Assinatura cadastrada no escritório, aplicada automaticamente.</p>' : ''}
      <h3>5. Parecer do Responsável Técnico</h3>
      ${texto('Parecer', c.parecer.texto)}
      ${apoio.textos && apoio.textos.observacao_fixa ? `<p class="suave"><em>${esc(apoio.textos.observacao_fixa)}</em></p>` : ''}
      ${linha('Responsável Técnico', rt ? rt.nome + (rt.registro_conselho ? ' — ' + rt.registro_conselho : '') : 'não cadastrado')}
      ${linha('Aprovação do RT', c.parecer.alterado === 'nao' ? 'modelo aprovado' : 'aguardando aprovação no escritório')}
      <h3>6. Execução do serviço — produtos</h3>
      ${c.produtos.length ? c.produtos.map((p, i) => `<div class="rev-produto"><strong>${i + 1}. ${esc(p.produto_nome)}</strong>
        <span>${esc([p.ingrediente_ativo, p.grupo_quimico].filter(Boolean).join(' · ') || 'Ingrediente ativo / grupo químico: —')}</span>
        <span>Praga alvo: ${esc(p.praga_alvo || '—')} · Prazo de assistência: ${esc(p.prazo_assistencia_dias || '—')} dias</span>
        <span>Concentração de uso: <b>${esc(p.concentracao_uso || '—')}</b></span>
        <span>Observações (diluição): ${esc(p.observacoes_diluicao || '—')}</span>
        <span class="qtd">Quantidade utilizada: ${esc(fmtNum(p.quantidade))} ${esc(p.unidade_medida)}</span></div>`).join('') : '<p>Nenhum produto aplicado.</p>'}
      ${linha('Mapeamento de iscas', c.mapeamento_iscas === 'sim' ? (c.mapeamento_arquivo && c.mapeamento_arquivo.origem === 'cadastro' ? 'Sim (croqui do cadastro)' : 'Sim (croqui anexado)') : 'Não')}
      <h3>7. Comprovante de execução</h3>
      ${linha('Data de execução', fmtData(c.data_execucao))}${linha('Controlador de pragas', c.controlador.nome)}
      ${c.cliente_nome_legivel ? linha('Cliente (nome legível)', c.cliente_nome_legivel) : ''}
      ${c.cuidados_cliente ? `<h3>Cuidados antes, durante e depois do controle de pragas</h3>${c.cuidados_cliente.split('\n').filter(Boolean).map(l => `<p class="cuidado">${esc(l)}</p>`).join('')}` : ''}
      ${c.observacao_tecnico ? `<h3>Observações do técnico</h3>${texto('Observação', c.observacao_tecnico)}` : ''}
      ${linha('Fotos anexadas', String(c.fotos.length))}
    </div>`;
}

async function telaFaesTravada(app, f, apoio) {
  const pendentes = app.estado.fila.filter(i => (i.dados && (i.dados.faes_id === f.id || (i.dados.conteudo && i.dados.conteudo.id === f.id))));
  const comErro = pendentes.filter(i => i.situacao === 'erro');
  const c = f.conteudo_final;
  const nomes = { avaliador: 'Avaliador', controlador: 'Controlador', executor: 'Executor', cliente: 'Cliente' };
  const assin = Object.entries(nomes).filter(([p]) => f.assinaturas[p]).map(([p, t]) => [t, f.assinaturas[p]]);
  if (c.versao === '2') assin.unshift(['Avaliação prévia', { nome: c.avaliador.nome + ' (assinatura cadastrada)', assinado_em: '' }]);
  app.$app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button">‹ OS</button>
      <h1>${nomeDoc(f)} nº ${esc(f.numero_formatado)}</h1>
    </header>
    <div class="sinc ${comErro.length ? 'erro' : (pendentes.length ? 'pendente' : 'ok')}">
      <div class="estado"><strong>🔒 ${ehJardim(f) ? 'Comprovante travado (assinado' : 'FAES travada (assinada'} pelo cliente)</strong>
      <span class="suave">${comErro.length ? 'Envio com problema: ' + esc(comErro[0].erro) + ' — avise o escritório.'
        : (pendentes.length ? `${pendentes.length} item(ns) pendente(s) de envio (documento, fotos e assinaturas).` : 'Enviado ao escritório ✓')}</span></div>
    </div>
    <section class="bloco">${await htmlRevisao(c, apoio)}
      <h3>Registro de assinaturas eletrônicas</h3>
      ${assin.map(([t, a]) => `<div class="rev-linha"><span>${t}</span>
        <strong>${esc(a.nome)}${a.assinado_em ? ' — ' + esc(fmtDataHora(a.assinado_em)) : ''}${a.latitude ? ' — local registrado' : ''}</strong></div>`).join('')}
      <p class="hash">Código de integridade (SHA-256): ${esc(f.hash_final)}</p>
    </section>`;
  app.$app.querySelector('.sinc').insertAdjacentHTML('afterend', blocoPdf(f));
  document.getElementById('btn-voltar').onclick = () => app.voltar(f.os_id);
  app.$app.querySelectorAll('[data-gerar-pdf]').forEach(b => b.onclick = async () => {
    b.disabled = true; b.textContent = 'Gerando o PDF…';
    try { await gerarPdf(app, f, apoio); app.avisar('PDF gerado.'); app.sincronizar(); } catch (e) { alert('Não foi possível gerar o PDF: ' + e.message); }
    telaFaes(app, f.id);
  });
  app.$app.querySelectorAll('[data-compartilhar]').forEach(b => b.onclick = () => compartilharPdf(app, f, apoio, b.dataset.compartilhar));
  const abrir = app.$app.querySelector('[data-abrir-pdf]');
  if (abrir) abrir.onclick = async () => {
    const reg = await db.arquivoObter(f.pdf.id);
    if (reg) window.open(URL.createObjectURL(reg.blob), '_blank');
  };
}

// ---------------------------------------------------------------------------
// PDF (Prompt 4): gerado no celular logo depois da trava; vai para o escritório pela fila e pode ser enviado ao cliente.

let jsPdfCarregando = null;
function carregarJsPdf() {
  if (window.jspdf) return Promise.resolve(window.jspdf.jsPDF);
  if (!jsPdfCarregando) {
    jsPdfCarregando = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'vendor/jspdf.umd.min.js'; // guardado no celular pelo service worker: funciona sem internet
      s.onload = () => resolve(window.jspdf.jsPDF);
      s.onerror = () => { jsPdfCarregando = null; reject(new Error('Não foi possível carregar o gerador de PDF.')); };
      document.head.appendChild(s);
    });
  }
  return jsPdfCarregando;
}

function blobParaDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const l = new FileReader();
    l.onload = () => resolve(String(l.result));
    l.onerror = () => reject(l.error);
    l.readAsDataURL(blob);
  });
}
async function dataUrlDoArquivo(id) {
  const a = id && await db.arquivoObter(id);
  return a ? blobParaDataUrl(a.blob) : null;
}
const comoDataUrl = (b64, tipo = 'image/png') => (b64 ? (String(b64).startsWith('data:') ? b64 : `data:${tipo};base64,${b64}`) : null);

/** Gera o PDF da FAES travada, guarda no celular e põe na fila de envio ao escritório. */
export async function gerarPdf(app, f, apoio) {
  const jsPDF = await carregarJsPdf();
  const c = f.conteudo_final;
  const emissor = c.tipo_documento === 'comprovante_jardim' ? 'raizes' : 'dream';
  let logo = (apoio.emissores && apoio.emissores[emissor] && apoio.emissores[emissor].logo_data_url) || (emissor === 'dream' && apoio.empresa && apoio.empresa.logo_data_url) || null;
  if (!logo && emissor === 'dream') { try { logo = await blobParaDataUrl(await (await fetch('icones/icone-192.png')).blob()); } catch { logo = null; } }
  const croqui = c.mapeamento_iscas !== 'sim' || !c.mapeamento_arquivo ? null
    : c.mapeamento_arquivo.origem === 'local' ? await dataUrlDoArquivo(c.mapeamento_arquivo.id)
      : await dataUrlDoArquivo('croqui:' + c.mapeamento_arquivo.hash);
  const fotos = {};
  for (const x of f.fotos) fotos[x.id] = await dataUrlDoArquivo(x.arquivo_id);
  const imagens = {
    logo, croqui, fotos,
    avaliador: comoDataUrl(c.avaliador && apoio.avaliador && apoio.avaliador.assinatura_hash === c.avaliador.assinatura_hash ? apoio.avaliador.assinatura_png_base64 : null),
    // assinatura do RT: só chega ao celular quando o próprio RT autorizou (o PDF decide onde aplicar)
    rt: comoDataUrl(apoio.rt && apoio.rt.assinatura_png_base64),
    executor: await dataUrlDoArquivo(f.assinaturas.executor && f.assinaturas.executor.arquivo_id),
    controlador: await dataUrlDoArquivo(f.assinaturas.controlador && f.assinaturas.controlador.arquivo_id),
    cliente: await dataUrlDoArquivo(f.assinaturas.cliente && f.assinaturas.cliente.arquivo_id)
  };
  const buf = (emissor === 'raizes' ? gerarPdfComprovante : gerarPdfFaes)({ jsPDF, c, hash: f.hash_final, apoio, assinaturas: f.assinaturas, imagens });
  const blob = new Blob([buf], { type: 'application/pdf' });
  const id = 'pdf:' + f.id;
  const hash = await sha256Bytes(blob);
  await db.arquivoGravar({ id, faes_id: f.id, blob, hash, tipo: 'pdf' });
  f.pdf = { id, hash, nome: nomeArquivoPdf(c), gerado_em: new Date().toISOString(), croqui_incluido: !!croqui || c.mapeamento_iscas !== 'sim' };
  await salvar(f);
  // Se o PDF foi gerado de novo antes de ir para o escritório, o item da fila é atualizado com o hash novo
  const naFila = app.estado.fila.find(i => i.acao === 'faes.enviar_pdf' && i.dados.faes_id === f.id);
  if (naFila) await app.atualizarItemFila({ ...naFila, dados: { ...naFila.dados, hash, nome: f.pdf.nome }, situacao: 'pendente', erro: '' });
  else if (!f.pdf_enviado) await app.enfileirar('faes.enviar_pdf', { faes_id: f.id, nome: f.pdf.nome, hash }, `PDF — ${nomeDoc(f)} nº ${f.numero_formatado}`, id);
  return f;
}

function soDigitos(t) { return String(t || '').replace(/\D/g, ''); }

/** WhatsApp, e-mail ou outro app: usa a janela de compartilhar do celular (com o PDF anexado). */
async function compartilharPdf(app, f, apoio, canal) {
  const reg = await db.arquivoObter(f.pdf.id);
  if (!reg) { alert('PDF não encontrado no celular. Toque em "Gerar PDF de novo".'); return; }
  const c = f.conteudo_final;
  const arquivo = new File([reg.blob], f.pdf.nome, { type: 'application/pdf' });
  const jardim = c.tipo_documento === 'comprovante_jardim';
  const texto = mensagemCliente(apoio.textos && (jardim ? apoio.textos.jardim_mensagem_cliente : apoio.textos.mensagem_cliente), c);
  const titulo = `${jardim ? 'Comprovante' : 'FAES'} nº ${f.numero_formatado} — ${jardim ? 'Raízes Naturais' : 'Dream Service'}`;
  if (navigator.canShare && navigator.canShare({ files: [arquivo] })) {
    try {
      await navigator.share({ files: [arquivo], title: titulo, text: texto });
      f.compartilhada_em = new Date().toISOString(); await salvar(f);
      telaFaes(app, f.id);
    } catch (e) { if (e.name !== 'AbortError') alert('Não foi possível compartilhar: ' + e.message); }
    return;
  }
  // Aparelho sem compartilhamento de arquivo: baixa o PDF e abre o WhatsApp/e-mail com a mensagem (anexar o PDF baixado).
  const url = URL.createObjectURL(reg.blob);
  const a = document.createElement('a'); a.href = url; a.download = f.pdf.nome; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  if (canal === 'email') {
    location.href = `mailto:?subject=${encodeURIComponent(titulo)}&body=${encodeURIComponent(texto + '\n\n(Anexe o PDF que foi baixado: ' + f.pdf.nome + ')')}`;
  } else {
    let tel = soDigitos(c.cliente.telefone);
    if (tel.length === 10 || tel.length === 11) tel = '55' + tel;
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
    app.avisar('PDF baixado. No WhatsApp, anexe o arquivo ' + f.pdf.nome, 8000);
  }
}

function blocoPdf(f) {
  if (!f.pdf) return `<section class="bloco"><h3>PDF</h3>
    <p class="aviso-laranja">O PDF ainda não foi gerado neste celular.</p>
    <button type="button" class="btn btn-gigante" data-gerar-pdf>Gerar PDF</button></section>`;
  return `<section class="bloco"><h3>PDF</h3>
    <p class="suave">${esc(f.pdf.nome)} — gerado em ${esc(fmtDataHora(f.pdf.gerado_em))}${f.compartilhada_em ? ' · enviado ao cliente em ' + esc(fmtDataHora(f.compartilhada_em)) : ''}</p>
    ${f.pdf.croqui_incluido ? '' : '<p class="aviso-laranja">O croqui do cadastro não estava guardado neste celular. Toque em Atualizar com internet e depois em "Gerar PDF de novo".</p>'}
    <div class="acoes">
      <button type="button" class="btn btn-verde btn-gigante" data-compartilhar="whatsapp">Enviar ao cliente (WhatsApp)</button>
      <button type="button" class="btn btn-claro" data-compartilhar="email">Enviar por e-mail ou outro app</button>
      <button type="button" class="btn btn-claro" data-abrir-pdf>Abrir PDF</button>
      ${f.pdf_enviado ? '' : '<button type="button" class="btn btn-pequeno btn-claro" data-gerar-pdf>Gerar PDF de novo</button>'}
    </div></section>`;
}

// ---------------------------------------------------------------------------
// Tipos de documento (30/11/2026): FAES de caixa d'água/cisterna e comprovante de jardinagem (Raízes Naturais)

const ehJardim = f => f.tipo_documento === 'comprovante_jardim';
const ehCaixa = f => !!(f.dados && f.dados.tipo_documento === 'faes_caixa');
const papelExec = f => (ehJardim(f) ? 'executor' : 'controlador');
const nomeDoc = f => (ehJardim(f) ? 'Comprovante' : 'FAES');
const nomeExecutor = f => (ehJardim(f) ? f.dados.executor.nome : f.dados.controlador.nome);
const MATERIAIS = ['Polietileno', 'Fibra de vidro', 'Concreto', 'Fibrocimento', 'Metal/inox', 'Outro'];

/** Lista padrão de não conformidades (Configurações): "NÃO CONFORMIDADE → AÇÃO". */
function catalogoNc(apoio) {
  return String((apoio.textos && apoio.textos.caixa_nao_conformidades) || '').split('\n').map(l => l.trim()).filter(l => l.includes('→'))
    .map(l => { const i = l.indexOf('→'); return { titulo: l.slice(0, i).trim(), acao: l.slice(i + 1).trim() }; });
}

/** Numeração do comprovante de jardinagem: NNNN-AA, reinicia a cada ano (blocos reservados por aparelho). */
const chaveNumJardim = u => 'numeracao_jardim:' + u;
export async function garantirNumerosComprovante(chamarApi, sessao) {
  const ano = hoje().slice(0, 4);
  const k = chaveNumJardim(sessao.usuario.id);
  const n = await db.kvLer(k) || { faixas: [] };
  n.faixas = n.faixas.filter(x => x.ano === ano && x.inicio <= x.fim);
  if (n.faixas.reduce((t, x) => t + x.fim - x.inicio + 1, 0) >= 5) { await db.kvGravar(k, n); return; }
  const r = await chamarApi('comprovante.reservar_numeros', { dispositivo_id: await dispositivoId(), quantidade: 10 }, sessao.token);
  if (!r.ok) throw Object.assign(new Error(r.erro.mensagem), { codigo: r.erro.codigo });
  n.faixas.push({ inicio: r.dados.inicio, fim: r.dados.fim, ano: r.dados.ano });
  await db.kvGravar(k, n);
}
async function usarNumeroComprovante(usuarioId) {
  const ano = hoje().slice(0, 4);
  const k = chaveNumJardim(usuarioId);
  const n = await db.kvLer(k) || { faixas: [] };
  n.faixas = n.faixas.filter(x => x.ano === ano && x.inicio <= x.fim).sort((a, b) => a.inicio - b.inicio);
  if (!n.faixas.length) return null;
  const numero = n.faixas[0].inicio;
  n.faixas[0].inicio++;
  await db.kvGravar(k, n);
  return { numero, ano };
}

/** Número usado só na hora da assinatura (rascunho abandonado não gasta número). */
async function atribuirNumero(app, f, apoio) {
  const u = app.estado.sessao.usuario.id;
  if (ehJardim(f)) {
    const r = await usarNumeroComprovante(u);
    if (!r) { alert('Sem números de comprovante reservados neste celular. Conecte-se à internet uma vez e toque em Atualizar.'); return false; }
    f.numero = String(r.numero); f.ano = r.ano; f.numero_formatado = String(r.numero).padStart(4, '0') + '-' + r.ano.slice(2);
  } else {
    const numero = await usarNumero(u);
    if (!numero) { alert('Sem números de FAES reservados neste celular. Conecte-se à internet uma vez e toque em Atualizar.'); return false; }
    const digitos = Number((apoio.textos && apoio.textos.digitos) || 4);
    // formato NNNN-AA (ano da execução), ex.: 0451-26
    f.numero = String(numero); f.numero_formatado = String(numero).padStart(digitos, '0') + '-' + String(f.dados.data_execucao || hoje()).slice(2, 4);
  }
  await salvar(f);
  return true;
}

function prepararCaixa(f, p, apoio) {
  const d = f.dados;
  const cisterna = p.servico_reservatorio === 'cisterna';
  const T = apoio.textos || {};
  Object.assign(d, {
    tipo_documento: 'faes_caixa', servico_reservatorio: p.servico_reservatorio || 'caixa',
    reservatorios: (p.reservatorios || []).map(r => ({ ...r })),
    nao_conformidades: (p.nao_conformidades || []).map(n => ({ titulo: n.titulo, acao: n.acao })),
    nr33: { pet_numero: '', supervisor: p.nr33_supervisor || '', vigia: p.nr33_vigia || '' },
    // textos em vigor quando o serviço começou (ficam travados no documento)
    textos_modelo: {
      procedimento: (cisterna ? T.cisterna_procedimento : T.caixa_procedimento) || '', informativo: T.caixa_informativo_texto || '',
      garantia: T.caixa_garantia || '', sem_nao_conformidade: T.caixa_sem_nao_conformidade || ''
    },
    cuidados_cliente: String(T.cuidados_cliente || '').split('\n').filter(l => /CAIXAS? D'ÁGUA|INTOXICA/i.test(l)).join('\n'),
    mapeamento_iscas: 'nao'
  });
  // água sanitária: concentração e diluição fixas da OS (1 L para 1.000 L); a quantidade é informada pelo técnico
  d.produtos.forEach((it, i) => {
    const prev = (p.produtos_previstos || [])[i] || {};
    it.concentracao_uso = prev.concentracao_uso || '1 L para 1.000 L de água';
    it.observacoes_diluicao = prev.observacoes_diluicao || 'Uso de 1 L de água sanitária para cada 1.000 L de água retida no reservatório (cerca de 10 cm no fundo).';
    it.concentracao_calculada = 'nao'; it.quantidade = ''; it.confirmado = false;
    if (!['L', 'ml'].includes(it.unidade_medida)) it.unidade_medida = 'ml';
  });
}

function completarCaixa(f, c) {
  const d = f.dados;
  const proxima = maisSeisMeses(d.data_execucao);
  const res = d.reservatorios.map(r => ({ identificacao: s(r.identificacao), material: s(r.material), material_outro: s(r.material_outro),
    capacidade_l: s(r.capacidade_l).replace(',', '.'), quantidade: String(parseInt(r.quantidade, 10) || '') }));
  const ctx = { data: d.data_execucao, proxima, reservatorios: res, endereco: [d.cliente.endereco, d.cliente.municipio].filter(Boolean).join(' — ') };
  const T = d.textos_modelo || {};
  return Object.assign(c, {
    tipo_documento: 'faes_caixa', servico_reservatorio: d.servico_reservatorio, reservatorios: res,
    nao_conformidades: d.nao_conformidades.filter(n => s(n.titulo)).map(n => ({ titulo: s(n.titulo), acao: preencherTextoCaixa(s(n.acao), ctx) })),
    nr33: d.servico_reservatorio === 'cisterna' ? { pet_numero: s(d.nr33.pet_numero), supervisor: s(d.nr33.supervisor), vigia: s(d.nr33.vigia) } : null,
    proxima_limpeza: proxima,
    textos_documento: {
      memorial: preencherTextoCaixa(T.procedimento, ctx), informativo: s(T.informativo),
      garantia: preencherTextoCaixa(T.garantia, ctx), sem_nao_conformidade: s(T.sem_nao_conformidade)
    }
  });
}

async function iniciarComprovante(app, os) {
  const u = app.estado.sessao.usuario;
  const apoio = app.estado.apoio || {};
  const p = os.faes_previa || {};
  const c = os.cliente || {}, l = os.local || {};
  const f = {
    versao: '1', tipo_documento: 'comprovante_jardim', id: uuid(), os_id: os.id, usuario_id: u.id, numero: '', ano: '', numero_formatado: '',
    dispositivo_id: await dispositivoId(), status: 'rascunho', tela: 'execucao', criada_em: new Date().toISOString(),
    dados: {
      cliente: { nome: c.nome || '', endereco: enderecoCompleto(l), municipio: [l.municipio, l.uf].filter(Boolean).join('/'),
        telefone: p.contato_telefone || l.telefone_local || c.telefone || '', contato_nome: p.contato_nome || l.responsavel_local || c.contato_nome || '' },
      servicos: String(os.tipos_servico || '').split(';').map(x => x.trim()).filter(Boolean),
      descricao_servico: p.descricao_servico || '', area_total_m2: p.area_total_m2 || '',
      residuos_destino: p.residuos_destino || '', autorizacao_prefeitura: p.autorizacao_prefeitura || '',
      data_execucao: hoje(), chegada_em: os.chegada_em || '', executor: { nome: u.nome || '' }, observacao_tecnico: '',
      declaracao: (apoio.textos && apoio.textos.jardim_declaracao_cliente) || '', cliente_nome_legivel: '',
      pragas: [], pragas_previstas: [], produtos: []
    },
    fotos: [], assinaturas: {}
  };
  await db.faesGravar(f);
  return f;
}

function montarComprovante(f) {
  const d = f.dados;
  return {
    versao: '1', tipo_documento: 'comprovante_jardim', id: f.id, numero: f.numero, ano: f.ano, numero_formatado: f.numero_formatado,
    ordem_servico_id: f.os_id, dispositivo_id: f.dispositivo_id, emissor: 'raizes',
    cliente: { nome: s(d.cliente.nome), endereco: s(d.cliente.endereco), municipio: s(d.cliente.municipio), telefone: s(d.cliente.telefone), contato_nome: s(d.cliente.contato_nome) },
    servicos: d.servicos.map(s), descricao_servico: s(d.descricao_servico), area_total_m2: s(d.area_total_m2).replace(',', '.'),
    residuos_destino: s(d.residuos_destino), autorizacao_prefeitura: s(d.autorizacao_prefeitura),
    data_execucao: s(d.data_execucao), chegada_em: s(d.chegada_em), executor: { nome: s(d.executor.nome) }, observacao_tecnico: s(d.observacao_tecnico),
    declaracao: s(d.declaracao),
    fotos: f.fotos.map(x => ({ id: x.id, momento: x.momento, legenda: s(x.legenda), tirada_em: x.tirada_em, latitude: s(x.latitude), longitude: s(x.longitude), hash: x.hash })),
    assinaturas: ['executor'].filter(p => f.assinaturas[p]).map(p => {
      const a = f.assinaturas[p];
      return { papel: p, nome: a.nome, assinado_em: a.assinado_em, latitude: s(a.latitude), longitude: s(a.longitude), dispositivo: a.dispositivo, hash_arquivo: a.hash_arquivo, hash_conteudo: a.hash_conteudo };
    }),
    cliente_nome_legivel: s(d.cliente_nome_legivel)
  };
}

function problemasFotos(f) {
  const p = [];
  if (!f.fotos.some(x => x.momento === 'antes')) p.push('pelo menos 1 foto de antes');
  if (!f.fotos.some(x => x.momento === 'depois')) p.push('pelo menos 1 foto de depois (mude o "Momento" da foto)');
  return p;
}
function problemasCaixa(f) {
  const d = f.dados, p = [];
  if (!d.reservatorios.length) p.push('reservatórios');
  d.reservatorios.forEach((r, i) => {
    if (!numeroPositivo(r.capacidade_l) || !(parseInt(r.quantidade, 10) >= 1) || !r.material) p.push(`reservatório ${i + 1}: quantidade, material e capacidade`);
  });
  const usados = d.produtos.filter(x => x.usado);
  if (!usados.length) p.push('água sanitária utilizada');
  usados.forEach(it => { if (!numeroPositivo(it.quantidade) || !it.unidade_medida) p.push(`${it.produto_nome || 'água sanitária'}: quantidade utilizada (L ou mL)`); });
  if (d.servico_reservatorio === 'cisterna' && (!s(d.nr33.pet_numero) || !s(d.nr33.supervisor) || !s(d.nr33.vigia))) p.push('NR-33: nº da permissão de entrada, supervisor e vigia');
  return p.concat(problemasFotos(f));
}
function problemasJardim(f) {
  const d = f.dados, p = [];
  if (!d.servicos.length) p.push('serviço(s) executado(s)');
  if (!d.residuos_destino) p.push('destino dos resíduos verdes');
  return p.concat(problemasFotos(f));
}

/** Parte da tela de Execução que muda conforme o tipo de documento. */
function htmlEspecifico(f, apoio) {
  const d = f.dados;
  if (ehJardim(f)) {
    const lista = (apoio.servicos_jardim || []).length ? apoio.servicos_jardim : d.servicos;
    return `<section class="bloco faes-form">
      <h2>Serviço executado</h2>
      <div class="opcoes">${[...new Set([...lista, ...d.servicos])].map(sv => `<label class="opcao"><input type="checkbox" data-serv="${esc(sv)}" ${d.servicos.includes(sv) ? 'checked' : ''}> ${esc(sv)}</label>`).join('')}</div>
      ${d.descricao_servico ? `<p class="suave">Local / descrição: ${esc(d.descricao_servico)}${d.area_total_m2 ? ' · ' + esc(fmtNum(d.area_total_m2)) + ' m²' : ''}</p>` : ''}
      <label class="campo"><span>Destino dos resíduos verdes *</span><select data-residuo><option value="">Escolha…</option>
        ${(apoio.residuos_destinos || []).map(r => `<option ${d.residuos_destino === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
      <label class="campo"><span>Autorização da prefeitura nº (corte ou supressão de árvores, se houver)</span><input data-campo="autorizacao_prefeitura" value="${esc(d.autorizacao_prefeitura)}"></label>
    </section>`;
  }
  const cisterna = d.servico_reservatorio === 'cisterna';
  const cat = catalogoNc(apoio);
  const marcada = t => d.nao_conformidades.findIndex(n => n.cat === t || n.titulo === t);
  const extras = d.nao_conformidades.map((n, i) => ({ n, i })).filter(({ n }) => !cat.some(c => c.titulo === n.cat || c.titulo === n.titulo));
  const editor = i => `<label class="campo"><span>Não conformidade</span><textarea rows="2" data-nc-t="${i}">${esc(d.nao_conformidades[i].titulo)}</textarea></label>
      <label class="campo"><span>Ação corretiva</span><textarea rows="3" data-nc-a="${i}">${esc(d.nao_conformidades[i].acao)}</textarea></label>`;
  return `<section class="bloco faes-form">
      <h2>${cisterna ? 'Cisternas' : 'Caixas d\'água'}</h2>
      ${d.reservatorios.map((r, i) => `<div class="item-produto">
        <div class="linha-titulo"><strong>Reservatório ${i + 1}</strong><button type="button" class="btn btn-pequeno btn-claro" data-res-del="${i}">Remover</button></div>
        <label class="campo"><span>Identificação</span><input data-res="${i}" data-k="identificacao" value="${esc(r.identificacao)}" placeholder="ex.: Caixa 1 — cobertura"></label>
        <div class="duas-colunas">
          <label class="campo"><span>Material *</span><select data-res="${i}" data-k="material">${MATERIAIS.map(m => `<option ${r.material === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
          <label class="campo"><span>Quantidade *</span><input inputmode="numeric" data-res="${i}" data-k="quantidade" value="${esc(r.quantidade)}"></label>
        </div>
        <label class="campo"><span>Capacidade de cada uma (litros) *</span><input inputmode="decimal" data-res="${i}" data-k="capacidade_l" value="${esc(fmtNum(r.capacidade_l))}"></label>
      </div>`).join('')}
      <button type="button" class="btn btn-claro" data-res-add>+ Reservatório</button>
    </section>
    <section class="bloco faes-form">
      <h2>Água sanitária utilizada</h2>
      <p class="suave">Concentração de uso: <b>1 L para 1.000 L de água</b>, sobre a água retida no fundo (cerca de 10 cm), não sobre a capacidade. Informe a quantidade que usou: ela vai para a FAES e para o estoque.</p>
      ${d.produtos.filter(x => x.usado).map(it => { const i = d.produtos.indexOf(it); return `<div class="item-produto ${numeroPositivo(it.quantidade) ? 'confirmado' : ''}">
        <strong>${esc(it.produto_nome)}</strong>
        <div class="duas-colunas">
          <label class="campo"><span>Quantidade utilizada *</span><input inputmode="decimal" data-qtd-caixa="${i}" value="${esc(fmtNum(it.quantidade))}"></label>
          <label class="campo"><span>Unidade *</span><select data-un-caixa="${i}">${['ml', 'L'].map(u => `<option ${it.unidade_medida === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
        </div></div>`; }).join('') || '<p class="aviso-laranja">A OS não tem a água sanitária: avise o escritório.</p>'}
    </section>
    ${cisterna ? `<section class="bloco faes-form">
      <h2>NR-33 — espaço confinado</h2>
      <label class="campo"><span>Nº da permissão de entrada e trabalho (PET) *</span><input data-nr33="pet_numero" value="${esc(d.nr33.pet_numero)}"></label>
      <label class="campo"><span>Supervisor de entrada *</span><input data-nr33="supervisor" value="${esc(d.nr33.supervisor)}"></label>
      <label class="campo"><span>Vigia *</span><input data-nr33="vigia" value="${esc(d.nr33.vigia)}"></label>
    </section>` : ''}
    <section class="bloco faes-form">
      <h2>Não conformidades encontradas</h2>
      <p class="suave">Marque o que encontrou. O texto pode ser ajustado. Sem nenhuma marcada, o informativo diz que não houve não conformidades.</p>
      ${cat.map((c, ci) => { const i = marcada(c.titulo); return `<div class="nc ${i >= 0 ? 'marcada' : ''}">
        <label class="opcao"><input type="checkbox" data-nc-cat="${ci}" ${i >= 0 ? 'checked' : ''}> ${esc(c.titulo)}</label>
        ${i >= 0 ? editor(i) : ''}</div>`; }).join('')}
      ${extras.map(({ i }) => `<div class="nc marcada">${editor(i)}<button type="button" class="btn btn-pequeno btn-claro" data-nc-del="${i}">Remover</button></div>`).join('')}
      <button type="button" class="btn btn-claro" data-nc-add>+ Outra não conformidade</button>
    </section>`;
}

function ligarEspecifico(app, f, apoio, indicador, redesenhar) {
  const d = f.dados, $$ = sel => app.$app.querySelectorAll(sel);
  if (ehJardim(f)) {
    $$('[data-serv]').forEach(el => el.onchange = () => { d.servicos = [...app.$app.querySelectorAll('[data-serv]:checked')].map(x => x.dataset.serv); salvarDepois(f, indicador); });
    $$('[data-residuo]').forEach(el => el.onchange = () => { d.residuos_destino = el.value; salvarDepois(f, indicador); });
    return;
  }
  if (!ehCaixa(f)) return;
  $$('[data-res]').forEach(el => {
    const sel = el.tagName === 'SELECT';
    el.addEventListener(sel ? 'change' : 'input', () => {
      d.reservatorios[Number(el.dataset.res)][el.dataset.k] = el.inputMode === 'decimal' ? el.value.replace(',', '.') : el.value;
      salvarDepois(f, indicador);
    });
  });
  $$('[data-res-add]').forEach(b => b.onclick = () => { d.reservatorios.push({ identificacao: '', material: 'Polietileno', capacidade_l: '', quantidade: '1' }); redesenhar(); });
  $$('[data-res-del]').forEach(b => b.onclick = () => { if (confirm('Remover este reservatório?')) { d.reservatorios.splice(Number(b.dataset.resDel), 1); redesenhar(); } });
  $$('[data-qtd-caixa]').forEach(el => el.addEventListener('input', () => {
    const it = d.produtos[Number(el.dataset.qtdCaixa)]; it.quantidade = el.value.replace(',', '.'); it.confirmado = numeroPositivo(it.quantidade); salvarDepois(f, indicador);
  }));
  $$('[data-un-caixa]').forEach(el => el.onchange = () => { d.produtos[Number(el.dataset.unCaixa)].unidade_medida = el.value; salvarDepois(f, indicador); });
  $$('[data-nr33]').forEach(el => el.addEventListener('input', () => { d.nr33[el.dataset.nr33] = el.value; salvarDepois(f, indicador); }));
  const cat = catalogoNc(apoio);
  $$('[data-nc-cat]').forEach(el => el.onchange = () => {
    const c = cat[Number(el.dataset.ncCat)];
    if (el.checked) d.nao_conformidades.push({ titulo: c.titulo, acao: c.acao, cat: c.titulo });
    else d.nao_conformidades = d.nao_conformidades.filter(n => n.cat !== c.titulo && n.titulo !== c.titulo);
    redesenhar();
  });
  $$('[data-nc-t]').forEach(el => el.addEventListener('input', () => {
    const n = d.nao_conformidades[Number(el.dataset.ncT)];
    if (!n.cat) n.cat = n.titulo; // continua ligada ao item da lista mesmo com o texto alterado
    n.titulo = el.value; salvarDepois(f, indicador);
  }));
  $$('[data-nc-a]').forEach(el => el.addEventListener('input', () => { d.nao_conformidades[Number(el.dataset.ncA)].acao = el.value; salvarDepois(f, indicador); }));
  $$('[data-nc-add]').forEach(b => b.onclick = () => { d.nao_conformidades.push({ titulo: '', acao: '' }); redesenhar(); });
  $$('[data-nc-del]').forEach(b => b.onclick = () => { d.nao_conformidades.splice(Number(b.dataset.ncDel), 1); redesenhar(); });
}

/** Resumo para o cliente (tela 3). */
function htmlResumo(c) {
  if (c.tipo_documento === 'comprovante_jardim') {
    return `<div class="rev-linha"><span>Serviço(s)</span><strong>${esc(c.servicos.join(', '))}</strong></div>
      <div class="rev-linha"><span>Resíduos verdes</span><strong>${esc(c.residuos_destino)}</strong></div>
      ${c.autorizacao_prefeitura ? `<div class="rev-linha"><span>Autorização da prefeitura</span><strong>${esc(c.autorizacao_prefeitura)}</strong></div>` : ''}`;
  }
  const produtos = c.produtos.map(p => `<div class="rev-produto"><strong>${esc(p.produto_nome)}</strong>
    <span>${esc(p.observacoes_diluicao)}</span>
    <span>Concentração de uso: <b>${esc(p.concentracao_uso)}</b></span>
    <span class="qtd">Quantidade utilizada: ${esc(fmtNum(p.quantidade))} ${esc(p.unidade_medida)}</span></div>`).join('') || '<p>Nenhum produto aplicado.</p>';
  if (c.tipo_documento === 'faes_caixa') {
    return `<div class="rev-linha"><span>Reservatórios</span><strong>${esc(resumoReservatorios(c.reservatorios))}</strong></div>${produtos}
      <div class="rev-linha"><span>Não conformidades</span><strong>${c.nao_conformidades.length || 'nenhuma'}</strong></div>
      <div class="rev-linha"><span>Próxima limpeza</span><strong>${esc(fmtData(c.proxima_limpeza))}</strong></div>`;
  }
  return `<div class="rev-linha"><span>Pragas-alvo</span><strong>${esc([...c.pragas, c.pragas_outros, c.outras_especies].filter(Boolean).join(', '))}</strong></div>${produtos}`;
}

function htmlRevisaoComprovante(c) {
  const linha = (r, v) => `<div class="rev-linha"><span>${esc(r)}</span><strong>${esc(v || '—')}</strong></div>`;
  return `<div class="revisao">
    <p class="rev-titulo">COMPROVANTE DE SERVIÇO — JARDINAGEM${c.numero_formatado ? ' nº ' + esc(c.numero_formatado) : ' (número sai na assinatura)'} — Raízes Naturais</p>
    ${linha('Cliente', c.cliente.nome)}${linha('Endereço', c.cliente.endereco)}${linha('Município', c.cliente.municipio)}${linha('Telefone', c.cliente.telefone)}
    ${linha('Serviço(s)', c.servicos.join(', '))}${c.descricao_servico ? linha('Local / descrição', c.descricao_servico) : ''}
    ${c.area_total_m2 ? linha('Área', fmtNum(c.area_total_m2) + ' m²') : ''}${linha('Data de execução', fmtData(c.data_execucao))}
    ${linha('Destino dos resíduos verdes', c.residuos_destino)}${c.autorizacao_prefeitura ? linha('Autorização da prefeitura nº', c.autorizacao_prefeitura) : ''}
    ${linha('Funcionário executor', c.executor.nome)}${c.observacao_tecnico ? linha('Observação', c.observacao_tecnico) : ''}
    <p class="declaracao">${esc(c.declaracao)}</p>
    ${c.cliente_nome_legivel ? linha('Cliente (nome legível)', c.cliente_nome_legivel) : ''}
    ${linha('Fotos anexadas', String(c.fotos.length))}
  </div>`;
}

function htmlCaixaRevisao(c) {
  const linha = (r, v) => `<div class="rev-linha"><span>${esc(r)}</span><strong>${esc(v || '—')}</strong></div>`;
  return `${linha('Serviço', 'Limpeza e higienização de ' + (c.servico_reservatorio === 'cisterna' ? 'cisterna' : 'caixa d\'água'))}
    ${c.reservatorios.map((r, i) => linha('Reservatório ' + (i + 1), [r.identificacao, r.material, Number(r.capacidade_l).toLocaleString('pt-BR') + ' L', r.quantidade + ' unid.'].filter(Boolean).join(' · '))).join('')}
    ${c.nr33 ? linha('NR-33', `PET ${c.nr33.pet_numero} · supervisor ${c.nr33.supervisor} · vigia ${c.nr33.vigia}`) : ''}
    ${linha('Próxima limpeza', fmtData(c.proxima_limpeza))}
    <h3>Não conformidades</h3>${c.nao_conformidades.length ? c.nao_conformidades.map(n => `<p class="cuidado"><b>${esc(n.titulo)}</b> → ${esc(n.acao)}</p>`).join('') : `<p class="cuidado">${esc((c.textos_documento || {}).sem_nao_conformidade || '')}</p>`}`;
}
