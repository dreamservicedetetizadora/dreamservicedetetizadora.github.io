// Painel do escritório (Prompt 3b) — precisa de internet.
// - Agenda: OS lançadas, com aviso do que falta para o técnico gerar a FAES.
// - Lançar / editar OS: tudo o que se sabe antes do serviço vai junto (dados da FAES).
//   "Copiar da última OS deste endereço" deixa os campos copiados em destaque até serem conferidos.
// - Configurações (admin): responsável pela avaliação prévia — nome, função e assinatura (uma vez só).
import { chamarApi, ErroRede } from './api.js';
import { pedirAssinatura } from './midia.js';
import { sha256Bytes } from './hash.js';
import { recalcular, UNIDADES_DOSE, UNIDADES_CALDA } from './calculo.js';

const FUSO = 'America/Sao_Paulo';
const $app = document.getElementById('app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hoje = (dias = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(Date.now() + dias * 86400000));
const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}/.test(s)) ? s.slice(0, 10).split('-').reverse().join('/') : (s || '');
const fmtNum = v => String(v ?? '').replace('.', ',');
const RAMOS = { condominio: 'Condomínio', residencia: 'Residência', industria: 'Indústria', hospital: 'Hospital', escola: 'Escola', orgao_publico: 'Órgão público', comercio: 'Comércio', outro: 'Outro' };
const TIPOS = { proposta_tecnica: 'Proposta técnica', monitoramento: 'Monitoramento' };
const STATUS = { agendada: 'Agendada', em_andamento: 'Em andamento', visita_concluida: 'Visita concluída', cancelada: 'Cancelada' };
const lerLocal = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch { return null; } };
const gravarLocal = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch { /* sem armazenamento */ } };

const estado = { sessao: lerLocal('painel_sessao'), apoio: null, clientes: [], locais: {}, ordens: [] };

let timerToast;
function avisar(msg, ms = 4000) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(timerToast); timerToast = setTimeout(() => { t.hidden = true; }, ms);
}

async function api(acao, dados = {}) {
  let r;
  try { r = await chamarApi(acao, dados, estado.sessao && estado.sessao.token, 90000); }
  catch (e) { throw new Error(e instanceof ErroRede ? 'Sem internet ou servidor fora do ar. Tente de novo.' : e.message); }
  if (!r.ok) {
    if (r.erro.codigo === 'NAO_AUTENTICADO') { gravarLocal('painel_sessao', null); estado.sessao = null; telaLogin('Sessão expirada. Entre de novo.'); }
    throw new Error(r.erro.mensagem);
  }
  return r.dados;
}

function blobParaBase64(blob) {
  return new Promise((resolve, reject) => {
    const l = new FileReader();
    l.onload = () => resolve(String(l.result).split(',')[1] || '');
    l.onerror = () => reject(l.error);
    l.readAsDataURL(blob);
  });
}

// ---------------------------------------------------------------------------
// Login e moldura

function telaLogin(msg = '') {
  $app.innerHTML = `<section class="login">
    <div class="marca"><img src="icones/icone-192.png" alt=""><h1>Painel do escritório</h1><p>Dream Service</p></div>
    ${msg ? `<div class="erro">${esc(msg)}</div>` : ''}
    <form id="f-login">
      <label class="campo"><span>Usuário</span><input name="usuario" autocomplete="username" autocapitalize="none" required></label>
      <label class="campo"><span>PIN (6 números)</span><input name="pin" class="pin" type="password" inputmode="numeric" maxlength="6" autocomplete="current-password" required></label>
      <button class="btn" type="submit">Entrar</button>
    </form></section>`;
  document.getElementById('f-login').onsubmit = async ev => {
    ev.preventDefault();
    const fd = new FormData(ev.target);
    const b = ev.target.querySelector('button'); b.disabled = true; b.textContent = 'Entrando…';
    try {
      const r = await chamarApi('login', { usuario: fd.get('usuario'), pin: fd.get('pin'), dispositivo: 'painel do escritório' });
      if (!r.ok) throw new Error(r.erro.mensagem);
      if (!['admin', 'escritorio', 'rt'].includes(r.dados.usuario.perfil)) throw new Error('Este usuário é de técnico: use o aplicativo do técnico.');
      estado.sessao = r.dados; gravarLocal('painel_sessao', r.dados);
      await iniciarPainel();
    } catch (e) { telaLogin(e instanceof ErroRede ? 'Sem internet.' : e.message); }
  };
}

function moldura(aba, corpo) {
  const admin = estado.sessao.usuario.perfil === 'admin' || estado.sessao.usuario.perfil === 'rt';
  $app.innerHTML = `
    <header class="topo topo-painel">
      <h1>Painel · ${esc(estado.sessao.usuario.nome.split(' ')[0])}</h1>
      <nav class="abas">
        <button type="button" data-aba="agenda" class="${aba === 'agenda' ? 'atual' : ''}">Agenda</button>
        ${estado.sessao.usuario.perfil !== 'rt' ? `<button type="button" data-aba="nova" class="${aba === 'os' ? 'atual' : ''}">Lançar OS</button>` : ''}
        ${admin ? `<button type="button" data-aba="config" class="${aba === 'config' ? 'atual' : ''}">Configurações</button>` : ''}
        <button type="button" data-aba="sair">Sair</button>
      </nav>
    </header>
    <div class="painel-corpo">${corpo}</div>`;
  $app.querySelectorAll('[data-aba]').forEach(b => b.onclick = () => {
    const a = b.dataset.aba;
    if (a === 'agenda') telaAgenda();
    if (a === 'nova') telaOs(null);
    if (a === 'config') telaConfig();
    if (a === 'sair') { api('logout').catch(() => {}); gravarLocal('painel_sessao', null); estado.sessao = null; telaLogin(); }
  });
}

async function carregarBase() {
  const [apoio, clientes] = await Promise.all([api('painel.apoio'), api('clientes.listar')]);
  estado.apoio = apoio;
  estado.clientes = clientes.sort((a, b) => a.nome.localeCompare(b.nome));
}

async function locaisDe(clienteId) {
  if (!clienteId) return [];
  if (!estado.locais[clienteId]) estado.locais[clienteId] = await api('locais_cliente.listar', { cliente_id: clienteId });
  return estado.locais[clienteId];
}

// ---------------------------------------------------------------------------
// O que falta para a FAES (mesma regra do servidor: Painel.js pendenciasFaesDaOs_)

function pendencias(f, cliente = {}, local = {}) {
  const tipo = f.tipo_documento || 'faes_pragas';
  if (tipo !== 'faes_pragas') return pendenciasOutros(tipo, f, cliente, local);
  const p = [];
  const ramo = cliente.ramo_atividade || f.ramo_atividade;
  if (!RAMOS[ramo]) p.push('ramo de atividade do cliente');
  else if (ramo === 'outro' && !(cliente.ramo_atividade_outro || f.ramo_atividade_outro)) p.push('qual é o ramo "outro"');
  if (!local.endereco || !local.municipio) p.push('endereço e município');
  if (!(f.contato_telefone || local.telefone_local || cliente.telefone)) p.push('telefone de contato');
  if (!TIPOS[f.tipo_avaliacao]) p.push('tipo de avaliação');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.data_avaliacao || '')) p.push('data da avaliação');
  if (!(f.pragas || []).length && !f.pragas_outros && !f.outras_especies) p.push('pragas-alvo');
  if (!String(f.parecer_texto || '').trim()) p.push('parecer');
  if (!['sim', 'nao'].includes(f.mapeamento_iscas)) p.push('mapeamento de iscas (sim ou não)');
  return p;
}

function pendenciasOutros(tipo, f, cliente, local) {
  const p = [];
  if (!local.endereco || !local.municipio) p.push('endereço e município');
  if (!(f.contato_telefone || local.telefone_local || cliente.telefone)) p.push('telefone de contato');
  if (tipo === 'comprovante_jardim') {
    if (!String(f.tipos_servico || '').trim()) p.push('serviço(s) de jardinagem');
    if (!(estado.apoio.residuos_destinos || []).includes(f.residuos_destino)) p.push('destino dos resíduos verdes');
    return p;
  }
  const ramo = cliente.ramo_atividade || f.ramo_atividade;
  if (!RAMOS[ramo]) p.push('ramo de atividade do cliente');
  if (!TIPOS[f.tipo_avaliacao]) p.push('tipo de avaliação');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.data_avaliacao || '')) p.push('data da avaliação');
  if (!String(f.parecer_texto || '').trim()) p.push('parecer');
  if (!['caixa', 'cisterna'].includes(f.servico_reservatorio)) p.push('caixa d\'água ou cisterna');
  if (!(f.reservatorios || []).length) p.push('reservatórios');
  if (f.servico_reservatorio === 'cisterna' && (!f.nr33_supervisor || !f.nr33_vigia)) p.push('supervisor de entrada e vigia (NR-33)');
  return p;
}

const TIPOS_DOC = {
  faes_pragas: 'FAES — controle de pragas (Dream Service)',
  faes_caixa: 'FAES — limpeza de caixa d\'água ou cisterna (Dream Service)',
  comprovante_jardim: 'Comprovante — jardinagem (Raízes Naturais)'
};
const TIPO_CURTO = { faes_pragas: 'FAES pragas', faes_caixa: 'FAES caixa/cisterna', comprovante_jardim: 'Jardinagem — Raízes' };
const MATERIAIS = ['Polietileno', 'Fibra de vidro', 'Concreto', 'Fibrocimento', 'Metal/inox', 'Outro'];
function catalogoNc() {
  return String((estado.apoio.textos && estado.apoio.textos.caixa_nao_conformidades) || '').split('\n').map(l => l.trim()).filter(l => l.includes('→'))
    .map(l => { const i = l.indexOf('→'); return { titulo: l.slice(0, i).trim(), acao: l.slice(i + 1).trim() }; });
}

