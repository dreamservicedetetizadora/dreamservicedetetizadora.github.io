// Aplicativo do técnico — Dream Service.
// Regra principal: NUNCA perder um registro. Tudo que o técnico faz vai primeiro para a fila
// guardada no celular (IndexedDB) e só sai da fila quando o servidor confirmar o recebimento.
import { chamarApi, ErroRede } from './api.js';
import * as db from './db.js';
import { telaFaes, iniciarFaes, faesDaOs, garantirNumeros, garantirNumerosComprovante, numerosRestantes, bloqueiosDaOs, descartarRascunhoAntigo } from './faes.js';

const VERSAO_APP = '0.6.1';
const RECARREGAR_APOIO_MS = 6 * 60 * 60 * 1000; // produtos/frases/modelos: a cada 6 horas (ou no Atualizar)
const FUSO = 'America/Sao_Paulo';
const INTERVALO_SINC_MS = 60 * 1000;
const RECARREGAR_LISTA_MS = 5 * 60 * 1000;

const estado = {
  sessao: null,        // { token, expira_em, usuario }
  servicos: null,      // { hoje, gerado_em, baixado_em, servicos: [...] }
  fila: [],
  tela: { nome: 'carregando' },
  sincronizando: false,
  ultimaFalhaRede: '',
  apoio: null,         // dados da FAES (produtos, pragas, frases, modelos, textos)
  numerosRestantes: 0,
  faesPorOs: {},       // os_id → FAES local mais recente
  aviso: ''
};

const $app = document.getElementById('app');

// ---------------------------------------------------------------------------
// Utilidades de texto e data

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hojeAparelho = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) ? s.split('-').reverse().join('/') : (s || '');
const fmtHora = iso => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
const fmtDataHora = iso => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
function diaSemana(s) {
  const d = new Date(s + 'T12:00:00Z');
  const nome = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' }).format(d);
  return nome.charAt(0).toUpperCase() + nome.slice(1);
}
const NOME_STATUS = { agendada: 'Agendada', em_andamento: 'Em andamento', visita_concluida: 'Visita concluída', cancelada: 'Cancelada' };

function enderecoTexto(l = {}) {
  const linha1 = [l.endereco, l.numero].filter(Boolean).join(', ');
  const partes = [linha1, l.complemento, l.bairro, [l.municipio, l.uf].filter(Boolean).join('/')].filter(Boolean);
  return partes.join(' — ');
}
function linkMapa(l = {}) {
  const q = (l.latitude && l.longitude)
    ? `${l.latitude},${l.longitude}`
    : [[l.endereco, l.numero].filter(Boolean).join(', '), l.bairro, l.municipio, l.uf, l.cep].filter(Boolean).join(', ');
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
}
const linkTelefone = t => 'tel:' + String(t || '').replace(/[^\d+]/g, '');

let timerToast = null;
function avisar(msg, ms = 4000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(timerToast);
  timerToast = setTimeout(() => { t.hidden = true; }, ms);
}

// ---------------------------------------------------------------------------
// Fila de envio

const minhaFila = () => estado.fila.filter(i => estado.sessao && i.usuario_id === estado.sessao.usuario.id);
const pendentes = () => minhaFila().filter(i => i.situacao === 'pendente');
const comErro = () => minhaFila().filter(i => i.situacao === 'erro');

async function recarregarFila() {
  estado.fila = (await db.filaListar()).sort((a, b) => a.id - b.id);
}

async function enfileirar(acao, dados, descricao, arquivoLocal) {
  await db.filaAdicionar({ usuario_id: estado.sessao.usuario.id, acao, dados, descricao, arquivo_local: arquivoLocal || '' });
  await recarregarFila();
}

/** OS com os registros ainda não enviados aplicados por cima (o técnico vê o que fez, mesmo offline). */
function osComPendencias(os) {
  const r = { ...os, pendente: {} };
  for (const item of minhaFila()) {
    if (item.acao !== 'os.registrar_presenca' || item.dados.os_id !== os.id) continue;
    const campo = item.dados.tipo + '_em';
    if (!r[campo]) {
      r[campo] = item.dados.em;
      r.pendente[item.dados.tipo] = item.situacao; // 'pendente' ou 'erro'
      if (item.dados.tipo === 'chegada' && r.status === 'agendada') r.status = 'em_andamento';
      if (item.dados.tipo === 'saida') r.status = 'visita_concluida';
    }
  }
  return r;
}

// ---------------------------------------------------------------------------
// Sincronização