const lerJson = (t, padrao) => { if (Array.isArray(t)) return t; try { return JSON.parse(t || ''); } catch { return padrao; } };

// ---------------------------------------------------------------------------
// Agenda

async function telaAgenda() {
  moldura('agenda', '<p class="carregando">Carregando a agenda…</p>');
  try {
    if (!estado.apoio) await carregarBase();
    estado.ordens = await api('ordens_servico.listar');
  } catch (e) { moldura('agenda', `<div class="erro">${esc(e.message)}</div>`); return; }
  const desde = hoje(-7);
  const lista = estado.ordens.filter(o => o.data_agendada >= desde && o.status !== 'cancelada')
    .sort((a, b) => (a.data_agendada + (a.hora_agendada || '')).localeCompare(b.data_agendada + (b.hora_agendada || '')));
  const cli = Object.fromEntries(estado.clientes.map(c => [c.id, c]));
  const tec = Object.fromEntries(estado.apoio.tecnicos.map(t => [t.id, t]));
  for (const o of lista) await locaisDe(o.cliente_id);
  const local = o => (estado.locais[o.cliente_id] || []).find(l => l.id === o.local_id) || {};
  moldura('agenda', `
    <h2 class="secao">Agenda (de ${fmtData(desde)} em diante)</h2>
    ${lista.length ? `<div class="tabela-os">${lista.map(o => {
      const f = { ...o, pragas: lerJson(o.pragas, []), reservatorios: lerJson(o.reservatorios, []), produtos: lerJson(o.produtos_previstos, []) };
      const p = o.status === 'visita_concluida' ? [] : pendencias(f, cli[o.cliente_id], local(o));
      return `<button type="button" class="linha-os" data-os="${esc(o.id)}">
        <span class="quando"><b>${fmtData(o.data_agendada)}</b> ${esc(o.hora_agendada || '')}</span>
        <span class="quem"><b>${esc((cli[o.cliente_id] || {}).nome || '?')}</b><small>${esc(TIPO_CURTO[o.tipo_documento || 'faes_pragas'])} · ${esc(local(o).descricao || '')} · ${esc(o.tipos_servico || '')}</small></span>
        <span class="tec">${esc((tec[o.tecnico_id] || {}).nome || '—')}</span>
        <span>${esc(STATUS[o.status] || o.status)}</span>
        <span class="${p.length ? 'falta' : 'ok-txt'}">${p.length ? 'Falta ' + esc(p.join(', ')) : 'Documento pronto ✓'}</span>
      </button>`;
    }).join('')}</div>` : '<div class="vazio">Nenhuma OS lançada.</div>'}`);
  $app.querySelectorAll('[data-os]').forEach(b => b.onclick = () => telaOs(b.dataset.os));
}

// ---------------------------------------------------------------------------
// Lançar / editar OS

const CAMPOS_COPIAVEIS = ['tecnico_id', 'hora_agendada', 'tipos_servico', 'contato_nome', 'contato_telefone', 'tipo_avaliacao', 'data_avaliacao',
  'area_interna_descricao', 'area_interna_m2', 'area_externa_descricao', 'area_externa_m2', 'areas_vicinais',
  'pragas', 'pragas_outros', 'outras_especies', 'parecer_modelo_id', 'parecer_texto', 'mapeamento_iscas', 'observacoes',
  'tipo_documento', 'servico_reservatorio', 'reservatorios', 'nao_conformidades', 'nr33_supervisor', 'nr33_vigia',
  'descricao_servico', 'area_total_m2', 'residuos_destino', 'autorizacao_prefeitura'];
const CAMPOS_JSON = ['pragas', 'reservatorios', 'nao_conformidades'];
const ROTULOS = {
  tecnico_id: 'Técnico', hora_agendada: 'Horário', tipos_servico: 'Serviço', contato_nome: 'Contato', contato_telefone: 'Telefone de contato',
  tipo_avaliacao: 'Tipo de avaliação', data_avaliacao: 'Data da avaliação', area_interna_descricao: 'Área interna', area_interna_m2: 'Área interna (m²)',
  area_externa_descricao: 'Área externa', area_externa_m2: 'Área externa (m²)', areas_vicinais: 'Entorno', pragas: 'Pragas-alvo',
  pragas_outros: 'Outros artrópodes', outras_especies: 'Outras espécies', parecer_modelo_id: 'Modelo de parecer', parecer_texto: 'Parecer',
  mapeamento_iscas: 'Mapeamento de iscas', observacoes: 'Observações para o técnico', tipo_documento: 'Tipo de documento',
  servico_reservatorio: 'Caixa d\'água ou cisterna', reservatorios: 'Reservatórios', nao_conformidades: 'Não conformidades', nr33_supervisor: 'Supervisor (NR-33)',
  nr33_vigia: 'Vigia (NR-33)', descricao_servico: 'Descrição do serviço', area_total_m2: 'Área (m²)', residuos_destino: 'Destino dos resíduos', autorizacao_prefeitura: 'Autorização da prefeitura'
};

let form = null; // estado da tela de OS

async function telaOs(osId) {
  moldura('os', '<p class="carregando">Carregando…</p>');
  try {
    if (!estado.apoio) await carregarBase();
    if (osId && !estado.ordens.length) estado.ordens = await api('ordens_servico.listar');
  } catch (e) { moldura('os', `<div class="erro">${esc(e.message)}</div>`); return; }
  const o = osId ? estado.ordens.find(x => x.id === osId) : null;
  form = {
    id: o ? o.id : '', status: o ? o.status : 'agendada', cliente_id: o ? o.cliente_id : '', local_id: o ? o.local_id : '',
    tecnico_id: o ? o.tecnico_id : '', data_agendada: o ? o.data_agendada : hoje(), hora_agendada: o ? o.hora_agendada : '',
    tipos_servico: o ? o.tipos_servico : '', contato_nome: o ? o.contato_nome : '', contato_telefone: o ? o.contato_telefone : '',
    tipo_avaliacao: o ? o.tipo_avaliacao : '', data_avaliacao: o ? o.data_avaliacao : hoje(),
    area_interna_descricao: o ? o.area_interna_descricao : '', area_interna_m2: o ? o.area_interna_m2 : '',
    area_externa_descricao: o ? o.area_externa_descricao : '', area_externa_m2: o ? o.area_externa_m2 : '', areas_vicinais: o ? o.areas_vicinais : '',
    pragas: o ? lerJson(o.pragas, []) : [], pragas_outros: o ? o.pragas_outros : '', outras_especies: o ? o.outras_especies : '',
    parecer_modelo_id: o ? o.parecer_modelo_id : '', parecer_texto: o ? o.parecer_texto : '',
    produtos: o ? lerJson(o.produtos_previstos, []).map(p => (o.tipo_documento === 'faes_caixa' ? { ...p } : recalcular({ ...p }))) : [],
    tipo_documento: o ? (o.tipo_documento || 'faes_pragas') : 'faes_pragas', servico_reservatorio: o ? o.servico_reservatorio : 'caixa',
    reservatorios: o ? lerJson(o.reservatorios, []) : [], nao_conformidades: o ? lerJson(o.nao_conformidades, []) : [],
    nr33_supervisor: o ? o.nr33_supervisor : '', nr33_vigia: o ? o.nr33_vigia : '', descricao_servico: o ? o.descricao_servico : '',
    area_total_m2: o ? o.area_total_m2 : '', residuos_destino: o ? o.residuos_destino : '', autorizacao_prefeitura: o ? o.autorizacao_prefeitura : '',
    mapeamento_iscas: o ? o.mapeamento_iscas : '', observacoes: o ? o.observacoes : '', copiada_de_os_id: o ? o.copiada_de_os_id : '',
    ramo_atividade: '', ramo_atividade_outro: '',
    copiados: new Set(), copiadoDe: null
  };
  await desenharOs();
}

function marca(chave) {
  return form.copiados.has(chave) ? 'copiado' : '';
}
function botaoConferir(chave) {
  return form.copiados.has(chave) ? `<button type="button" class="conferir" data-conferir="${esc(chave)}">✓ Conferido</button>` : '';
}
function campo(chave, rotulo, { tipo = 'text', modo = '', obrig = false, longo = false, ajuda = '' } = {}) {
  const v = form[chave] ?? '';
  return `<label class="campo ${marca(chave)}" data-bloco="${chave}"><span>${esc(rotulo)}${obrig ? ' *' : ''} ${botaoConferir(chave)}</span>
    ${ajuda ? `<small class="ajuda">${esc(ajuda)}</small>` : ''}
    ${longo ? `<textarea rows="4" data-f="${chave}">${esc(v)}</textarea>`
      : `<input type="${tipo}" ${modo ? `inputmode="${modo}"` : ''} data-f="${chave}" value="${esc(tipo === 'text' && modo === 'decimal' ? fmtNum(v) : v)}">`}</label>`;
}
function chips(campoFrase, chave) {
  const frases = (estado.apoio.frases || []).filter(x => x.campo === campoFrase);
  return frases.length ? `<div class="chips">${frases.map(x => `<button type="button" class="chip" data-chip="${esc(chave)}" data-frase="${esc(x.texto)}">${esc(x.texto)}</button>`).join('')}</div>` : '';
}

function htmlProdutoPrevisto(it, i) {
  const ap = estado.apoio;
  const opt = (lista, v) => lista.map(u => `<option ${v === u ? 'selected' : ''}>${u}</option>`).join('');
  const chave = 'produto:' + i;
  return `<div class="item-produto ${marca(chave)}" data-bloco="${chave}">
    <div class="linha-titulo"><strong>Produto ${i + 1}</strong>${botaoConferir(chave)}
      <button type="button" class="btn btn-pequeno btn-claro" data-remover="${i}">Remover</button></div>
    <label class="campo"><span>Produto *</span><select data-p="${i}" data-k="produto_id"><option value="">Escolha…</option>
      ${ap.produtos.map(p => `<option value="${esc(p.id)}" ${it.produto_id === p.id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('')}</select></label>
    ${it.produto_id ? `<p class="suave">Concentração do produto no cadastro: <b>${esc(it.concentracao_produto || 'não informada')}</b>
      ${it.concentracao_produto ? '' : ' — complete no cadastro de produtos para o sistema calcular sozinho.'}</p>` : ''}
    <div class="grade-3">
      <label class="campo"><span>Praga alvo</span><input data-p="${i}" data-k="praga_alvo" value="${esc(it.praga_alvo)}"></label>
      <label class="campo"><span>Prazo de assistência (dias)</span><input inputmode="numeric" data-p="${i}" data-k="prazo_assistencia_dias" value="${esc(it.prazo_assistencia_dias)}"></label>
      <div class="campo"><span>Forma de uso</span><div class="opcoes duas">
        <label class="opcao"><input type="radio" name="modo${i}" data-p="${i}" data-k="modo" value="diluido" ${it.modo !== 'pronto_uso' ? 'checked' : ''}> Diluído</label>
        <label class="opcao"><input type="radio" name="modo${i}" data-p="${i}" data-k="modo" value="pronto_uso" ${it.modo === 'pronto_uso' ? 'checked' : ''}> Pronto uso</label></div></div>
    </div>
    ${it.modo !== 'pronto_uso' ? `<div class="grade-diluicao">
      <label class="campo"><span>Diluição: produto *</span><input inputmode="decimal" data-p="${i}" data-k="dose_produto" value="${esc(fmtNum(it.dose_produto))}"></label>
      <label class="campo"><span>Unid.</span><select data-p="${i}" data-k="dose_unidade">${opt(UNIDADES_DOSE, it.dose_unidade)}</select></label>
      <label class="campo"><span>em calda *</span><input inputmode="decimal" data-p="${i}" data-k="volume_calda" value="${esc(fmtNum(it.volume_calda))}"></label>
      <label class="campo"><span>Unid.</span><select data-p="${i}" data-k="calda_unidade">${opt(UNIDADES_CALDA, it.calda_unidade)}</select></label>
      <label class="campo"><span>de</span><input data-p="${i}" data-k="diluente" value="${esc(it.diluente)}"></label>
    </div>` : ''}
    <div class="grade-3">
      <label class="campo"><span>Concentração de uso *</span>
        ${it.concentracao_calculada === 'sim' ? `<output class="calculado" data-saida="${i}">${esc(it.concentracao_uso)}</output><small class="ajuda">Calculada pelo sistema</small>`
          : `<input data-p="${i}" data-k="concentracao_uso" value="${esc(it.concentracao_uso)}" placeholder="ex.: 0,0625%"><small class="ajuda">Digite (o cadastro do produto não tem a concentração)</small>`}</label>
      <label class="campo"><span>Quantidade prevista (estoque) *</span><input inputmode="decimal" data-p="${i}" data-k="quantidade_prevista" value="${esc(fmtNum(it.quantidade_prevista))}"></label>
      <label class="campo"><span>Unidade *</span><select data-p="${i}" data-k="unidade_medida"><option value="">—</option>${opt(ap.unidades_medida, it.unidade_medida)}</select></label>
    </div>
    <label class="campo"><span>Observações</span><textarea rows="2" data-p="${i}" data-k="observacoes" placeholder="Ex.: aplicar em rodapés e frestas; manter área fechada por 2 horas">${esc(it.observacoes)}</textarea></label>
    <p class="previa-diluicao" data-previa="${i}">Na FAES: <b>${esc(it.observacoes_diluicao || '—')}</b></p>
  </div>`;
}

async function desenharOs() {
  const ap = estado.apoio;
  const cliente = estado.clientes.find(c => c.id === form.cliente_id) || null;
  const locais = await locaisDe(form.cliente_id);
  const local = locais.find(l => l.id === form.local_id) || null;
  const pragasFaes = ap.pragas.filter(p => p.mostrar_na_faes === 'sim');
  const grupos = { artropode: 'Artrópodes', roedor: 'Roedores', outras: 'Outras espécies' };
  const modelo = ap.modelos_parecer.find(m => m.id === form.parecer_modelo_id);
  const parecerAprovado = modelo && modelo.aprovado && String(modelo.texto).trim() === String(form.parecer_texto || '').trim();
  const tipos = String(form.tipos_servico || '').split(';').map(x => x.trim()).filter(Boolean);
  const tipo = form.tipo_documento || 'faes_pragas';
  const pend = pendencias(form, cliente || {}, local || {});
  const n = form.copiados.size;

  moldura('os', `
    <h2 class="secao">${form.id ? 'Editar OS' : 'Lançar OS'}</h2>
    ${n ? `<div class="aviso-copiado" role="status"><b>${n} campo(s) copiado(s) da OS de ${fmtData(form.copiadoDe)}</b> estão destacados em amarelo.
      Revise cada um: corrija o que mudou ou toque em “✓ Conferido”. Só dá para salvar depois de revisar todos.</div>` : ''}
    <section class="bloco">
      <h3>Tipo de documento</h3>
      <div class="opcoes ${marca('tipo_documento')}" data-bloco="tipo_documento">${botaoConferir('tipo_documento')}
        ${Object.entries(TIPOS_DOC).map(([k, v]) => `<label class="opcao"><input type="radio" name="tipodoc" data-f="tipo_documento" value="${k}" ${tipo === k ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div>
    </section>
    <section class="bloco">
      <h3>Cliente e endereço</h3>
      <div class="grade-2">
        <label class="campo"><span>Cliente *</span><select id="sel-cliente"><option value="">Escolha…</option>
          ${estado.clientes.map(c => `<option value="${esc(c.id)}" ${c.id === form.cliente_id ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label>
        <label class="campo"><span>Endereço *</span><select id="sel-local" ${cliente ? '' : 'disabled'}><option value="">Escolha…</option>
          ${locais.map(l => `<option value="${esc(l.id)}" ${l.id === form.local_id ? 'selected' : ''}>${esc(l.descricao || l.endereco)}</option>`).join('')}</select></label>
      </div>
      ${local ? `<p class="suave">${esc([[local.endereco, local.numero].filter(Boolean).join(', '), local.bairro, [local.municipio, local.uf].filter(Boolean).join('/')].filter(Boolean).join(' — '))}</p>` : ''}
      ${cliente && tipo !== 'comprovante_jardim' && !RAMOS[cliente.ramo_atividade] ? `<label class="campo"><span>Ramo de atividade do cliente * <small>(fica gravado no cadastro do cliente)</small></span>
        <select data-f="ramo_atividade"><option value="">Escolha…</option>${Object.entries(RAMOS).map(([k, v]) => `<option value="${k}" ${form.ramo_atividade === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        ${form.ramo_atividade === 'outro' ? campo('ramo_atividade_outro', 'Qual?', { obrig: true }) : ''}` : (cliente ? `<p class="suave">Ramo de atividade: ${esc(RAMOS[cliente.ramo_atividade])}</p>` : '')}
      ${local && !form.id ? `<button type="button" class="btn btn-claro" id="btn-copiar">Copiar da última OS deste endereço</button>` : ''}
      <div class="grade-2">${campo('contato_nome', 'Contato no local')}${campo('contato_telefone', 'Telefone de contato', { tipo: 'tel', ajuda: local || cliente ? 'Vazio = ' + ((local && local.telefone_local) || (cliente && cliente.telefone) || 'nenhum telefone no cadastro') : '' })}</div>
    </section>
    <section class="bloco">
      <h3>Agenda</h3>
      <div class="grade-3">
        <label class="campo ${marca('tecnico_id')}" data-bloco="tecnico_id"><span>Técnico * ${botaoConferir('tecnico_id')}</span><select data-f="tecnico_id"><option value="">Escolha…</option>
          ${ap.tecnicos.map(t => `<option value="${esc(t.id)}" ${t.id === form.tecnico_id ? 'selected' : ''}>${esc(t.nome)}</option>`).join('')}</select></label>
        ${campo('data_agendada', 'Data *', { tipo: 'date' })}
        ${campo('hora_agendada', 'Horário', { tipo: 'time' })}
      </div>
      ${tipo === 'faes_pragas' ? `<div class="campo ${marca('tipos_servico')}" data-bloco="tipos_servico"><span>Serviço * ${botaoConferir('tipos_servico')}</span><div class="opcoes grade-opcoes">
        ${ap.tipos_servico.filter(t => !/caixa|cisterna/i.test(t.nome)).map(t => `<label class="opcao"><input type="checkbox" data-tipo="${esc(t.nome)}" ${tipos.includes(t.nome) ? 'checked' : ''}> ${esc(t.nome)}</label>`).join('')}</div></div>` : ''}
    </section>
    ${tipo !== 'comprovante_jardim' ? `<section class="bloco">
      <h3>FAES — 2. Tipo de avaliação</h3>
      <div class="grade-2">
        <div class="campo ${marca('tipo_avaliacao')}" data-bloco="tipo_avaliacao"><span>Tipo * ${botaoConferir('tipo_avaliacao')}</span><div class="opcoes duas">
          ${Object.entries(TIPOS).map(([k, v]) => `<label class="opcao"><input type="radio" name="tipo" data-f="tipo_avaliacao" value="${k}" ${form.tipo_avaliacao === k ? 'checked' : ''}> ${v}</label>`).join('')}</div></div>
        ${campo('data_avaliacao', 'Data da avaliação *', { tipo: 'date' })}
      </div>
      <p class="suave">Responsável pela avaliação prévia: <b>${esc(ap.avaliador.nome)}</b> — Função: <b>${esc(ap.avaliador.funcao)}</b>
        ${ap.avaliador.assinatura_hash ? '(assinatura cadastrada ✓)' : '<span class="falta">(assinatura ainda não cadastrada: Configurações)</span>'}</p>
    </section>` : ''}
    ${tipo === 'faes_caixa' ? htmlCaixaPainel() : ''}${tipo === 'comprovante_jardim' ? htmlJardimPainel() : ''}
    ${tipo === 'faes_pragas' ? `<section class="bloco">
      <h3>FAES — 3. Caracterização do local (locais a tratar)</h3>
      ${campo('area_interna_descricao', 'Descrição da área interna', { longo: true })}${chips('area_interna_descricao', 'area_interna_descricao')}
      ${campo('area_interna_m2', 'Área interna (m²)', { modo: 'decimal' })}
      ${campo('area_externa_descricao', 'Descrição da área externa', { longo: true })}${chips('area_externa_descricao', 'area_externa_descricao')}
      ${campo('area_externa_m2', 'Área externa (m²)', { modo: 'decimal' })}
      ${campo('areas_vicinais', 'Áreas vicinais e entorno', { longo: true })}${chips('areas_vicinais', 'areas_vicinais')}
    </section>
    <section class="bloco">
      <h3>FAES — 4. Pragas-alvo</h3>
      <div class="${marca('pragas')}" data-bloco="pragas">${botaoConferir('pragas')}
        ${Object.entries(grupos).map(([g, t]) => `<p class="suave"><b>${t}</b></p><div class="opcoes grade-opcoes">${pragasFaes.filter(p => p.grupo === g).map(p =>
          `<label class="opcao"><input type="checkbox" data-praga="${esc(p.nome)}" ${form.pragas.includes(p.nome) ? 'checked' : ''}> ${esc(p.nome)}</label>`).join('')}</div>`).join('')}</div>
      <div class="grade-2">${campo('pragas_outros', 'Outros artrópodes')}${campo('outras_especies', 'Outras espécies de interesse à saúde')}</div>
    </section>` : ''}
    ${tipo !== 'comprovante_jardim' ? `<section class="bloco">
      <h3>FAES — 5. Parecer do Responsável Técnico</h3>
      <label class="campo ${marca('parecer_modelo_id')}" data-bloco="parecer_modelo_id"><span>Modelo de parecer ${botaoConferir('parecer_modelo_id')}</span><select data-f="parecer_modelo_id"><option value="">Sem modelo (escrever)</option>
        ${ap.modelos_parecer.map(m => `<option value="${esc(m.id)}" ${m.id === form.parecer_modelo_id ? 'selected' : ''}>${esc(m.titulo)}${m.aprovado ? ' ✓ aprovado pelo RT' : ''}</option>`).join('')}</select></label>
      ${campo('parecer_texto', 'Parecer *', { longo: true })}${chips('parecer_rt', 'parecer_texto')}
      <p class="${parecerAprovado ? 'assinado ok' : 'aviso-laranja'}">${parecerAprovado ? '✓ Modelo aprovado pelo RT, sem alteração: a FAES sai aprovada.'
        : 'Parecer sem modelo aprovado (ou alterado): a FAES ficará aguardando a aprovação do RT.'}</p>
    </section>` : ''}
    ${tipo === 'faes_pragas' ? `<section class="bloco">
      <h3>FAES — 6. Produtos previstos (quantidade, diluição, concentração e observações)</h3>
      <p class="suave">O técnico confirma ou corrige a quantidade utilizada no local. A quantidade confirmada vai para a FAES e para o estoque.</p>
      ${form.produtos.map(htmlProdutoPrevisto).join('')}
      <button type="button" class="btn btn-claro" id="btn-add-prod">+ Adicionar produto</button>
      <div class="campo ${marca('mapeamento_iscas')}" data-bloco="mapeamento_iscas" style="margin-top:16px"><span>Mapeamento de iscas * ${botaoConferir('mapeamento_iscas')}</span><div class="opcoes duas">
        <label class="opcao"><input type="radio" name="mapa" data-f="mapeamento_iscas" value="sim" ${form.mapeamento_iscas === 'sim' ? 'checked' : ''}> Sim</label>
        <label class="opcao"><input type="radio" name="mapa" data-f="mapeamento_iscas" value="nao" ${form.mapeamento_iscas === 'nao' ? 'checked' : ''}> Não</label></div></div>
      ${form.mapeamento_iscas === 'sim' ? (local ? `<div class="bloco-mapa">
        ${local.croqui_hash ? `<p class="assinado ok">✓ Croqui cadastrado neste endereço em ${fmtData(local.croqui_atualizado_em)}. Vale para todas as visitas.</p>
          <button type="button" class="btn btn-pequeno btn-claro" id="btn-ver-croqui">Ver croqui</button><img id="img-croqui" class="miniatura" alt="Croqui" hidden>`
          : '<p class="aviso-laranja">Este endereço ainda não tem croqui. Envie a imagem (foto ou desenho escaneado).</p>'}
        <label class="btn btn-claro arquivo">${local.croqui_hash ? 'Trocar croqui' : 'Enviar croqui'}<input type="file" accept="image/jpeg,image/png" id="arq-croqui" hidden></label>
      </div>` : '<p class="suave">Escolha o endereço para enviar o croqui.</p>') : ''}
    </section>` : ''}
    <section class="bloco">
      ${campo('observacoes', 'Observações para o técnico', { longo: true })}
    </section>
    ${pend.length ? `<p class="aviso-laranja">Para o técnico gerar o documento ainda falta: ${esc(pend.join(', '))}.</p>` : '<p class="assinado ok">✓ Tudo pronto para o técnico gerar o documento.</p>'}
    <div class="navegacao">
      <button type="button" class="btn btn-claro" id="btn-cancelar">Cancelar</button>
      <button type="button" class="btn btn-verde" id="btn-salvar">${form.id ? 'Salvar alterações' : 'Salvar OS'}</button>
    </div>`);

  ligarEventosOs(cliente, local);
}

function tirarDestaque(chave) {
  if (!form.copiados.delete(chave)) return false;
  const el = $app.querySelector(`[data-bloco="${CSS.escape(chave)}"]`) || $app.querySelector(`[data-f="${CSS.escape(chave)}"]`)?.closest('.campo');
  if (el) { el.classList.remove('copiado'); el.querySelector('.conferir')?.remove(); }
  const aviso = $app.querySelector('.aviso-copiado b');
  if (aviso) aviso.textContent = `${form.copiados.size} campo(s) copiado(s) da OS de ${fmtData(form.copiadoDe)}`;
  if (!form.copiados.size) $app.querySelector('.aviso-copiado')?.remove();
  return true;
}

function ligarEventosOs(cliente, local) {
  const ap = estado.apoio;
  const redesenhar = () => { const y = window.scrollY; desenharOs().then(() => window.scrollTo(0, y)); };
  $app.querySelector('#sel-cliente').onchange = e => { form.cliente_id = e.target.value; form.local_id = ''; redesenhar(); };
  $app.querySelector('#sel-local').onchange = e => { form.local_id = e.target.value; redesenhar(); };
  $app.querySelectorAll('[data-f]').forEach(el => {
    const estrutural = el.type === 'radio' || el.tagName === 'SELECT';
    el.addEventListener(estrutural ? 'change' : 'input', () => {
      const k = el.dataset.f;
      form[k] = el.inputMode === 'decimal' ? el.value.replace(',', '.') : el.value;
      tirarDestaque(k);
      if (k === 'parecer_modelo_id') {
        const m = ap.modelos_parecer.find(x => x.id === el.value);
        if (m && (!form.parecer_texto || confirm('Trocar o texto do parecer pelo do modelo?'))) form.parecer_texto = m.texto;
        tirarDestaque('parecer_texto');
      }
      if (estrutural || k === 'parecer_texto') redesenhar();
    });
    if (el.dataset.f === 'parecer_texto') el.addEventListener('change', redesenhar);
  });
  $app.querySelectorAll('[data-conferir]').forEach(b => b.onclick = e => { e.preventDefault(); tirarDestaque(b.dataset.conferir); });
  $app.querySelectorAll('[data-tipo]').forEach(el => el.onchange = () => {
    form.tipos_servico = [...$app.querySelectorAll('[data-tipo]:checked')].map(x => x.dataset.tipo).join('; ');
    tirarDestaque('tipos_servico');
  });
  $app.querySelectorAll('[data-praga]').forEach(el => el.onchange = () => {
    form.pragas = [...$app.querySelectorAll('[data-praga]:checked')].map(x => x.dataset.praga);
    tirarDestaque('pragas');
  });
  $app.querySelectorAll('[data-chip]').forEach(b => b.onclick = () => {
    const k = b.dataset.chip, atual = String(form[k] || '').trim();
    form[k] = (atual ? atual + (k === 'parecer_texto' ? '\n' : ' ') : '') + b.dataset.frase;
    tirarDestaque(k); redesenhar();
  });

  // Produtos
  const garantia = () => {
    const t = ap.tipos_servico.find(x => String(form.tipos_servico).includes(x.nome) && x.garantia_dias);
    return t ? t.garantia_dias : '';
  };
  const btnAddProd = $app.querySelector('#btn-add-prod'); // só existe na FAES de pragas
  if (btnAddProd) btnAddProd.onclick = () => {
    form.produtos.push(recalcular({ produto_id: '', modo: 'diluido', dose_unidade: 'ml', calda_unidade: 'L', diluente: 'água', prazo_assistencia_dias: garantia() }));
    redesenhar();
  };
  $app.querySelectorAll('[data-remover]').forEach(b => b.onclick = () => { form.produtos.splice(Number(b.dataset.remover), 1); form.copiados.delete('produto:' + b.dataset.remover); redesenhar(); });
  $app.querySelectorAll('[data-p]').forEach(el => {
    const estrutural = el.type === 'radio' || el.tagName === 'SELECT';
    el.addEventListener(estrutural ? 'change' : 'input', () => {
      const i = Number(el.dataset.p), k = el.dataset.k, it = form.produtos[i];
      it[k] = el.inputMode === 'decimal' ? el.value.replace(',', '.') : el.value;
      if (k === 'produto_id') {
        const p = ap.produtos.find(x => x.id === el.value) || {};
        Object.assign(it, { produto_nome: p.nome || '', concentracao_produto: p.concentracao || '', praga_alvo: it.praga_alvo || p.praga_alvo || '',
          unidade_medida: it.unidade_medida || p.unidade_medida || '', prazo_assistencia_dias: it.prazo_assistencia_dias || garantia() });
      }
      recalcular(it);
      tirarDestaque('produto:' + i);
      if (estrutural) { redesenhar(); return; }
      const saida = $app.querySelector(`[data-saida="${i}"]`);
      if (saida) saida.textContent = it.concentracao_uso;
      const previa = $app.querySelector(`[data-previa="${i}"] b`);
      if (previa) previa.textContent = it.observacoes_diluicao || '—';
    });
  });

  // Croqui
  const arq = $app.querySelector('#arq-croqui');
  if (arq) arq.onchange = async () => {
    const file = arq.files[0];
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) { alert('Imagem grande demais (máximo 4 MB).'); return; }
    try {
      avisar('Enviando o croqui…', 20000);
      const r = await api('locais_cliente.enviar_croqui', { local_id: local.id, base64: await blobParaBase64(file), hash: await sha256Bytes(file) });
      Object.assign(local, { croqui_arquivo_id: r.arquivo_id, croqui_hash: r.hash, croqui_atualizado_em: r.atualizado_em });
      avisar('Croqui gravado no cadastro do endereço.'); redesenhar();
    } catch (e) { alert(e.message); }
  };
  const ver = $app.querySelector('#btn-ver-croqui');
  if (ver) ver.onclick = async () => {
    try { const r = await api('locais_cliente.obter_croqui', { local_id: local.id }); const img = $app.querySelector('#img-croqui'); img.src = 'data:image/*;base64,' + r.base64; img.hidden = false; }
    catch (e) { alert(e.message); }
  };

  // Caixa d'água / cisterna e jardinagem
  $app.querySelectorAll('[data-rp]').forEach(el => {
    const sel = el.tagName === 'SELECT';
    el.addEventListener(sel ? 'change' : 'input', () => {
      form.reservatorios[Number(el.dataset.rp)][el.dataset.k] = el.inputMode === 'decimal' ? el.value.replace(',', '.') : el.value;
      tirarDestaque('reservatorios');
    });
  });
  const addRes = $app.querySelector('#btn-add-res');
  if (addRes) addRes.onclick = () => { form.reservatorios.push({ identificacao: '', material: 'Polietileno', capacidade_l: '', quantidade: '1' }); tirarDestaque('reservatorios'); redesenhar(); };
  $app.querySelectorAll('[data-rp-del]').forEach(b => b.onclick = () => { form.reservatorios.splice(Number(b.dataset.rpDel), 1); tirarDestaque('reservatorios'); redesenhar(); });
  $app.querySelectorAll('[data-ncp]').forEach(el => el.onchange = () => {
    const c = catalogoNc()[Number(el.dataset.ncp)];
    if (el.checked) form.nao_conformidades.push({ titulo: c.titulo, acao: c.acao });
    else form.nao_conformidades = form.nao_conformidades.filter(n => n.titulo !== c.titulo);
    tirarDestaque('nao_conformidades');
  });
  $app.querySelectorAll('[data-jardim]').forEach(el => el.onchange = () => {
    form.tipos_servico = [...$app.querySelectorAll('[data-jardim]:checked')].map(x => x.dataset.jardim).join('; ');
    tirarDestaque('tipos_servico');
  });

  // Copiar da última OS deste endereço
  const copiar = $app.querySelector('#btn-copiar');
  if (copiar) copiar.onclick = async () => {
    try {
      const todas = estado.ordens.length ? estado.ordens : (estado.ordens = await api('ordens_servico.listar'));
      const anterior = todas.filter(o => o.local_id === form.local_id && o.status !== 'cancelada')
        .sort((a, b) => b.data_agendada.localeCompare(a.data_agendada))[0];
      if (!anterior) { alert('Não há OS anterior neste endereço.'); return; }
      form.copiados = new Set();
      for (const k of CAMPOS_COPIAVEIS) {
        const v = CAMPOS_JSON.includes(k) ? lerJson(anterior[k], []) : anterior[k];
        if (v === '' || v == null || (Array.isArray(v) && !v.length)) continue;
        form[k] = v; form.copiados.add(k);
      }
      form.produtos = lerJson(anterior.produtos_previstos, []).map(p => (anterior.tipo_documento === 'faes_caixa' ? { ...p } : recalcular({ ...p })));
      form.produtos.forEach((_, i) => form.copiados.add('produto:' + i));
      form.copiada_de_os_id = anterior.id; form.copiadoDe = anterior.data_agendada;
      redesenhar();
    } catch (e) { alert(e.message); }
  };

  $app.querySelector('#btn-cancelar').onclick = () => telaAgenda();
  $app.querySelector('#btn-salvar').onclick = () => salvarOs(cliente, local);
}

async function salvarOs(cliente, local) {
  if (form.copiados.size) {
    const nomes = [...form.copiados].map(k => k.startsWith('produto:') ? 'Produto ' + (Number(k.split(':')[1]) + 1) : ROTULOS[k] || k);
    alert('Revise os campos copiados antes de salvar:\n\n• ' + nomes.join('\n• '));
    $app.querySelector('.copiado')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  const tipo = form.tipo_documento || 'faes_pragas';
  if (tipo === 'faes_caixa') {
    const t = estado.apoio.tipos_servico.find(x => (form.servico_reservatorio === 'cisterna' ? /cisterna/i : /caixa/i).test(x.nome));
    form.tipos_servico = t ? t.nome : (form.servico_reservatorio === 'cisterna' ? 'Limpeza e higienização de cisterna' : 'Limpeza e higienização de caixa d\'água');
  }
  const faltam = [];
  if (!cliente) faltam.push('cliente');
  if (!local) faltam.push('endereço');
  if (!form.tecnico_id) faltam.push('técnico');
  if (!form.data_agendada) faltam.push('data');
  if (!form.tipos_servico) faltam.push('serviço');
  if (tipo === 'faes_caixa') form.reservatorios.forEach((r, i) => {
    if (!(Number(r.capacidade_l) > 0) || !(parseInt(r.quantidade, 10) >= 1)) faltam.push(`reservatório ${i + 1}: quantidade e capacidade`);
  });
  if (tipo === 'faes_pragas') form.produtos.forEach((p, i) => {
    if (!p.produto_id) faltam.push(`produto ${i + 1}: escolha o produto`);
    if (p.modo !== 'pronto_uso' && (!(Number(p.dose_produto) > 0) || !(Number(p.volume_calda) > 0))) faltam.push(`produto ${i + 1}: diluição`);
    if (!String(p.concentracao_uso || '').trim()) faltam.push(`produto ${i + 1}: concentração de uso`);
    if (!(Number(p.quantidade_prevista) > 0) || !p.unidade_medida) faltam.push(`produto ${i + 1}: quantidade prevista e unidade`);
  });
  const pend = pendencias(form, cliente || {}, local || {});
  if (form.mapeamento_iscas === 'sim' && local && !local.croqui_hash) pend.push('croqui do mapeamento de iscas');
  faltam.push(...pend);
  if (faltam.length) { alert('Falta preencher:\n\n• ' + faltam.join('\n• ')); return; }

  const b = $app.querySelector('#btn-salvar'); b.disabled = true; b.textContent = 'Salvando…';
  try {
    if (cliente && tipo !== 'comprovante_jardim' && !RAMOS[cliente.ramo_atividade]) {
      await api('clientes.atualizar', { id: cliente.id, ramo_atividade: form.ramo_atividade, ramo_atividade_outro: form.ramo_atividade_outro });
      cliente.ramo_atividade = form.ramo_atividade; cliente.ramo_atividade_outro = form.ramo_atividade_outro;
    }
    const dados = {
      cliente_id: form.cliente_id, local_id: form.local_id, tecnico_id: form.tecnico_id, data_agendada: form.data_agendada, hora_agendada: form.hora_agendada,
      tipos_servico: form.tipos_servico, observacoes: form.observacoes, contato_nome: form.contato_nome, contato_telefone: form.contato_telefone,
      tipo_avaliacao: form.tipo_avaliacao, data_avaliacao: form.data_avaliacao,
      area_interna_descricao: form.area_interna_descricao, area_interna_m2: form.area_interna_m2,
      area_externa_descricao: form.area_externa_descricao, area_externa_m2: form.area_externa_m2, areas_vicinais: form.areas_vicinais,
      pragas: form.pragas, pragas_outros: form.pragas_outros, outras_especies: form.outras_especies,
      parecer_modelo_id: form.parecer_modelo_id, parecer_texto: form.parecer_texto,
      produtos_previstos: form.produtos.map(p => ({
        produto_id: p.produto_id, praga_alvo: p.praga_alvo, prazo_assistencia_dias: p.prazo_assistencia_dias, modo: p.modo,
        dose_produto: p.dose_produto, dose_unidade: p.dose_unidade, volume_calda: p.volume_calda, calda_unidade: p.calda_unidade, diluente: p.diluente,
        concentracao_produto: p.concentracao_produto, concentracao_uso: p.concentracao_uso, concentracao_calculada: p.concentracao_calculada,
        observacoes: p.observacoes, observacoes_diluicao: p.observacoes_diluicao, quantidade_prevista: p.quantidade_prevista, unidade_medida: p.unidade_medida
      })).filter(() => tipo === 'faes_pragas'),
      mapeamento_iscas: tipo === 'faes_pragas' ? form.mapeamento_iscas : 'nao', copiada_de_os_id: form.copiada_de_os_id,
      tipo_documento: tipo, servico_reservatorio: tipo === 'faes_caixa' ? form.servico_reservatorio : '',
      reservatorios: tipo === 'faes_caixa' ? form.reservatorios : [], nao_conformidades: tipo === 'faes_caixa' ? form.nao_conformidades : [],
      nr33_supervisor: form.nr33_supervisor, nr33_vigia: form.nr33_vigia,
      descricao_servico: form.descricao_servico, area_total_m2: form.area_total_m2, residuos_destino: tipo === 'comprovante_jardim' ? form.residuos_destino : '',
      autorizacao_prefeitura: form.autorizacao_prefeitura
    };
    if (form.id) await api('ordens_servico.atualizar', { id: form.id, ...dados });
    else await api('ordens_servico.criar', { ...dados, origem: 'painel' });
    estado.ordens = [];
    avisar('OS salva. O técnico recebe no celular na próxima atualização.');
    telaAgenda();
  } catch (e) { alert(e.message); b.disabled = false; b.textContent = 'Salvar OS'; }
}

// ---------------------------------------------------------------------------
// Configurações: responsável pela avaliação prévia

async function telaConfig() {
  if (estado.sessao.usuario.perfil === 'rt') return telaConfigRt();
  moldura('config', '<p class="carregando">Carregando…</p>');
  try { if (!estado.apoio) await carregarBase(); } catch (e) { moldura('config', `<div class="erro">${esc(e.message)}</div>`); return; }
  const av = estado.apoio.avaliador;
  let nova = null; // { blob, hash }
  const desenhar = () => {
    moldura('config', `
      <h2 class="secao">Configurações</h2>
      <section class="bloco">
        <h3>Responsável pela avaliação prévia (sai em todas as FAES)</h3>
        <div class="grade-2">
          <label class="campo"><span>Nome *</span><input id="av-nome" value="${esc(av.nome)}"></label>
          <label class="campo"><span>Função *</span><input id="av-funcao" value="${esc(av.funcao)}"></label>
        </div>
        <p class="suave">Na FAES: <b>Responsável pela avaliação prévia: <span id="av-previa">${esc(av.nome)} — Função: ${esc(av.funcao)}</span></b></p>
        <h3>Assinatura</h3>
        <div class="assinatura-cadastrada">
          ${nova ? '<img id="av-img-nova" alt="Assinatura nova">' : av.assinatura_png_base64 ? `<img alt="Assinatura cadastrada" src="data:image/png;base64,${av.assinatura_png_base64}">` : '<p class="falta">Nenhuma assinatura cadastrada ainda.</p>'}
        </div>
        <p class="suave">${nova ? 'Assinatura nova (ainda não salva).' : av.assinatura_hash ? 'Cadastrada em ' + fmtData(av.assinatura_em) + '. É aplicada automaticamente em todas as FAES.' : ''}</p>
        <div class="acoes linha">
          <button type="button" class="btn btn-claro" id="av-assinar">${av.assinatura_hash || nova ? 'Assinar de novo' : 'Assinar agora'}</button>
          <label class="btn btn-claro arquivo">Enviar imagem (PNG)<input type="file" accept="image/png" id="av-arquivo" hidden></label>
        </div>
        <button type="button" class="btn btn-verde" id="av-salvar">Salvar</button>
        <p class="suave">Uma FAES já assinada continua com a assinatura da época. A nova vale para as próximas.</p>
      </section>
      <div id="sec-empresa"></div>
      <div id="sec-raizes"></div>`);
    desenharEmpresa();
    desenharRaizes();
    if (nova) $app.querySelector('#av-img-nova').src = URL.createObjectURL(nova.blob);
    const previa = () => { $app.querySelector('#av-previa').textContent = `${$app.querySelector('#av-nome').value.trim()} — Função: ${$app.querySelector('#av-funcao').value.trim()}`; };
    $app.querySelector('#av-nome').oninput = previa;
    $app.querySelector('#av-funcao').oninput = previa;
    const guardarCampos = () => { av.nome = $app.querySelector('#av-nome').value.trim(); av.funcao = $app.querySelector('#av-funcao').value.trim(); };
    $app.querySelector('#av-assinar').onclick = async () => {
      guardarCampos();
      const r = await pedirAssinatura({ titulo: 'Assinatura do responsável pela avaliação prévia', pedirNome: false, nome: av.nome });
      if (!r) return;
      nova = { blob: r.blob, hash: await sha256Bytes(r.blob) };
      desenhar();
    };
    $app.querySelector('#av-arquivo').onchange = async e => {
      const file = e.target.files[0];
      if (!file) return;
      guardarCampos();
      nova = { blob: file, hash: await sha256Bytes(file) };
      desenhar();
    };
    $app.querySelector('#av-salvar').onclick = async () => {
      guardarCampos();
      if (!av.assinatura_hash && !nova) { alert('Assine (ou envie a imagem da assinatura) antes de salvar.'); return; }
      const b = $app.querySelector('#av-salvar'); b.disabled = true; b.textContent = 'Salvando…';
      try {
        const dados = { nome: av.nome, funcao: av.funcao };
        if (nova) Object.assign(dados, { base64: await blobParaBase64(nova.blob), hash: nova.hash });
        estado.apoio.avaliador = await api('config.avaliador_salvar', dados);
        avisar('Salvo. As próximas FAES saem com estes dados e esta assinatura.');
        telaConfig();
      } catch (err) { alert(err.message); b.disabled = false; b.textContent = 'Salvar'; }
    };
  };
  desenhar();
}

// ---------------------------------------------------------------------------

async function iniciarPainel() {
  try { await carregarBase(); } catch (e) { if (estado.sessao) moldura('agenda', `<div class="erro">${esc(e.message)}</div>`); return; }
  telaAgenda();
}

if (estado.sessao && estado.sessao.token) iniciarPainel(); else telaLogin();

// ---------------------------------------------------------------------------
// Configurações: dados da empresa (cabeçalho e rodapé da FAES), logomarca e mensagem ao cliente (Prompt 4)

const CAMPOS_EMP = [
  ['razao_social', 'Razão social', 'text'], ['nome_fantasia', 'Nome fantasia', 'text'], ['cnpj', 'CNPJ', 'text'],
  ['endereco', 'Endereço (rua/avenida)', 'text'], ['numero', 'Número', 'text'], ['complemento', 'Complemento', 'text'],
  ['bairro', 'Bairro', 'text'], ['municipio', 'Município', 'text'], ['uf', 'UF', 'text'], ['cep', 'CEP', 'text'],
  ['telefone', 'Telefone', 'tel'], ['whatsapp', 'WhatsApp', 'tel'], ['email', 'E-mail', 'email'], ['site', 'Site', 'text'],
  ['nome_exibicao', 'Nome usado nos documentos', 'text'],
  ['licenca_sanitaria', 'Alvará Sanitário nº (com o órgão)', 'text'], ['licenca_sanitaria_validade', 'Validade do Alvará Sanitário', 'date'],
  ['cadastro_estadual', 'Cadastro Estadual (VISA/SESA-ES) nº', 'text'], ['cadastro_estadual_inicio', 'Cadastro Estadual — início da vigência', 'date'],
  ['cadastro_estadual_validade', 'Cadastro Estadual — fim da vigência', 'date'],
  ['licenca_ambiental', 'Licença Ambiental (LMR) nº', 'text'], ['licenca_ambiental_validade', 'Validade da Licença Ambiental (LMR)', 'date'],
  ['inscricao_municipal', 'Inscrição municipal', 'text'], ['instagram', 'Instagram', 'text'],
  ['telefone_ceatox', 'Telefone do Centro de Informação Toxicológica (sai no rodapé da FAES)', 'tel']
];

function desenharEmpresa() {
  const alvo = document.getElementById('sec-empresa');
  if (!alvo) return;
  const emp = estado.apoio.empresa || {};
  const msg = (estado.apoio.textos && estado.apoio.textos.mensagem_cliente) || '';
  const cuidados = (estado.apoio.textos && estado.apoio.textos.cuidados_cliente) || '';
  const ncs = (estado.apoio.textos && estado.apoio.textos.caixa_nao_conformidades) || '';
  const semNc = (estado.apoio.textos && estado.apoio.textos.caixa_sem_nao_conformidade) || '';
  const T = estado.apoio.textos || {};
  const TEXTOS_CAIXA = [
    ['caixa_procedimento', 'Memorial — procedimento padrão (caixa d\'água)', 16],
    ['cisterna_procedimento', 'Memorial — procedimento padrão (cisterna)', 16],
    ['caixa_informativo_texto', 'Informativo pós-serviço — texto fixo', 4],
    ['caixa_garantia', 'Garantia (caixa d\'água e cisterna)', 4]
  ];
  alvo.innerHTML = `
    <section class="bloco">
      <h3>Dados da empresa (cabeçalho e rodapé da FAES)</h3>
      ${avisosLicencas(emp)}
      <p class="suave">Preencha com os dados oficiais. Campo vazio não aparece no PDF.</p>
      <div class="grade-2">${CAMPOS_EMP.map(([k, r, t]) => `<label class="campo"><span>${esc(r)}</span><input type="${t}" data-emp="${k}" value="${esc(emp[k] || '')}"></label>`).join('')}</div>
      <button type="button" class="btn btn-verde" id="emp-salvar">Salvar dados da empresa</button>
    </section>
    <section class="bloco">
      <h3>Logomarca (cabeçalho da FAES)</h3>
      <div class="assinatura-cadastrada">${emp.logo_data_url ? `<img alt="Logomarca" src="${emp.logo_data_url}">` : '<p class="suave">Sem logomarca: o PDF usa o ícone provisório.</p>'}</div>
      <label class="btn btn-claro arquivo">${emp.logo_data_url ? 'Trocar logomarca' : 'Enviar logomarca'} (PNG ou JPG)<input type="file" accept="image/png,image/jpeg" id="emp-logo" hidden></label>
    </section>
    <section class="bloco">
      <h3>Cuidados antes, durante e depois do controle de pragas</h3>
      <p class="suave">Sai em todas as FAES, depois do comprovante de execução. Um parágrafo por linha, no formato <b>TÍTULO — texto</b> (o título sai em negrito). Vale para as FAES começadas depois de salvar.</p>
      <label class="campo"><textarea rows="14" id="emp-cuidados">${esc(cuidados)}</textarea></label>
      <button type="button" class="btn btn-verde" id="emp-cuidados-salvar">Salvar cuidados</button>
    </section>
    <section class="bloco">
      <h3>Caixa d'água e cisterna — não conformidades e ação corretiva</h3>
      <p class="suave">Lista padrão do informativo pós-serviço. Uma por linha, no formato <b>NÃO CONFORMIDADE → AÇÃO CORRETIVA</b>. Na OS ou no celular, escolhe-se uma ou mais e o texto pode ser ajustado. <b>[data + 6 meses]</b> é preenchida sozinha.</p>
      <label class="campo"><textarea rows="14" id="emp-ncs">${esc(ncs)}</textarea></label>
      <label class="campo"><span>Texto quando nenhuma for marcada</span><input id="emp-semnc" value="${esc(semNc)}"></label>
      <button type="button" class="btn btn-verde" id="emp-ncs-salvar">Salvar lista</button>
    </section>
    <section class="bloco">
      <h3>Caixa d'água e cisterna — textos do memorial, informativo e garantia</h3>
      <p class="suave">Preenchidos sozinhos no documento: <b>[data]</b>, <b>[quantidade]</b>, <b>[material]</b>, <b>[capacidade]</b>, <b>[endereço]</b> e <b>[data + 6 meses]</b>.</p>
      ${TEXTOS_CAIXA.map(([k, r, l]) => `<label class="campo"><span>${esc(r)}</span><textarea rows="${l}" data-texto="${k}">${esc(T[k] || '')}</textarea></label>
        <button type="button" class="btn btn-pequeno btn-claro" data-salvar-texto="${k}">Salvar este texto</button>`).join('')}
    </section>
    <section class="bloco">
      <h3>Mensagem enviada ao cliente com o PDF</h3>
      <p class="suave">{cliente}, {numero} e {data} são trocados automaticamente.</p>
      <label class="campo"><textarea rows="3" id="emp-msg">${esc(msg)}</textarea></label>
      <button type="button" class="btn btn-verde" id="emp-msg-salvar">Salvar mensagem</button>
    </section>`;
  alvo.querySelector('#emp-salvar').onclick = async e => {
    const dados = {};
    alvo.querySelectorAll('[data-emp]').forEach(el => { dados[el.dataset.emp] = el.value.trim(); });
    e.target.disabled = true;
    try { Object.assign(estado.apoio.empresa, await api('config.empresa_salvar', dados)); avisar('Dados da empresa salvos. Saem nas próximas FAES.'); }
    catch (err) { alert(err.message); }
    e.target.disabled = false;
  };
  alvo.querySelector('#emp-logo').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { alert('Imagem grande demais (máximo 2 MB).'); return; }
    try {
      avisar('Enviando a logomarca…', 15000);
      const r = await api('config.logo_salvar', { base64: await blobParaBase64(file) });
      estado.apoio.empresa.logo_data_url = r.logo_data_url;
      avisar('Logomarca salva.'); desenharEmpresa();
    } catch (err) { alert(err.message); }
  };
  alvo.querySelectorAll('[data-salvar-texto]').forEach(b => b.onclick = async () => {
    const k = b.dataset.salvarTexto;
    b.disabled = true;
    try {
      const r = await api('config.texto_salvar', { chave: k, texto: alvo.querySelector(`[data-texto="${k}"]`).value });
      estado.apoio.textos[k] = r.texto; avisar('Texto salvo.');
    } catch (err) { alert(err.message); }
    b.disabled = false;
  });
  alvo.querySelector('#emp-ncs-salvar').onclick = async e => {
    const linhas = alvo.querySelector('#emp-ncs').value.split('\n').map(l => l.trim()).filter(Boolean);
    const ruins = linhas.filter(l => !l.includes('→'));
    if (ruins.length) { alert('Cada linha precisa ter "→" separando a não conformidade da ação corretiva. Confira:\n\n' + ruins.join('\n')); return; }
    e.target.disabled = true;
    try {
      const r1 = await api('config.texto_salvar', { chave: 'caixa_nao_conformidades', texto: linhas.join('\n') });
      const r2 = await api('config.texto_salvar', { chave: 'caixa_sem_nao_conformidade', texto: alvo.querySelector('#emp-semnc').value });
      estado.apoio.textos.caixa_nao_conformidades = r1.texto; estado.apoio.textos.caixa_sem_nao_conformidade = r2.texto;
      avisar('Lista salva (' + linhas.length + ' itens).');
    } catch (err) { alert(err.message); }
    e.target.disabled = false;
  };
  alvo.querySelector('#emp-cuidados-salvar').onclick = async e => {
    e.target.disabled = true;
    try {
      const r = await api('config.texto_salvar', { chave: 'faes_cuidados_cliente', texto: alvo.querySelector('#emp-cuidados').value });
      estado.apoio.textos.cuidados_cliente = r.texto; avisar('Cuidados salvos. Valem para as próximas FAES.');
    } catch (err) { alert(err.message); }
    e.target.disabled = false;
  };
  alvo.querySelector('#emp-msg-salvar').onclick = async e => {
    e.target.disabled = true;
    try {
      const r = await api('config.mensagem_salvar', { texto: alvo.querySelector('#emp-msg').value });
      estado.apoio.textos.mensagem_cliente = r.texto; avisar('Mensagem salva.');
    } catch (err) { alert(err.message); }
    e.target.disabled = false;
  };
}

// ---------------------------------------------------------------------------
// Lançar OS — FAES de caixa d'água/cisterna e comprovante de jardinagem (Raízes Naturais)

function htmlCaixaPainel() {
  const cisterna = form.servico_reservatorio === 'cisterna';
  const cat = catalogoNc();
  return `<section class="bloco">
      <h3>Reservatórios</h3>
      <div class="campo ${marca('servico_reservatorio')}" data-bloco="servico_reservatorio"><span>Serviço * ${botaoConferir('servico_reservatorio')}</span><div class="opcoes duas">
        <label class="opcao"><input type="radio" name="reserv" data-f="servico_reservatorio" value="caixa" ${!cisterna ? 'checked' : ''}> Caixa d'água</label>
        <label class="opcao"><input type="radio" name="reserv" data-f="servico_reservatorio" value="cisterna" ${cisterna ? 'checked' : ''}> Cisterna</label></div></div>
      <div class="${marca('reservatorios')}" data-bloco="reservatorios">${botaoConferir('reservatorios')}
      ${form.reservatorios.map((r, i) => `<div class="grade-reserv">
        <label class="campo"><span>Identificação</span><input data-rp="${i}" data-k="identificacao" value="${esc(r.identificacao)}" placeholder="ex.: Caixa 1 — cobertura bloco A"></label>
        <label class="campo"><span>Material *</span><select data-rp="${i}" data-k="material">${MATERIAIS.map(m => `<option ${r.material === m ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
        <label class="campo"><span>Capacidade (L) *</span><input inputmode="decimal" data-rp="${i}" data-k="capacidade_l" value="${esc(fmtNum(r.capacidade_l))}"></label>
        <label class="campo"><span>Qtde *</span><input inputmode="numeric" data-rp="${i}" data-k="quantidade" value="${esc(r.quantidade)}"></label>
        <button type="button" class="btn btn-pequeno btn-claro" data-rp-del="${i}">Remover</button>
      </div>`).join('') || '<p class="aviso-laranja">Inclua pelo menos um reservatório.</p>'}</div>
      <button type="button" class="btn btn-claro" id="btn-add-res">+ Reservatório</button>
      ${cisterna ? `<h3>NR-33 — espaço confinado</h3><p class="suave">O nº da permissão de entrada (PET) é informado pelo técnico no local. A medição da atmosfera fica na PET em papel.</p>
        <div class="grade-2">${campo('nr33_supervisor', 'Supervisor de entrada *')}${campo('nr33_vigia', 'Vigia *')}</div>` : ''}
    </section>
    <section class="bloco">
      <h3>Não conformidades já conhecidas (opcional)</h3>
      <p class="suave">Marque se já sabe de alguma. O técnico confirma, marca outras e ajusta o texto no local.</p>
      <div class="opcoes ${marca('nao_conformidades')}" data-bloco="nao_conformidades">${botaoConferir('nao_conformidades')}
        ${cat.map((c, i) => `<label class="opcao"><input type="checkbox" data-ncp="${i}" ${form.nao_conformidades.some(n => n.titulo === c.titulo) ? 'checked' : ''}> ${esc(c.titulo)}</label>`).join('')}</div>
    </section>`;
}


function htmlJardimPainel() {
  const ap = estado.apoio;
  const marcados = String(form.tipos_servico || '').split(';').map(x => x.trim()).filter(Boolean);
  return `<section class="bloco">
      <h3>Comprovante de jardinagem — Raízes Naturais</h3>
      <div class="campo ${marca('tipos_servico')}" data-bloco="tipos_servico"><span>Serviço(s) * ${botaoConferir('tipos_servico')}</span><div class="opcoes grade-opcoes">
        ${(ap.servicos_jardim || []).map(sv => `<label class="opcao"><input type="checkbox" data-jardim="${esc(sv)}" ${marcados.includes(sv) ? 'checked' : ''}> ${esc(sv)}</label>`).join('')}</div></div>
      ${campo('descricao_servico', 'Descrição do serviço / local a tratar', { longo: true })}
      ${campo('area_total_m2', 'Área aproximada (m²)', { modo: 'decimal' })}
      <label class="campo ${marca('residuos_destino')}" data-bloco="residuos_destino"><span>Destino dos resíduos verdes * ${botaoConferir('residuos_destino')}</span>
        <select data-f="residuos_destino"><option value="">Escolha…</option>${(ap.residuos_destinos || []).map(r => `<option ${form.residuos_destino === r ? 'selected' : ''}>${esc(r)}</option>`).join('')}</select></label>
      ${campo('autorizacao_prefeitura', 'Autorização da prefeitura nº (corte ou supressão de árvores — só aparece no PDF se preenchido)')}
    </section>`;
}

// ---------------------------------------------------------------------------
// Configurações: Raízes Naturais (cabeçalho do comprovante de jardinagem)

const CAMPOS_RAIZES = [
  ['razao_social', 'Razão social', 'text'], ['nome_fantasia', 'Nome fantasia', 'text'], ['cnpj', 'CNPJ', 'text'], ['inscricao_municipal', 'Inscrição municipal', 'text'],
  ['endereco', 'Endereço (rua/avenida)', 'text'], ['numero', 'Número', 'text'], ['complemento', 'Complemento', 'text'], ['bairro', 'Bairro', 'text'],
  ['municipio', 'Município', 'text'], ['uf', 'UF', 'text'], ['cep', 'CEP', 'text'], ['telefone', 'Telefone', 'tel'], ['whatsapp', 'WhatsApp', 'tel'],
  ['email', 'E-mail', 'email'], ['instagram', 'Instagram', 'text']
];

function desenharRaizes() {
  const alvo = document.getElementById('sec-raizes');
  if (!alvo) return;
  const emp = (estado.apoio.emissores && estado.apoio.emissores.raizes) || {};
  const T = estado.apoio.textos || {};
  alvo.innerHTML = `
    <section class="bloco">
      <h3>Raízes Naturais — dados do comprovante de jardinagem</h3>
      <div class="grade-2">${CAMPOS_RAIZES.map(([k, r, t]) => `<label class="campo"><span>${esc(r)}</span><input type="${t}" data-rz="${k}" value="${esc(emp[k] || '')}"></label>`).join('')}</div>
      <button type="button" class="btn btn-verde" id="rz-salvar">Salvar dados da Raízes Naturais</button>
      <h3>Logomarca da Raízes Naturais</h3>
      <div class="assinatura-cadastrada">${emp.logo_data_url ? `<img alt="Logomarca Raízes Naturais" src="${emp.logo_data_url}">` : '<p class="suave">Sem logomarca: o comprovante sai sem imagem no cabeçalho.</p>'}</div>
      <label class="btn btn-claro arquivo">${emp.logo_data_url ? 'Trocar logomarca' : 'Enviar logomarca'} (PNG ou JPG)<input type="file" accept="image/png,image/jpeg" id="rz-logo" hidden></label>
      <h3>Declaração do cliente (comprovante)</h3>
      <label class="campo"><textarea rows="3" id="rz-decl">${esc(T.jardim_declaracao_cliente || '')}</textarea></label>
      <button type="button" class="btn btn-pequeno btn-claro" data-rz-texto="jardim_declaracao_cliente" data-de="rz-decl">Salvar declaração</button>
      <h3>Mensagem enviada com o PDF do comprovante</h3>
      <label class="campo"><textarea rows="3" id="rz-msg">${esc(T.jardim_mensagem_cliente || '')}</textarea></label>
      <button type="button" class="btn btn-pequeno btn-claro" data-rz-texto="jardim_mensagem_cliente" data-de="rz-msg">Salvar mensagem</button>
    </section>`;
  alvo.querySelector('#rz-salvar').onclick = async e => {
    const dados = { emissor: 'raizes' };
    alvo.querySelectorAll('[data-rz]').forEach(el => { dados[el.dataset.rz] = el.value.trim(); });
    e.target.disabled = true;
    try { Object.assign(estado.apoio.emissores.raizes, await api('config.empresa_salvar', dados)); avisar('Dados da Raízes Naturais salvos.'); }
    catch (err) { alert(err.message); }
    e.target.disabled = false;
  };
  alvo.querySelector('#rz-logo').onchange = async e => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { alert('Imagem grande demais (máximo 2 MB).'); return; }
    try {
      avisar('Enviando a logomarca…', 15000);
      const r = await api('config.logo_salvar', { emissor: 'raizes', base64: await blobParaBase64(file) });
      estado.apoio.emissores.raizes.logo_data_url = r.logo_data_url;
      avisar('Logomarca da Raízes Naturais salva.'); desenharRaizes();
    } catch (err) { alert(err.message); }
  };
  alvo.querySelectorAll('[data-rz-texto]').forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api('config.texto_salvar', { chave: b.dataset.rzTexto, texto: alvo.querySelector('#' + b.dataset.de).value });
      estado.apoio.textos[b.dataset.rzTexto] = r.texto; avisar('Texto salvo.');
    } catch (err) { alert(err.message); }
    b.disabled = false;
  });
}

// ---------------------------------------------------------------------------
// Configurações do RT: só ele cadastra e autoriza a própria assinatura

async function telaConfigRt() {
  moldura('config', '<p class="carregando">Carregando…</p>');
  let m;
  try { m = await api('config.minha_assinatura'); } catch (e) { moldura('config', `<div class="erro">${esc(e.message)}</div>`); return; }
  let nova = null;
  const desenhar = () => {
    moldura('config', `
      <h2 class="secao">Minha assinatura — Responsável Técnico</h2>
      <section class="bloco">
        <p><b>${esc(m.nome)}</b>${m.registro_conselho ? ' — ' + esc(m.registro_conselho) : ''}</p>
        <div class="assinatura-cadastrada">${nova ? '<img id="rt-img-nova" alt="Assinatura nova">'
          : m.assinatura_png_base64 ? `<img alt="Assinatura autorizada" src="data:image/png;base64,${m.assinatura_png_base64}">` : '<p class="falta">Nenhuma assinatura autorizada ainda: as FAES saem com o seu nome e registro, sem assinatura.</p>'}</div>
        <p class="suave">${m.autorizada_em && !nova ? 'Autorizada por você em ' + fmtData(m.autorizada_em) + '.' : ''}</p>
        <div class="acoes linha">
          <button type="button" class="btn btn-claro" id="rt-assinar">Assinar no quadro</button>
          <label class="btn btn-claro arquivo">Enviar imagem (PNG)<input type="file" accept="image/png" id="rt-arquivo" hidden></label>
        </div>
        <label class="opcao"><input type="checkbox" id="rt-autorizo"> ${esc(m.texto_autorizacao)}</label>
        <button type="button" class="btn btn-verde" id="rt-salvar">Salvar e autorizar</button>
      </section>`);
    if (nova) $app.querySelector('#rt-img-nova').src = URL.createObjectURL(nova.blob);
    $app.querySelector('#rt-assinar').onclick = async () => {
      const r = await pedirAssinatura({ titulo: 'Minha assinatura (Responsável Técnico)', pedirNome: false, nome: m.nome });
      if (r) { nova = { blob: r.blob, hash: await sha256Bytes(r.blob) }; desenhar(); }
    };
    $app.querySelector('#rt-arquivo').onchange = async e => {
      const file = e.target.files[0];
      if (file) { nova = { blob: file, hash: await sha256Bytes(file) }; desenhar(); }
    };
    $app.querySelector('#rt-salvar').onclick = async e => {
      if (!nova) { alert('Assine no quadro ou envie a imagem da assinatura.'); return; }
      if (!$app.querySelector('#rt-autorizo').checked) { alert('Marque a autorização de uso da assinatura.'); return; }
      e.target.disabled = true;
      try {
        await api('config.minha_assinatura_salvar', { base64: await blobParaBase64(nova.blob), hash: nova.hash, autorizo: true });
        avisar('Assinatura autorizada. Ela passa a sair nas próximas FAES.');
        telaConfigRt();
      } catch (err) { alert(err.message); e.target.disabled = false; }
    };
  };
  desenhar();
}

/** Aviso quando faltam 90 dias (ou menos) para vencer uma licença; o alvará deve ser protocolado 60 dias antes. */
function avisosLicencas(emp) {
  const hojeIso = hoje();
  const dias = iso => Math.round((new Date(iso + 'T12:00:00Z') - new Date(hojeIso + 'T12:00:00Z')) / 86400000);
  const menos = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
  const itens = [
    ['Alvará Sanitário', emp.licenca_sanitaria_validade, true],
    ['Cadastro Estadual (VISA/SESA-ES)', emp.cadastro_estadual_validade, false],
    ['Licença Ambiental (LMR)', emp.licenca_ambiental_validade, false]
  ].filter(([, v]) => /^\d{4}-\d{2}-\d{2}$/.test(v || ''));
  const avisos = itens.map(([nome, v, alvara]) => {
    const n = dias(v);
    if (n > 90) return '';
    const limite = menos(v, 60);
    const protocolo = !alvara ? '' : (limite < hojeIso
      ? ` O prazo para protocolar a renovação (60 dias antes, ${fmtData(limite)}) já passou: <b>protocolar imediatamente</b>.`
      : ` Protocolar a renovação até <b>${fmtData(limite)}</b> (60 dias antes).`);
    return n < 0 ? `<p class="erro">⚠ ${esc(nome)} <b>vencido</b> desde ${fmtData(v)}.${protocolo}</p>`
      : `<p class="aviso-laranja">⚠ ${esc(nome)} vence em <b>${n} dia(s)</b> (${fmtData(v)}).${protocolo}</p>`;
  }).join('');
  const semData = [['Alvará Sanitário', emp.licenca_sanitaria, emp.licenca_sanitaria_validade], ['Licença Ambiental (LMR)', emp.licenca_ambiental, emp.licenca_ambiental_validade]]
    .filter(([, num, v]) => !num || !v).map(([nome]) => nome);
  return avisos + (semData.length ? `<p class="suave">Sem número ou validade cadastrados: ${esc(semData.join(', '))}.</p>` : '');
}