function sessaoExpirou() {
  estado.sessao = { ...estado.sessao, token: '' };
  db.kvGravar('sessao', estado.sessao);
  telaLogin('Sua sessão expirou. Entre de novo com usuário e PIN. Os registros que ainda não foram enviados continuam guardados no celular.');
}

/** Arquivo guardado no celular → texto base64 (para ir dentro do JSON). */
function blobParaBase64(blob) {
  return new Promise((resolve, reject) => {
    const leitor = new FileReader();
    leitor.onload = () => resolve(String(leitor.result).split(',')[1] || '');
    leitor.onerror = () => reject(leitor.error);
    leitor.readAsDataURL(blob);
  });
}

async function enviarFila() {
  for (const item of pendentes()) {
    let r, dados = item.dados;
    if (item.arquivo_local) {
      const arq = await db.arquivoObter(item.arquivo_local);
      if (!arq) {
        await db.filaAtualizar({ ...item, situacao: 'erro', erro: 'Arquivo não encontrado no celular.' });
        continue;
      }
      dados = { ...item.dados, base64: await blobParaBase64(arq.blob) };
    }
    try {
      r = await chamarApi(item.acao, dados, estado.sessao.token, item.arquivo_local ? 90000 : 30000);
    } catch (e) {
      if (e instanceof ErroRede) { estado.ultimaFalhaRede = e.message; return false; }
      throw e;
    }
    if (r.ok) {
      await db.filaRemover(item.id);
      aplicarRespostaPresenca(item, r.dados);
      if (item.acao === 'faes.enviar_pdf') await marcarPdfEnviado(item.dados.faes_id, r.dados);
      continue;
    }
    const codigo = r.erro && r.erro.codigo;
    if (codigo === 'NAO_AUTENTICADO') { sessaoExpirou(); return false; }
    if (codigo === 'OCUPADO' || codigo === 'ERRO_INTERNO') { estado.ultimaFalhaRede = r.erro.mensagem; return false; }
    if (codigo === 'FAES_NAO_ENVIADA') {
      // A FAES deste arquivo ainda não chegou. Se ela foi recusada, o arquivo também fica parado (sem travar o resto).
      const faesComErro = minhaFila().some(i => i.acao === 'faes.enviar' && i.situacao === 'erro' && i.dados.conteudo.id === item.dados.faes_id);
      if (!faesComErro) { estado.ultimaFalhaRede = r.erro.mensagem; return false; }
    }
    // Recusado pelo servidor (ex.: OS cancelada). Fica marcado para o técnico ver; não some sozinho.
    await db.filaAtualizar({ ...item, situacao: 'erro', erro: r.erro ? r.erro.mensagem : 'Recusado pelo servidor' });
  }
  return true;
}

function aplicarRespostaPresenca(item, dados) {
  if (item.acao !== 'os.registrar_presenca' || !estado.servicos) return;
  const os = estado.servicos.servicos.find(s => s.id === item.dados.os_id);
  if (os && dados) Object.assign(os, { status: dados.status, chegada_em: dados.chegada_em, saida_em: dados.saida_em });
  db.kvGravar('servicos', estado.servicos);
}

/** PDF chegou ao escritório: não dá mais para gerar outro (o do Drive é o oficial). */
async function marcarPdfEnviado(faesId, dados) {
  const f = await db.faesObter(faesId);
  if (f) { f.pdf_enviado = true; f.pdf_link = dados && dados.link; await db.faesGravar(f); }
}

/** Guarda no celular o croqui cadastrado de cada endereço das OS (para o PDF funcionar sem internet). */
async function guardarCroquis() {
  const vistos = new Set();
  for (const os of estado.servicos.servicos) {
    const l = os.local || {};
    if (!l.croqui_hash || vistos.has(l.croqui_hash)) continue;
    vistos.add(l.croqui_hash);
    const id = 'croqui:' + l.croqui_hash;
    if (await db.arquivoObter(id)) continue;
    try {
      const r = await chamarApi('locais_cliente.obter_croqui', { local_id: l.id }, estado.sessao.token, 60000);
      if (!r.ok) continue;
      const bytes = Uint8Array.from(atob(r.dados.base64), ch => ch.charCodeAt(0));
      const tipo = bytes[0] === 0x89 ? 'image/png' : 'image/jpeg';
      await db.arquivoGravar({ id, blob: new Blob([bytes], { type: tipo }), hash: l.croqui_hash, tipo: 'croqui' });
    } catch (e) { if (!(e instanceof ErroRede)) console.warn('Croqui:', e.message); return; }
  }
}

async function baixarServicos() {
  let r;
  try {
    r = await chamarApi('os.meus_servicos', {}, estado.sessao.token);
  } catch (e) {
    if (e instanceof ErroRede) { estado.ultimaFalhaRede = e.message; return; }
    throw e;
  }
  if (!r.ok) {
    if (r.erro.codigo === 'NAO_AUTENTICADO') return sessaoExpirou();
    estado.ultimaFalhaRede = r.erro.mensagem;
    return;
  }
  estado.servicos = { ...r.dados, baixado_em: new Date().toISOString() };
  await db.kvGravar('servicos', estado.servicos);
  await guardarCroquis();
  estado.ultimaFalhaRede = '';
}

/** Produtos, pragas, frases e modelos (para a FAES offline) + bloco de números de FAES. */
async function baixarApoioEReservarNumeros(forcar) {
  const velho = !estado.apoio || Date.now() - new Date(estado.apoio.baixado_em || 0).getTime() > RECARREGAR_APOIO_MS;
  try {
    if (forcar || velho) {
      const r = await chamarApi('faes.dados_apoio', {}, estado.sessao.token);
      if (r.ok) {
        estado.apoio = { ...r.dados, baixado_em: new Date().toISOString() };
        await db.kvGravar('apoio', estado.apoio);
      } else if (r.erro.codigo === 'NAO_AUTENTICADO') return sessaoExpirou();
    }
    await garantirNumeros(chamarApi, estado.sessao, Number((estado.apoio && estado.apoio.textos && estado.apoio.textos.numero_minimo) || 0));
    // comprovante de jardinagem (Raízes Naturais): só reserva números se houver OS desse tipo
    const temJardim = estado.servicos && estado.servicos.servicos.some(o => o.faes_previa && o.faes_previa.tipo_documento === 'comprovante_jardim');
    if (temJardim) await garantirNumerosComprovante(chamarApi, estado.sessao);
    estado.numerosRestantes = await numerosRestantes(estado.sessao.usuario.id);
  } catch (e) {
    if (!(e instanceof ErroRede)) console.warn('Dados da FAES / números:', e.message);
  }
}

async function sincronizar({ forcarLista = false } = {}) {
  if (estado.sincronizando || !estado.sessao || !estado.sessao.token) return;
  estado.sincronizando = true;
  redesenhar();
  try {
    await recarregarFila();
    const filaOk = await enviarFila();
    await recarregarFila();
    if (!estado.sessao.token) return; // sessão expirou no meio
    const velha = !estado.servicos || Date.now() - new Date(estado.servicos.baixado_em || 0).getTime() > RECARREGAR_LISTA_MS
      || estado.servicos.hoje !== hojeAparelho();
    if (filaOk && (forcarLista || velha)) await baixarServicos();
    if (filaOk && estado.sessao.token) await baixarApoioEReservarNumeros(forcarLista);
  } catch (e) {
    console.error(e);
    estado.ultimaFalhaRede = 'Erro inesperado: ' + e.message;
  } finally {
    estado.sincronizando = false;
    redesenhar();
  }
}

// ---------------------------------------------------------------------------
// Cheguei / Saí

function pegarLocalizacao(tempoLimite = 15000) {
  return new Promise(resolve => {
    if (!('geolocation' in navigator)) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      p => resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude, precisao_m: p.coords.accuracy }),
      () => resolve(null),
      { enableHighAccuracy: true, timeout: tempoLimite, maximumAge: 60000 }
    );
  });
}

async function registrarPresenca(osId, tipo, botao) {
  const os = estado.servicos.servicos.find(s => s.id === osId);
  const nome = os ? os.cliente.nome : '';
  const pergunta = tipo === 'chegada' ? `Confirmar CHEGADA em:\n${nome}?` : `Confirmar SAÍDA de:\n${nome}?`;
  if (!confirm(pergunta)) return;

  const em = new Date().toISOString(); // a hora vale do toque no botão, não do envio
  botao.disabled = true;
  botao.textContent = 'Pegando a localização…';
  const loc = await pegarLocalizacao();
  await enfileirar('os.registrar_presenca', {
    os_id: osId, tipo, em,
    latitude: loc ? loc.latitude : '', longitude: loc ? loc.longitude : '', precisao_m: loc ? Math.round(loc.precisao_m) : ''
  }, `${tipo === 'chegada' ? 'Chegada' : 'Saída'} — ${nome}`);

  avisar(`${tipo === 'chegada' ? 'Chegada' : 'Saída'} registrada às ${fmtHora(em)}${loc ? '' : ' (sem localização)'}.`);
  redesenhar();
  sincronizar();
}

// ---------------------------------------------------------------------------
// Telas

async function carregarFaesLocais() {
  const mapa = {};
  for (let f of await db.faesListar()) {
    f = await descartarRascunhoAntigo(f); // rascunhos da versão de 8 etapas
    if (!f) continue;
    if (!mapa[f.os_id] || mapa[f.os_id].criada_em < f.criada_em) mapa[f.os_id] = f;
  }
  estado.faesPorOs = mapa;
}

// O formulário da FAES NÃO é redesenhado pela sincronização (não pode tirar o foco de quem está digitando).
async function redesenhar() {
  if (estado.tela.nome === 'lista') { await carregarFaesLocais(); telaLista(); }
  else if (estado.tela.nome === 'os') { await carregarFaesLocais(); telaOs(estado.tela.osId); }
  else if (estado.tela.nome === 'faes') {
    const f = await db.faesObter(estado.tela.faesId);
    if (f && f.status !== 'rascunho') telaFaes(appFaes(), f.id);
  }
}

/** O que a tela da FAES precisa do aplicativo. */
function appFaes() {
  return {
    estado, $app, avisar, enfileirar, pegarLocalizacao, descricaoAparelho, registrarSaidaAutomatica,
    atualizarItemFila: async item => { await db.filaAtualizar(item); await recarregarFila(); },
    sincronizar: () => sincronizar(),
    voltar: () => history.back()
  };
}

/** Saída registrada junto com a FAES (passo 3). Não registra de novo se já houver saída. */
async function registrarSaidaAutomatica(osId, loc) {
  const bruta = estado.servicos && estado.servicos.servicos.find(s => s.id === osId);
  if (!bruta || osComPendencias(bruta).saida_em) return;
  const nome = bruta.cliente ? bruta.cliente.nome : '';
  await enfileirar('os.registrar_presenca', {
    os_id: osId, tipo: 'saida', em: new Date().toISOString(),
    latitude: loc ? loc.latitude : '', longitude: loc ? loc.longitude : '', precisao_m: loc && loc.precisao_m ? Math.round(loc.precisao_m) : ''
  }, `Saída — ${nome}`);
}

async function abrirFaes(osId, tela) {
  const os = estado.servicos.servicos.find(s => s.id === osId);
  let f = await descartarRascunhoAntigo(await faesDaOs(osId));
  if (!f) {
    const bloqueios = bloqueiosDaOs(os, estado.apoio);
    if (bloqueios.length) { alert(bloqueios.join('\n\n')); return; }
    try {
      f = await iniciarFaes(appFaes(), os);
    } catch (e) {
      alert(e.message);
      return;
    }
  }
  estado.tela = { nome: 'faes', faesId: f.id, osId };
  history.pushState({ faes: f.id }, '');
  await telaFaes(appFaes(), f.id, f.status === 'rascunho' ? tela : undefined);
  window.scrollTo(0, 0);
}

function telaLogin(mensagem = '') {
  estado.tela = { nome: 'login' };
  const ultimoUsuario = (estado.sessao && estado.sessao.usuario && estado.sessao.usuario.usuario) || '';
  $app.innerHTML = `
    <section class="login">
      <div class="marca">
        <img src="icones/icone-192.png" alt="">
        <h1>Dream Service</h1>
        <p>Aplicativo do técnico</p>
      </div>
      ${mensagem ? `<div class="erro" role="alert">${esc(mensagem)}</div>` : ''}
      <form id="form-login" novalidate>
        <label class="campo"><span>Usuário</span>
          <input name="usuario" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required value="${esc(ultimoUsuario)}">
        </label>
        <label class="campo"><span>PIN (6 números)</span>
          <input name="pin" class="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="6" autocomplete="current-password" required>
        </label>
        <button class="btn btn-gigante" type="submit">Entrar</button>
      </form>
      <p class="dica">Para entrar é preciso internet. Depois, o aplicativo funciona sem sinal.</p>
      <p class="rodape">Versão ${VERSAO_APP}</p>
    </section>`;
  const form = document.getElementById('form-login');
  form.usuario.value ? form.pin.focus() : form.usuario.focus();
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    const usuario = form.usuario.value.trim();
    const pin = form.pin.value.trim();
    if (!usuario || !/^\d{6}$/.test(pin)) return telaLogin('Informe o usuário e o PIN de 6 números.');
    const botao = form.querySelector('button');
    botao.disabled = true; botao.textContent = 'Entrando…';
    let r;
    try {
      r = await chamarApi('login', { usuario, pin, dispositivo: descricaoAparelho() });
    } catch (e) {
      return telaLogin(e instanceof ErroRede ? 'Sem internet. Conecte-se para entrar.' : 'Erro: ' + e.message);
    }
    if (!r.ok) return telaLogin(r.erro.mensagem);
    const trocouUsuario = estado.sessao && estado.sessao.usuario && estado.sessao.usuario.id !== r.dados.usuario.id;
    estado.sessao = r.dados;
    await db.kvGravar('sessao', estado.sessao);
    if (trocouUsuario) { estado.servicos = null; await db.kvApagar('servicos'); }
    estado.tela = { nome: 'lista' };
    telaLista();
    sincronizar({ forcarLista: true });
  });
}

function descricaoAparelho() {
  const ua = navigator.userAgent;
  const so = /Android [\d.]+/.exec(ua)?.[0] || (/iPhone OS [\d_]+/.exec(ua)?.[0] || '').replace(/_/g, '.') || 'navegador';
  return `App técnico ${VERSAO_APP} — ${so}`;
}

function barraSinc() {
  const qtd = pendentes().length, erros = comErro().length;
  const online = navigator.onLine;
  let classe = 'ok', titulo = 'Tudo enviado', detalhe = '';
  if (erros) { classe = 'erro'; titulo = `${erros} registro(s) com problema`; detalhe = 'Abra a OS para ver o motivo.'; }
  else if (qtd) { classe = 'pendente'; titulo = `${qtd} registro(s) pendente(s) de envio`; detalhe = online ? 'Enviando quando o sinal permitir.' : 'Vai enviar sozinho quando voltar a internet.'; }
  if (estado.sincronizando) detalhe = 'Sincronizando…';
  else if (estado.ultimaFalhaRede && online) detalhe = estado.ultimaFalhaRede;
  const baixado = estado.servicos && estado.servicos.baixado_em ? `Lista atualizada em ${fmtDataHora(estado.servicos.baixado_em)}` : 'Lista ainda não baixada';
  const conexao = !online ? 'Sem internet' : (estado.ultimaFalhaRede && !estado.sincronizando ? 'Internet instável' : 'Com internet');
  const deOutros = estado.fila.filter(i => estado.sessao && i.usuario_id !== estado.sessao.usuario.id).length;
  return `
    <div class="sinc ${classe}">
      <div class="estado">
        <strong><span class="bolinha ${online && conexao === 'Com internet' ? 'on' : 'off'}"></span>${conexao} · ${esc(titulo)}</strong>
        <span class="suave">${esc(detalhe || baixado)}</span>
        ${deOutros ? `<span class="suave">Há ${deOutros} registro(s) de outro usuário guardado(s) neste celular. Eles serão enviados quando esse usuário entrar de novo.</span>` : ''}
      </div>
      <button class="btn btn-pequeno btn-claro" id="btn-sinc" type="button" ${estado.sincronizando || !online ? 'disabled' : ''}>Atualizar</button>
    </div>`;
}

function cartaoOs(osBruta) {
  const os = osComPendencias(osBruta);
  const temPendencia = Object.keys(os.pendente).length > 0;
  return `
    <button class="cartao-os ${esc(os.status)}" type="button" data-os="${esc(os.id)}">
      <div class="linha1">
        <span class="hora">${esc(os.hora_agendada || '--:--')}</span>
        <span>
          ${temPendencia ? '<span class="etiqueta pend">Pendente de envio</span>' : ''}
          ${estado.faesPorOs[os.id] ? `<span class="etiqueta">${(estado.faesPorOs[os.id].tipo_documento === 'comprovante_jardim' ? 'Comprovante' : 'FAES') + (estado.faesPorOs[os.id].status === 'rascunho' ? ' em andamento' : ' ' + esc(estado.faesPorOs[os.id].numero_formatado) + ' ✓')}</span>` : ''}
          <span class="etiqueta ${esc(os.status)}">${esc(NOME_STATUS[os.status] || os.status)}</span>
        </span>
      </div>
      <div class="cliente-nome">${esc(os.cliente.nome_fantasia || os.cliente.nome)}</div>
      <div>${esc(os.tipos_servico || 'Serviço não informado')}</div>
      <div class="suave">${esc(enderecoTexto(os.local))}</div>
    </button>`;
}

function telaLista() {
  estado.tela = { nome: 'lista' };
  const u = estado.sessao.usuario;
  const hoje = hojeAparelho();
  const lista = estado.servicos ? estado.servicos.servicos : [];
  const atrasadas = lista.filter(s => s.data_agendada < hoje);
  const deHoje = lista.filter(s => s.data_agendada === hoje);
  const proximas = lista.filter(s => s.data_agendada > hoje);
  const porDia = {};
  proximas.forEach(s => { (porDia[s.data_agendada] = porDia[s.data_agendada] || []).push(s); });

  const listaVelha = estado.servicos && estado.servicos.hoje !== hoje;
  $app.innerHTML = `
    <header class="topo">
      <h1>Olá, ${esc(u.nome.split(' ')[0])}</h1>
      <button class="btn btn-pequeno" id="btn-sair" type="button">Sair</button>
    </header>
    ${barraSinc()}
    ${listaVelha ? `<div class="alerta-dia">Esta lista é de ${esc(fmtData(estado.servicos.hoje))}. Conecte-se à internet e toque em Atualizar.</div>` : ''}
    ${atrasadas.length ? `<h2 class="secao">Em aberto de dias anteriores</h2>${atrasadas.map(cartaoOs).join('')}` : ''}
    <h2 class="secao">Meus serviços de hoje — ${esc(fmtData(hoje))}</h2>
    ${deHoje.length ? deHoje.map(cartaoOs).join('') : `<div class="vazio">${estado.servicos ? 'Nenhum serviço para hoje.' : 'Conecte-se à internet para baixar seus serviços.'}</div>`}
    ${Object.keys(porDia).sort().map(d => `<h2 class="secao">${esc(diaSemana(d))}, ${esc(fmtData(d))}</h2>${porDia[d].map(cartaoOs).join('')}`).join('')}
    <p class="rodape">Dream Service · versão ${VERSAO_APP}</p>`;

  document.getElementById('btn-sair').onclick = sair;
  document.getElementById('btn-sinc').onclick = () => sincronizar({ forcarLista: true });
  $app.querySelectorAll('[data-os]').forEach(b => { b.onclick = () => abrirOs(b.dataset.os); });
}

function abrirOs(id) {
  estado.tela = { nome: 'os', osId: id };
  redesenhar().then(() => window.scrollTo(0, 0));
  history.pushState({ os: id }, '');
}

/** Os 3 passos da visita: 1 Cheguei · 2 Execução · 3 Assinaturas e Saí. */
function blocoVisita(os, id) {
  const situacao = t => os.pendente[t] === 'pendente' ? ' <span class="etiqueta pend">Pendente de envio</span>'
    : os.pendente[t] === 'erro' ? ' <span class="etiqueta pend">Com problema</span>'
      : (os[t + '_em'] ? ' <span class="etiqueta visita_concluida">Enviado</span>' : '');
  const f = estado.faesPorOs[id];
  const travada = f && f.status !== 'rascunho';
  const bloqueios = f ? [] : bloqueiosDaOs(os, estado.apoio);
  const passo = (n, titulo, feito, conteudo) => `<div class="passo-os ${feito ? 'feito' : ''}"><div class="passo-num">${feito ? '✓' : n}</div>
    <div class="passo-corpo"><strong>${titulo}</strong>${conteudo}</div></div>`;
  const p1 = os.chegada_em ? `<p>${esc(fmtDataHora(os.chegada_em))}${situacao('chegada')}</p>`
    : '<button class="btn btn-verde btn-gigante" id="btn-cheguei" type="button">Cheguei</button><p class="suave">Hora e localização registradas no toque, mesmo sem internet.</p>';
  let p2, p3;
  if (travada) {
    p2 = '<p>Produtos, fotos e observação registrados.</p>';
    const nd = f.tipo_documento === 'comprovante_jardim' ? 'Comprovante' : 'FAES';
    p3 = `<p>${nd} nº ${esc(f.numero_formatado)} ${nd === 'FAES' ? 'gerada e travada' : 'gerado e travado'}.</p>
      <p>Saída: ${os.saida_em ? esc(fmtDataHora(os.saida_em)) + situacao('saida') : '—'}</p>
      <button class="btn btn-claro" id="btn-ver-faes" type="button">Ver ${nd} nº ${esc(f.numero_formatado)}</button>`;
  } else if (os.saida_em) {
    p2 = '<p class="suave">Não feita.</p>';
    p3 = `<p>Saída sem FAES: ${esc(fmtDataHora(os.saida_em))}${situacao('saida')}</p>`;
  } else {
    const avisos = bloqueios.length ? `<div class="aviso-laranja">${bloqueios.map(esc).join('<br>')}</div>` : '';
    p2 = !os.chegada_em ? '<p class="suave">Depois do Cheguei.</p>'
      : avisos + `<button class="btn btn-gigante" id="btn-execucao" type="button" ${bloqueios.length ? 'disabled' : ''}>${f ? 'Continuar execução' : 'Execução'}</button>`;
    p3 = f && f.tela === 'assinaturas' ? '<button class="btn btn-verde btn-gigante" id="btn-assinaturas" type="button">Assinaturas e Saí</button>'
      : '<p class="suave">Depois da execução: técnico e cliente assinam, a FAES é gerada e a saída é registrada.</p>';
  }
  const semFaes = os.chegada_em && !os.saida_em && !travada
    ? '<details class="sem-faes"><summary>Não foi possível fazer o serviço?</summary><p class="suave">Registra a saída sem gerar FAES (ex.: cliente ausente). Avise o escritório.</p><button class="btn btn-claro" id="btn-sai" type="button">Registrar saída sem FAES</button></details>' : '';
  return `<section class="bloco">
      <h3>Visita</h3>
      ${passo(1, 'Cheguei', !!os.chegada_em, p1)}
      ${passo(2, 'Execução', travada || (f && f.tela === 'assinaturas'), p2)}
      ${passo(3, 'Assinaturas e Saí', travada, p3)}
      ${semFaes}
      ${!travada && os.chegada_em && !os.saida_em ? `<p class="suave">${estado.numerosRestantes ? estado.numerosRestantes + ' número(s) de FAES reservado(s) neste celular.' : 'Abra com internet uma vez para reservar números de FAES.'}</p>` : ''}
    </section>`;
}

function telaOs(id) {
  const bruta = estado.servicos && estado.servicos.servicos.find(s => s.id === id);
  if (!bruta) { estado.tela = { nome: 'lista' }; return telaLista(); }
  const os = osComPendencias(bruta);
  const c = os.cliente, l = os.local;
  const errosDaOs = comErro().filter(i => i.dados && i.dados.os_id === id);
  const telefones = [l.telefone_local, c.telefone, c.telefone2].filter(Boolean);

  $app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button" aria-label="Voltar para a lista">‹ Voltar</button>
      <h1>${esc(fmtData(os.data_agendada))} ${esc(os.hora_agendada || '')}</h1>
    </header>
    ${barraSinc()}
    ${errosDaOs.map(i => `
      <div class="fila-erro" role="alert">
        <p><strong>${esc(i.descricao)}</strong> não foi aceito pelo servidor: ${esc(i.erro)}</p>
        <p>Avise o escritório. Se o escritório pedir, descarte o registro:</p>
        <button class="btn btn-pequeno btn-claro" data-descartar="${i.id}" type="button">Descartar este registro</button>
      </div>`).join('')}
    <section class="bloco">
      <h2>${esc(c.nome_fantasia || c.nome)}</h2>
      ${c.nome_fantasia && c.nome !== c.nome_fantasia ? `<p class="suave">${esc(c.nome)}</p>` : ''}
      <p><span class="etiqueta ${esc(os.status)}">${esc(NOME_STATUS[os.status] || os.status)}</span>${os.numero_os ? ` <span class="suave">OS nº ${esc(os.numero_os)}</span>` : ''}</p>
      <h3>Serviço</h3><p>${esc(os.tipos_servico || 'Não informado')}</p>
      ${os.observacoes ? `<h3>Observações</h3><p>${esc(os.observacoes)}</p>` : ''}
    </section>
    <section class="bloco">
      <h3>Endereço${l.descricao ? ' — ' + esc(l.descricao) : ''}</h3>
      <p>${esc(enderecoTexto(l))}${l.cep ? ' · CEP ' + esc(l.cep) : ''}</p>
      ${l.ponto_referencia ? `<h3>Referência</h3><p>${esc(l.ponto_referencia)}</p>` : ''}
      ${l.responsavel_local || c.contato_nome ? `<h3>Falar com</h3><p>${esc(l.responsavel_local || c.contato_nome)}</p>` : ''}
      ${l.observacoes ? `<h3>Observações do local</h3><p>${esc(l.observacoes)}</p>` : ''}
      <div class="acoes">
        <a class="btn btn-claro" href="${esc(linkMapa(l))}" target="_blank" rel="noopener">Abrir no Google Maps</a>
        ${telefones.map(t => `<a class="btn btn-claro" href="${esc(linkTelefone(t))}">Ligar: ${esc(t)}</a>`).join('')}
      </div>
    </section>
    ${blocoVisita(os, id)}`;
  const bf = document.getElementById('btn-execucao');
  if (bf) bf.onclick = () => abrirFaes(id, 'execucao');
  const ba = document.getElementById('btn-assinaturas');
  if (ba) ba.onclick = () => abrirFaes(id, 'assinaturas');
  const bv = document.getElementById('btn-ver-faes');
  if (bv) bv.onclick = () => abrirFaes(id);

  document.getElementById('btn-voltar').onclick = () => history.back();
  document.getElementById('btn-sinc').onclick = () => sincronizar({ forcarLista: true });
  const bc = document.getElementById('btn-cheguei');
  if (bc) bc.onclick = () => registrarPresenca(id, 'chegada', bc);
  const bs = document.getElementById('btn-sai');
  if (bs) bs.onclick = () => registrarPresenca(id, 'saida', bs);
  $app.querySelectorAll('[data-descartar]').forEach(b => {
    b.onclick = async () => {
      if (!confirm('Descartar este registro? Ele não será enviado ao escritório.')) return;
      await db.filaRemover(Number(b.dataset.descartar));
      await recarregarFila();
      redesenhar();
    };
  });
}

async function sair() {
  await recarregarFila();
  if (pendentes().length || comErro().length) {
    alert('Ainda há registros que não foram enviados ao escritório.\n\nConecte-se à internet e toque em "Atualizar" antes de sair.');
    return;
  }
  if (!confirm('Sair do aplicativo neste celular?')) return;
  const token = estado.sessao.token;
  chamarApi('logout', {}, token).catch(() => {}); // se não houver internet, o token expira sozinho
  const usuario = estado.sessao.usuario;
  estado.sessao = { usuario: { usuario: usuario.usuario, id: usuario.id }, token: '' };
  estado.servicos = null;
  await db.kvGravar('sessao', estado.sessao);
  await db.kvApagar('servicos');
  telaLogin();
}

// ---------------------------------------------------------------------------
// Atualização do aplicativo (service worker)

function registrarServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('sw.js').then(reg => {
    const mostrarAviso = w => {
      const aviso = document.getElementById('aviso-versao');
      aviso.hidden = false;
      document.getElementById('btn-atualizar-app').onclick = () => w.postMessage('ATUALIZAR');
    };
    if (reg.waiting && navigator.serviceWorker.controller) mostrarAviso(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const novo = reg.installing;
      novo.addEventListener('statechange', () => {
        if (novo.state === 'installed' && navigator.serviceWorker.controller) mostrarAviso(novo);
      });
    });
    setInterval(() => reg.update().catch(() => {}), 30 * 60 * 1000);
  }).catch(e => console.warn('Service worker não registrado:', e));
  let recarregando = false;
  const jaTinhaVersao = !!navigator.serviceWorker.controller; // na 1ª visita não precisa recarregar
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (recarregando || !jaTinhaVersao) return;
    recarregando = true;
    location.reload();
  });
}

// ---------------------------------------------------------------------------
// Início

async function iniciar() {
  registrarServiceWorker();
  db.pedirArmazenamentoPersistente();
  try {
    estado.sessao = await db.kvLer('sessao') || null;
    estado.servicos = await db.kvLer('servicos') || null;
    estado.apoio = await db.kvLer('apoio') || null;
    await recarregarFila();
    await carregarFaesLocais();
    if (estado.sessao && estado.sessao.usuario && estado.sessao.usuario.id) estado.numerosRestantes = await numerosRestantes(estado.sessao.usuario.id);
  } catch (e) {
    $app.innerHTML = `<div class="erro">Este navegador não permite guardar dados (modo anônimo?). Abra no Chrome ou Safari normal.<br>${esc(e.message)}</div>`;
    return;
  }

  window.addEventListener('online', () => { redesenhar(); sincronizar(); });
  window.addEventListener('offline', redesenhar);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronizar(); });
  setInterval(() => { if (document.visibilityState === 'visible') sincronizar(); }, INTERVALO_SINC_MS);

  if (!estado.sessao || !estado.sessao.token) return telaLogin();
  telaLista();
  sincronizar();
}

window.addEventListener('popstate', () => {
  if (estado.tela.nome === 'faes') { estado.tela = { nome: 'os', osId: estado.tela.osId }; redesenhar(); window.scrollTo(0, 0); }
  else if (estado.tela.nome === 'os') { estado.tela = { nome: 'lista' }; redesenhar(); }
});

iniciar();
