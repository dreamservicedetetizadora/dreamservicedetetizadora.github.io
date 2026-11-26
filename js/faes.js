// FAES digital no celular: formulário em etapas, salvamento automático, assinaturas, revisão e trava.
// Tudo funciona sem internet. Ao travar (assinatura do cliente), a FAES e os arquivos entram na fila de envio.
import * as db from './db.js';
import { canonico, sha256Texto, sha256Bytes, hashDoPapel } from './hash.js';
import { comprimirFoto, escolherFoto, pedirAssinatura } from './midia.js';

const FUSO = 'America/Sao_Paulo';
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hoje = () => new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date());
const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) ? s.split('-').reverse().join('/') : (s || '');
const fmtDataHora = iso => iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '';
const normalizar = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2));

const ETAPAS = ['Cliente', 'Avaliação', 'Local', 'Pragas', 'Parecer', 'Produtos', 'Fotos', 'Revisão'];
const RAMOS = { condominio: 'Condomínio', residencia: 'Residência', industria: 'Indústria', hospital: 'Hospital', escola: 'Escola', orgao_publico: 'Órgão público', comercio: 'Comércio', outro: 'Outro' };
const TIPOS = { proposta_tecnica: 'Proposta técnica', monitoramento: 'Monitoramento' };
const MOMENTOS = { antes: 'Antes', durante: 'Durante', depois: 'Depois', outro: 'Outro' };
const AJUDA = {
  area_interna_descricao: 'Indícios de pragas e vetores? Existe abrigo, acesso, água, alimento favoráveis à praga? Mapeamento de infestações ou indícios. Sugestões de medidas de controle (telas, vedação de frestas e aberturas, eliminação de abrigos, de água acumulada e resíduos).',
  area_externa_descricao: 'Indícios? Abrigo/acesso/água/alimento? Mapeamento. Controle da eficiência das iscas (consumo ou rejeição), se aplicável.',
  areas_vicinais: 'Limitação ou impedimento ao uso de produto químico? Indícios no entorno?',
  parecer_rt: 'Cubra: grau de infestação; produtos e formas de apresentação; método de aplicação; orientações ao contratante antes, durante e após; EPI dos aplicadores; prazo de assistência técnica; medidas de controle sugeridas.'
};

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
export async function garantirNumeros(chamarApi, sessao) {
  if ((await numerosRestantes(sessao.usuario.id)) >= 10) return;
  const r = await chamarApi('faes.reservar_numeros', { dispositivo_id: await dispositivoId() }, sessao.token);
  if (!r.ok) throw Object.assign(new Error(r.erro.mensagem), { codigo: r.erro.codigo });
  const chave = chaveNumeracao(sessao.usuario.id);
  const n = await db.kvLer(chave) || { faixas: [] };
  n.faixas.push({ inicio: r.dados.inicio, fim: r.dados.fim });
  await db.kvGravar(chave, n);
}

/** Usa o próximo número reservado. Grava ANTES de criar a FAES: no pior caso sobra um número sem uso, nunca repete. */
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

function enderecoCompleto(l = {}) {
  const linha = [[l.endereco, l.numero].filter(Boolean).join(', '), l.complemento, l.bairro].filter(Boolean).join(' — ');
  return linha + (l.cep ? ' — CEP ' + l.cep : '');
}

function garantiaDaOs(os, apoio) {
  const partes = String(os.tipos_servico || '').split(/[;,]/).map(normalizar).filter(Boolean);
  for (const p of partes) {
    const t = (apoio.tipos_servico || []).find(x => normalizar(x.nome).startsWith(p) || p.startsWith(normalizar(x.nome).split(' ')[0]));
    if (t && t.garantia_dias) return t.garantia_dias;
  }
  return '';
}

export async function iniciarFaes(app, os) {
  const u = app.estado.sessao.usuario;
  const numero = await usarNumero(u.id);
  if (!numero) throw new Error('Sem números de FAES reservados neste celular. Conecte-se à internet uma vez e toque em Atualizar.');
  const digitos = Number((app.estado.apoio && app.estado.apoio.textos.digitos) || 4);
  const c = os.cliente || {}, l = os.local || {};
  const f = {
    id: uuid(), os_id: os.id, usuario_id: u.id, numero: String(numero), numero_formatado: String(numero).padStart(digitos, '0'),
    dispositivo_id: await dispositivoId(), status: 'rascunho', etapa: 1, criada_em: new Date().toISOString(),
    garantia_padrao: garantiaDaOs(os, app.estado.apoio || {}),
    dados: {
      cliente: {
        nome: c.nome || '', ramo_atividade: c.ramo_atividade || '', ramo_atividade_outro: '',
        endereco: enderecoCompleto(l), municipio: [l.municipio, l.uf].filter(Boolean).join('/'), telefone: l.telefone_local || c.telefone || ''
      },
      tipo_avaliacao: '', data_avaliacao: hoje(),
      area_interna_descricao: '', area_interna_m2: '', area_externa_descricao: '', area_externa_m2: '', areas_vicinais: '',
      pragas: [], pragas_outros: '', outras_especies: '',
      avaliador: { nome: u.nome || '', funcao: u.funcao || '' },
      parecer: { modelo_id: '', texto: '', texto_modelo: '' },
      produtos: [], mapeamento_iscas: '',
      data_execucao: hoje(), controlador: { nome: u.nome || '' }, cliente_nome_legivel: ''
    },
    fotos: [], mapeamento: null, assinaturas: {}
  };
  await db.faesGravar(f);
  return f;
}

/** Conteúdo oficial (o que é assinado, travado e enviado). Só textos, sempre na mesma forma. */
function montarConteudo(f) {
  const d = f.dados, s = v => String(v ?? '').trim();
  const parecerAlterado = !d.parecer.modelo_id || s(d.parecer.texto) !== s(d.parecer.texto_modelo);
  const c = {
    versao: '1', id: f.id, numero: f.numero, numero_formatado: f.numero_formatado, ordem_servico_id: f.os_id, dispositivo_id: f.dispositivo_id,
    cliente: { nome: s(d.cliente.nome), ramo_atividade: s(d.cliente.ramo_atividade), ramo_atividade_outro: s(d.cliente.ramo_atividade_outro),
      endereco: s(d.cliente.endereco), municipio: s(d.cliente.municipio), telefone: s(d.cliente.telefone) },
    tipo_avaliacao: s(d.tipo_avaliacao), data_avaliacao: s(d.data_avaliacao),
    area_interna_descricao: s(d.area_interna_descricao), area_interna_m2: s(d.area_interna_m2).replace(',', '.'),
    area_externa_descricao: s(d.area_externa_descricao), area_externa_m2: s(d.area_externa_m2).replace(',', '.'),
    areas_vicinais: s(d.areas_vicinais),
    pragas: d.pragas.map(s), pragas_outros: s(d.pragas_outros), outras_especies: s(d.outras_especies),
    avaliador: { nome: s(d.avaliador.nome), funcao: s(d.avaliador.funcao) },
    parecer: { modelo_id: s(d.parecer.modelo_id), texto: s(d.parecer.texto), alterado: parecerAlterado ? 'sim' : 'nao' },
    produtos: d.produtos.map(p => ({
      produto_id: s(p.produto_id), produto_nome: s(p.produto_nome), ingrediente_ativo: s(p.ingrediente_ativo), grupo_quimico: s(p.grupo_quimico),
      praga_alvo: s(p.praga_alvo), prazo_assistencia_dias: s(p.prazo_assistencia_dias), concentracao_uso: s(p.concentracao_uso),
      observacoes_diluicao: s(p.observacoes_diluicao), quantidade: s(p.quantidade).replace(',', '.'), unidade_medida: s(p.unidade_medida)
    })),
    mapeamento_iscas: s(d.mapeamento_iscas),
    mapeamento_arquivo: d.mapeamento_iscas === 'sim' && f.mapeamento ? { id: f.mapeamento.id, hash: f.mapeamento.hash } : null,
    data_execucao: s(d.data_execucao), controlador: { nome: s(d.controlador.nome) },
    fotos: f.fotos.map(x => ({ id: x.id, momento: x.momento, legenda: s(x.legenda), tirada_em: x.tirada_em, latitude: s(x.latitude), longitude: s(x.longitude), hash: x.hash })),
    assinaturas: ['avaliador', 'controlador'].filter(p => f.assinaturas[p]).map(p => {
      const a = f.assinaturas[p];
      return { papel: p, nome: a.nome, assinado_em: a.assinado_em, latitude: s(a.latitude), longitude: s(a.longitude), dispositivo: a.dispositivo, hash_arquivo: a.hash_arquivo, hash_conteudo: a.hash_conteudo };
    }),
    cliente_nome_legivel: s(d.cliente_nome_legivel)
  };
  return c;
}

/** Situação de cada assinatura: 'ok', 'falta' ou 'refazer' (a FAES mudou depois de assinar). */
async function situacaoAssinaturas(f) {
  const c = montarConteudo(f);
  const r = {};
  for (const p of ['avaliador', 'controlador']) {
    const a = f.assinaturas[p];
    r[p] = !a ? 'falta' : (a.hash_conteudo === await hashDoPapel(c, p) ? 'ok' : 'refazer');
  }
  return r;
}

const numeroOk = v => v === '' || v == null || Number(String(v).replace(',', '.')) >= 0;

function problemasDaEtapa(f, n) {
  const d = f.dados, p = [];
  if (n === 1) {
    if (!d.cliente.nome.trim()) p.push('nome do cliente');
    if (!d.cliente.ramo_atividade) p.push('ramo de atividade');
    if (d.cliente.ramo_atividade === 'outro' && !d.cliente.ramo_atividade_outro.trim()) p.push('qual é o ramo "outro"');
    if (!d.cliente.endereco.trim()) p.push('endereço');
    if (!d.cliente.municipio.trim()) p.push('município');
    if (!d.cliente.telefone.trim()) p.push('telefone de contato');
  }
  if (n === 2) {
    if (!d.tipo_avaliacao) p.push('tipo de avaliação');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data_avaliacao)) p.push('data da avaliação');
  }
  if (n === 3) {
    if (!numeroOk(d.area_interna_m2)) p.push('área interna (m²) deve ser número');
    if (!numeroOk(d.area_externa_m2)) p.push('área externa (m²) deve ser número');
  }
  if (n === 4) {
    if (!d.avaliador.nome.trim()) p.push('nome do responsável pela avaliação');
  }
  if (n === 5 && !d.parecer.texto.trim()) p.push('parecer');
  if (n === 6) {
    d.produtos.forEach((it, i) => {
      if (!it.produto_nome) p.push(`produto ${i + 1}: escolha o produto`);
      if (!(Number(String(it.quantidade).replace(',', '.')) > 0)) p.push(`produto ${i + 1}: quantidade utilizada`);
      if (!it.unidade_medida) p.push(`produto ${i + 1}: unidade`);
    });
    if (!d.mapeamento_iscas) p.push('mapeamento de iscas (sim ou não)');
    if (d.mapeamento_iscas === 'sim' && !f.mapeamento) p.push('foto ou croqui do mapeamento de iscas');
  }
  if (n === 8) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.data_execucao)) p.push('data de execução');
    if (!d.controlador.nome.trim()) p.push('nome do controlador de pragas');
  }
  return p;
}

// ---------------------------------------------------------------------------
// Tela

let salvarTimer = null;
async function salvar(f) { f.atualizado_em = new Date().toISOString(); await db.faesGravar(f); }
function salvarDepois(f, indicador) {
  clearTimeout(salvarTimer);
  if (indicador) indicador.textContent = 'Salvando…';
  salvarTimer = setTimeout(async () => {
    await salvar(f);
    if (indicador) indicador.textContent = 'Salvo no celular ✓';
  }, 350);
}

function lerCaminho(obj, caminho) { return caminho.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
function gravarCaminho(obj, caminho, valor) {
  const ks = caminho.split('.'); const ult = ks.pop();
  const alvo = ks.reduce((o, k) => o[k], obj); alvo[ult] = valor;
}

function chips(apoio, campo) {
  const frases = (apoio.frases || []).filter(x => x.campo === campo);
  if (!frases.length) return '';
  return `<div class="chips" data-chips="${esc(campo)}">${frases.map(x => `<button type="button" class="chip" data-frase="${esc(x.texto)}">${esc(x.texto)}</button>`).join('')}</div>`;
}

function campoTexto(f, caminho, rotulo, { tipo = 'text', modo = '', ajuda = '', obrig = false } = {}) {
  const v = lerCaminho(f.dados, caminho) ?? '';
  return `<label class="campo"><span>${esc(rotulo)}${obrig ? ' *' : ''}</span>
    ${ajuda ? `<small class="ajuda">${esc(ajuda)}</small>` : ''}
    <input type="${tipo}" ${modo ? `inputmode="${modo}"` : ''} data-campo="${esc(caminho)}" value="${esc(v)}"></label>`;
}

function campoLongo(f, apoio, caminho, rotulo, ajudaChave) {
  return `<label class="campo"><span>${esc(rotulo)}</span>
    ${AJUDA[ajudaChave] ? `<small class="ajuda">${esc(AJUDA[ajudaChave])}</small>` : ''}
    <textarea rows="5" data-campo="${esc(caminho)}">${esc(lerCaminho(f.dados, caminho))}</textarea></label>
    ${chips(apoio, ajudaChave)}`;
}

function blocoAssinatura(f, papel, rotulo, situacao) {
  const a = f.assinaturas[papel];
  const sit = situacao[papel];
  if (sit === 'ok') return `<div class="assinado ok">✓ ${esc(rotulo)} assinou: <strong>${esc(a.nome)}</strong> em ${esc(fmtDataHora(a.assinado_em))}
    <button type="button" class="btn btn-pequeno btn-claro" data-assinar="${papel}">Assinar de novo</button></div>`;
  return `${sit === 'refazer' ? '<div class="erro">Os dados mudaram depois desta assinatura. É preciso assinar de novo.</div>' : ''}
    <button type="button" class="btn btn-gigante" data-assinar="${papel}">Assinar como ${esc(rotulo)}</button>`;
}

async function urlArquivo(id) {
  const a = id && await db.arquivoObter(id);
  return a ? URL.createObjectURL(a.blob) : '';
}

/** Desenha a FAES (rascunho: etapa atual; travada: leitura). */
export async function telaFaes(app, faesId, etapa) {
  const f = await db.faesObter(faesId);
  if (!f) return app.voltar();
  const apoio = app.estado.apoio || { produtos: [], pragas: [], frases: [], modelos_parecer: [], tipos_servico: [], textos: {}, unidades_medida: ['ml', 'L', 'g', 'kg', 'un'] };
  if (f.status !== 'rascunho') return telaFaesTravada(app, f, apoio);
  if (etapa) { f.etapa = etapa; await salvar(f); }
  const n = f.etapa || 1;
  const situacao = await situacaoAssinaturas(f);
  const d = f.dados;
  const problemas = problemasDaEtapa(f, n);

  let corpo = '';
  if (n === 1) {
    corpo = `<h2>1. Dados do cliente</h2>
      ${campoTexto(f, 'cliente.nome', 'Nome da empresa / cliente', { obrig: true })}
      <label class="campo"><span>Ramo de atividade *</span>
        <select data-campo="cliente.ramo_atividade"><option value="">Escolha…</option>
          ${Object.entries(RAMOS).map(([k, v]) => `<option value="${k}" ${d.cliente.ramo_atividade === k ? 'selected' : ''}>${v}</option>`).join('')}
        </select></label>
      ${d.cliente.ramo_atividade === 'outro' ? campoTexto(f, 'cliente.ramo_atividade_outro', 'Qual?', { obrig: true }) : ''}
      ${campoTexto(f, 'cliente.endereco', 'Endereço completo', { obrig: true })}
      ${campoTexto(f, 'cliente.municipio', 'Município', { obrig: true })}
      ${campoTexto(f, 'cliente.telefone', 'Telefone de contato', { tipo: 'tel', obrig: true })}`;
  } else if (n === 2) {
    corpo = `<h2>2. Tipo de avaliação</h2>
      <p class="suave">Preenchido pelo controlador ou RT.</p>
      <div class="opcoes">${Object.entries(TIPOS).map(([k, v]) => `
        <label class="opcao"><input type="radio" name="tipo" data-campo="tipo_avaliacao" value="${k}" ${d.tipo_avaliacao === k ? 'checked' : ''}> ${v}</label>`).join('')}</div>
      ${campoTexto(f, 'data_avaliacao', 'Data da avaliação', { tipo: 'date', obrig: true })}`;
  } else if (n === 3) {
    corpo = `<h2>3. Caracterização do local</h2>
      ${campoLongo(f, apoio, 'area_interna_descricao', 'Descrição da área interna', 'area_interna_descricao')}
      ${campoTexto(f, 'area_interna_m2', 'Área interna (m²)', { modo: 'decimal' })}
      ${campoLongo(f, apoio, 'area_externa_descricao', 'Descrição da área externa', 'area_externa_descricao')}
      ${campoTexto(f, 'area_externa_m2', 'Área externa (m²)', { modo: 'decimal' })}
      ${campoLongo(f, apoio, 'areas_vicinais', 'Características das áreas vicinais e do entorno', 'areas_vicinais')}`;
  } else if (n === 4) {
    const grupos = { artropode: 'Artrópodes', roedor: 'Roedores', outras: 'Outras espécies' };
    const pragasFaes = (apoio.pragas || []).filter(p => p.mostrar_na_faes === 'sim');
    const extras = (apoio.pragas || []).filter(p => p.mostrar_na_faes !== 'sim');
    const caixa = p => `<label class="opcao"><input type="checkbox" data-praga="${esc(p.nome)}" ${d.pragas.includes(p.nome) ? 'checked' : ''}>
      ${esc(p.nome)}${p.nome_cientifico ? ` <em>(${esc(p.nome_cientifico)})</em>` : ''}</label>`;
    corpo = `<h2>4. Vetores e pragas encontrados na inspeção</h2>
      ${Object.entries(grupos).map(([g, t]) => `<h3>${t}</h3><div class="opcoes">${pragasFaes.filter(p => p.grupo === g).map(caixa).join('')}</div>`).join('')}
      ${extras.length ? `<details><summary>Mais pragas</summary><div class="opcoes">${extras.map(caixa).join('')}</div></details>` : ''}
      ${campoTexto(f, 'pragas_outros', 'Outros artrópodes (quais?)')}
      ${campoTexto(f, 'outras_especies', 'Outras espécies de interesse à saúde (quais?)')}
      <h3>Responsável pela avaliação prévia</h3>
      ${campoTexto(f, 'avaliador.nome', 'Nome', { obrig: true })}
      ${campoTexto(f, 'avaliador.funcao', 'Função')}
      ${blocoAssinatura(f, 'avaliador', 'avaliador', situacao)}`;
  } else if (n === 5) {
    const modelos = apoio.modelos_parecer || [];
    const rt = apoio.rt;
    const alterado = !d.parecer.modelo_id || d.parecer.texto.trim() !== d.parecer.texto_modelo.trim();
    corpo = `<h2>5. Parecer do Responsável Técnico</h2>
      <p class="suave">${rt ? `RT: <strong>${esc(rt.nome)}</strong>${rt.registro_conselho ? ' — ' + esc(rt.registro_conselho) : ''}` : 'RT ainda não cadastrado no sistema.'}</p>
      ${modelos.length ? `<label class="campo"><span>Modelo de parecer</span>
        <select data-modelo><option value="">Sem modelo (escrever)</option>
        ${modelos.map(m => `<option value="${esc(m.id)}" ${d.parecer.modelo_id === m.id ? 'selected' : ''}>${esc(m.titulo)}${m.aprovado ? ' ✓ aprovado pelo RT' : ''}</option>`).join('')}
        </select></label>` : '<p class="suave">Nenhum modelo de parecer cadastrado ainda: escreva o parecer abaixo.</p>'}
      ${campoLongo(f, apoio, 'parecer.texto', 'Parecer', 'parecer_rt')}
      <div class="${alterado ? 'aviso-laranja' : 'assinado ok'}">${alterado
        ? 'Este parecer não é um modelo aprovado pelo RT (ou foi alterado): a FAES ficará aguardando a aprovação do RT no escritório.'
        : '✓ Parecer de modelo aprovado pelo RT.'}</div>
      ${apoio.textos && apoio.textos.observacao_fixa ? `<p class="suave"><em>${esc(apoio.textos.observacao_fixa)}</em></p>` : ''}`;
  } else if (n === 6) {
    const opcoesProd = sel => (apoio.produtos || []).map(p => `<option value="${esc(p.id)}" ${sel === p.id ? 'selected' : ''}>${esc(p.nome)}</option>`).join('');
    corpo = `<h2>6. Execução do serviço — produtos</h2>
      ${d.produtos.map((it, i) => {
        const prod = (apoio.produtos || []).find(p => p.id === it.produto_id);
        return `<div class="item-produto">
          <div class="linha-titulo"><strong>Produto ${i + 1}</strong><button type="button" class="btn btn-pequeno btn-claro" data-remover-produto="${i}">Remover</button></div>
          <label class="campo"><span>Produto *</span><select data-produto="${i}"><option value="">Escolha…</option>${opcoesProd(it.produto_id)}</select></label>
          ${prod && prod.status_cadastro !== 'completo' ? '<p class="aviso-laranja">Cadastro deste produto incompleto no escritório (ingrediente/registro). Pode usar normalmente.</p>' : ''}
          <p class="suave">Ingrediente ativo: ${esc(it.ingrediente_ativo || '—')} · Grupo químico: ${esc(it.grupo_quimico || '—')}</p>
          ${campoTexto(f, `produtos.${i}.praga_alvo`, 'Praga alvo')}
          ${campoTexto(f, `produtos.${i}.prazo_assistencia_dias`, 'Prazo de assistência (dias)', { modo: 'numeric' })}
          ${campoTexto(f, `produtos.${i}.concentracao_uso`, 'Concentração de uso (% após diluição)')}
          ${campoTexto(f, `produtos.${i}.observacoes_diluicao`, 'Observações (diluição)', { ajuda: 'Ex.: uso de 80 ml do produto em 10 litros de água' })}
          <div class="duas-colunas">
            ${campoTexto(f, `produtos.${i}.quantidade`, 'Quantidade utilizada', { modo: 'decimal', obrig: true })}
            <label class="campo"><span>Unidade *</span><select data-campo="produtos.${i}.unidade_medida"><option value="">—</option>
              ${(apoio.unidades_medida || []).map(u => `<option ${it.unidade_medida === u ? 'selected' : ''}>${u}</option>`).join('')}</select></label>
          </div>
        </div>`;
      }).join('')}
      <button type="button" class="btn btn-claro" data-adicionar-produto>+ Adicionar produto</button>
      <h3>Mapeamento de iscas</h3>
      <div class="opcoes">
        <label class="opcao"><input type="radio" name="mapa" data-campo="mapeamento_iscas" value="sim" ${d.mapeamento_iscas === 'sim' ? 'checked' : ''}> Sim</label>
        <label class="opcao"><input type="radio" name="mapa" data-campo="mapeamento_iscas" value="nao" ${d.mapeamento_iscas === 'nao' ? 'checked' : ''}> Não</label>
      </div>
      ${d.mapeamento_iscas === 'sim' ? `<div class="bloco-mapa">
        ${f.mapeamento ? `<img class="miniatura" alt="Mapeamento de iscas" data-img="${esc(f.mapeamento.id)}">` : '<p class="aviso-laranja">Obrigatório: foto do layout do mapeamento (ou do croqui desenhado no papel).</p>'}
        <button type="button" class="btn btn-claro" data-foto-mapa>${f.mapeamento ? 'Trocar foto do mapeamento' : 'Fotografar mapeamento / croqui'}</button></div>` : ''}`;
  } else if (n === 7) {
    const max = Number((apoio.textos && apoio.textos.fotos_max) || 8);
    corpo = `<h2>Fotos do atendimento</h2>
      <p class="suave">${f.fotos.length} de ${max} fotos. Elas são reduzidas no celular antes de enviar.</p>
      ${f.fotos.map((x, i) => `<div class="item-foto">
        <img class="miniatura" alt="Foto ${i + 1}" data-img="${esc(x.arquivo_id)}">
        <div class="item-foto-campos">
          <label class="campo"><span>Momento</span><select data-foto-momento="${i}">${Object.entries(MOMENTOS).map(([k, v]) => `<option value="${k}" ${x.momento === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          <label class="campo"><span>Legenda</span><input data-foto-legenda="${i}" value="${esc(x.legenda)}"></label>
          <button type="button" class="btn btn-pequeno btn-claro" data-remover-foto="${i}">Excluir foto</button>
        </div></div>`).join('')}
      ${f.fotos.length < max ? '<button type="button" class="btn btn-gigante" data-tirar-foto>Tirar foto</button>' : ''}`;
  } else if (n === 8) {
    corpo = await htmlRevisao(f, apoio, { rascunho: true }) + `
      <section class="bloco-assinar">
        <h2>7. Comprovante de execução do serviço</h2>
        ${campoTexto(f, 'data_execucao', 'Data de execução', { tipo: 'date', obrig: true })}
        ${campoTexto(f, 'controlador.nome', 'Controlador de pragas (nome)', { obrig: true })}
        ${blocoAssinatura(f, 'controlador', 'controlador de pragas', situacao)}
        <h3>Cliente</h3>
        <p class="declaracao">${esc((apoio.textos && apoio.textos.declaracao_cliente) || '')}</p>
        <button type="button" class="btn btn-verde btn-gigante" data-finalizar>Cliente leu: colher assinatura e travar</button>
        <p class="suave">Depois da assinatura do cliente a FAES fica travada. Correção só por FAES de retificação.</p>
      </section>`;
  }

  app.$app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button">‹ OS</button>
      <h1>FAES nº ${esc(f.numero_formatado)}</h1>
      <span class="salvo" id="salvo">Salvo no celular ✓</span>
    </header>
    <nav class="etapas" aria-label="Etapas da FAES">
      <div class="barra"><div style="width:${Math.round((n / ETAPAS.length) * 100)}%"></div></div>
      <div class="etapas-lista">${ETAPAS.map((t, i) => {
        const ok = problemasDaEtapa(f, i + 1).length === 0 && (i + 1 !== 4 || situacao.avaliador === 'ok')
          && (i + 1 !== 8 || situacao.controlador === 'ok');
        return `<button type="button" class="etapa ${i + 1 === n ? 'atual' : ''} ${ok ? 'feita' : ''}" data-etapa="${i + 1}" aria-label="Etapa ${i + 1}: ${t}">${i + 1}</button>`;
      }).join('')}</div>
      <p class="etapa-nome">Etapa ${n} de ${ETAPAS.length}: ${ETAPAS[n - 1]}</p>
    </nav>
    <section class="bloco faes-form">${corpo}
      ${problemas.length && n !== 8 ? `<p class="aviso-laranja">Falta nesta etapa: ${esc(problemas.join(', '))}.</p>` : ''}
    </section>
    <div class="navegacao">
      ${n > 1 ? '<button type="button" class="btn btn-claro" data-ir="-1">‹ Anterior</button>' : '<span></span>'}
      ${n < ETAPAS.length ? '<button type="button" class="btn" data-ir="1">Próximo ›</button>' : ''}
    </div>`;

  // Miniaturas
  app.$app.querySelectorAll('img[data-img]').forEach(async img => { img.src = await urlArquivo(img.dataset.img); });

  const indicador = document.getElementById('salvo');
  const redesenhar = () => telaFaes(app, f.id);
  document.getElementById('btn-voltar').onclick = () => app.voltar(f.os_id);

  // Campos simples: salvam a cada digitação
  app.$app.querySelectorAll('[data-campo]').forEach(el => {
    const evento = (el.type === 'radio' || el.tagName === 'SELECT') ? 'change' : 'input';
    el.addEventListener(evento, async () => {
      gravarCaminho(f.dados, el.dataset.campo, el.value);
      salvarDepois(f, indicador);
      if (el.type === 'radio' || el.tagName === 'SELECT') { await salvar(f); redesenhar(); }
    });
  });
  app.$app.querySelectorAll('[data-praga]').forEach(el => el.addEventListener('change', async () => {
    const nome = el.dataset.praga;
    f.dados.pragas = el.checked ? [...new Set([...f.dados.pragas, nome])] : f.dados.pragas.filter(p => p !== nome);
    await salvar(f); redesenhar();
  }));
  app.$app.querySelectorAll('.chip').forEach(b => b.addEventListener('click', async () => {
    const campo = b.closest('[data-chips]').dataset.chips;
    const caminho = campo === 'parecer_rt' ? 'parecer.texto' : campo;
    const atual = lerCaminho(f.dados, caminho) || '';
    gravarCaminho(f.dados, caminho, (atual.trim() ? atual.trim() + (campo === 'parecer_rt' ? '\n' : ' ') : '') + b.dataset.frase);
    await salvar(f); redesenhar();
  }));
  const selModelo = app.$app.querySelector('[data-modelo]');
  if (selModelo) selModelo.addEventListener('change', async () => {
    const m = (apoio.modelos_parecer || []).find(x => x.id === selModelo.value);
    if (f.dados.parecer.texto.trim() && !confirm('Trocar o texto do parecer pelo do modelo?')) { redesenhar(); return; }
    f.dados.parecer = m ? { modelo_id: m.id, texto: m.texto, texto_modelo: m.texto } : { modelo_id: '', texto: f.dados.parecer.texto, texto_modelo: '' };
    await salvar(f); redesenhar();
  });

  // Produtos
  const adicionar = app.$app.querySelector('[data-adicionar-produto]');
  if (adicionar) adicionar.onclick = async () => {
    f.dados.produtos.push({ produto_id: '', produto_nome: '', ingrediente_ativo: '', grupo_quimico: '', praga_alvo: '', prazo_assistencia_dias: f.garantia_padrao || '',
      concentracao_uso: '', observacoes_diluicao: '', quantidade: '', unidade_medida: '' });
    await salvar(f); redesenhar();
  };
  app.$app.querySelectorAll('[data-produto]').forEach(sel => sel.addEventListener('change', async () => {
    const i = Number(sel.dataset.produto);
    const p = (apoio.produtos || []).find(x => x.id === sel.value) || {};
    Object.assign(f.dados.produtos[i], {
      produto_id: p.id || '', produto_nome: p.nome || '', ingrediente_ativo: p.ingrediente_ativo || '', grupo_quimico: p.grupo_quimico || '',
      praga_alvo: f.dados.produtos[i].praga_alvo || p.praga_alvo || '', unidade_medida: p.unidade_medida || f.dados.produtos[i].unidade_medida
    });
    await salvar(f); redesenhar();
  }));
  app.$app.querySelectorAll('[data-remover-produto]').forEach(b => b.onclick = async () => {
    if (!confirm('Remover este produto da FAES?')) return;
    f.dados.produtos.splice(Number(b.dataset.removerProduto), 1);
    await salvar(f); redesenhar();
  });

  // Fotos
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
  app.$app.querySelectorAll('[data-foto-momento]').forEach(sel => sel.addEventListener('change', () => {
    f.fotos[Number(sel.dataset.fotoMomento)].momento = sel.value; salvarDepois(f, indicador);
  }));
  app.$app.querySelectorAll('[data-foto-legenda]').forEach(inp => inp.addEventListener('input', () => {
    f.fotos[Number(inp.dataset.fotoLegenda)].legenda = inp.value; salvarDepois(f, indicador);
  }));
  app.$app.querySelectorAll('[data-remover-foto]').forEach(b => b.onclick = async () => {
    if (!confirm('Excluir esta foto?')) return;
    const [x] = f.fotos.splice(Number(b.dataset.removerFoto), 1);
    await db.arquivoApagar(x.arquivo_id);
    await salvar(f); redesenhar();
  });

  // Assinaturas do avaliador e do controlador
  app.$app.querySelectorAll('[data-assinar]').forEach(b => b.onclick = async () => {
    const papel = b.dataset.assinar;
    const pend = problemasDaEtapa(f, papel === 'avaliador' ? 4 : 8);
    if (papel === 'avaliador') for (const e of [1, 2, 3]) pend.push(...problemasDaEtapa(f, e));
    if (pend.length) { alert('Antes de assinar, complete: ' + pend.join(', ') + '.'); return; }
    const nomePadrao = papel === 'avaliador' ? f.dados.avaliador.nome : f.dados.controlador.nome;
    const r = await pedirAssinatura({ titulo: papel === 'avaliador' ? 'Assinatura do responsável pela avaliação' : 'Assinatura do controlador de pragas', nome: nomePadrao });
    if (!r) return;
    if (papel === 'avaliador') f.dados.avaliador.nome = r.nome; else f.dados.controlador.nome = r.nome;
    await registrarAssinatura(app, f, papel, r);
    redesenhar();
  });

  // Finalizar (assinatura do cliente + trava)
  const fin = app.$app.querySelector('[data-finalizar]');
  if (fin) fin.onclick = () => finalizar(app, f, apoio);

  // Navegação
  app.$app.querySelectorAll('[data-etapa]').forEach(b => b.onclick = () => { telaFaes(app, f.id, Number(b.dataset.etapa)); window.scrollTo(0, 0); });
  app.$app.querySelectorAll('[data-ir]').forEach(b => b.onclick = () => { telaFaes(app, f.id, n + Number(b.dataset.ir)); window.scrollTo(0, 0); });
}

async function registrarAssinatura(app, f, papel, r) {
  const loc = await app.pegarLocalizacao(8000);
  const idArq = uuid();
  const hashArquivo = await sha256Bytes(r.blob);
  await db.arquivoGravar({ id: idArq, faes_id: f.id, blob: r.blob, hash: hashArquivo, tipo: 'assinatura' });
  if (f.assinaturas[papel]) await db.arquivoApagar(f.assinaturas[papel].arquivo_id);
  const base = {
    nome: r.nome, assinado_em: new Date().toISOString(), latitude: loc ? String(loc.latitude) : '', longitude: loc ? String(loc.longitude) : '',
    dispositivo: app.descricaoAparelho(), arquivo_id: idArq, hash_arquivo: hashArquivo
  };
  // hash do conteúdo NO MOMENTO da assinatura (a regra do papel define o que entra)
  f.assinaturas[papel] = { ...base, hash_conteudo: '' };
  f.assinaturas[papel].hash_conteudo = await hashDoPapel(montarConteudo(f), papel);
  await salvar(f);
  app.avisar('Assinatura registrada.');
}

async function finalizar(app, f, apoio) {
  const pend = [];
  for (let e = 1; e <= 8; e++) problemasDaEtapa(f, e).forEach(p => pend.push(`Etapa ${e}: ${p}`));
  const sit = await situacaoAssinaturas(f);
  if (sit.avaliador !== 'ok') pend.push('Etapa 4: assinatura do avaliador' + (sit.avaliador === 'refazer' ? ' (assinar de novo)' : ''));
  if (sit.controlador !== 'ok') pend.push('Etapa 8: assinatura do controlador' + (sit.controlador === 'refazer' ? ' (assinar de novo)' : ''));
  if (pend.length) { alert('Ainda falta:\n\n• ' + pend.join('\n• ')); return; }

  const r = await pedirAssinatura({
    titulo: 'Assinatura do cliente', nome: f.dados.cliente_nome_legivel, rotuloNome: 'Nome legível do cliente',
    textoAcima: (apoio.textos && apoio.textos.declaracao_cliente) || ''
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
  await app.enfileirar('faes.enviar', {
    conteudo, hash_conteudo: hash,
    assinatura_cliente: { nome: ac.nome, assinado_em: ac.assinado_em, latitude: ac.latitude, longitude: ac.longitude, dispositivo: ac.dispositivo, hash_arquivo: ac.hash_arquivo }
  }, `FAES nº ${f.numero_formatado}`);
  for (const x of f.fotos) await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'foto', ref: x.id }, `Foto da FAES nº ${f.numero_formatado}`, x.arquivo_id);
  if (conteudo.mapeamento_arquivo) await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'mapeamento', ref: f.mapeamento.id }, `Mapeamento da FAES nº ${f.numero_formatado}`, f.mapeamento.id);
  for (const p of ['avaliador', 'controlador', 'cliente']) {
    await app.enfileirar('faes.enviar_arquivo', { faes_id: f.id, tipo: 'assinatura', ref: p }, `Assinatura (${p}) da FAES nº ${f.numero_formatado}`, f.assinaturas[p].arquivo_id);
  }
  app.avisar(`FAES nº ${f.numero_formatado} assinada e travada.`);
  await telaFaes(app, f.id);
  app.sincronizar();
}

// ---------------------------------------------------------------------------
// Revisão (leitura) — mesma ordem do modelo oficial

async function htmlRevisao(f, apoio, { rascunho }) {
  const c = rascunho ? montarConteudo(f) : f.conteudo_final;
  const linha = (r, v) => `<div class="rev-linha"><span>${esc(r)}</span><strong>${esc(v || '—')}</strong></div>`;
  const texto = (r, v) => `<div class="rev-texto"><span>${esc(r)}</span><p>${esc(v || '—')}</p></div>`;
  const ramo = c.cliente.ramo_atividade === 'outro' ? 'Outro: ' + c.cliente.ramo_atividade_outro : RAMOS[c.cliente.ramo_atividade];
  const rt = apoio.rt;
  return `
    <div class="revisao">
      <p class="rev-titulo">FICHA DE AVALIAÇÃO PARA EXECUÇÃO DO SERVIÇO — FAES nº ${esc(c.numero_formatado)}</p>
      ${rascunho ? '<p class="aviso-laranja">Mostre esta tela ao cliente para leitura antes da assinatura.</p>' : ''}
      <h3>1. Dados do cliente</h3>
      ${linha('Cliente', c.cliente.nome)}${linha('Ramo de atividade', ramo)}${linha('Endereço', c.cliente.endereco)}
      ${linha('Município', c.cliente.municipio)}${linha('Telefone', c.cliente.telefone)}
      <h3>2. Tipo de avaliação</h3>
      ${linha('Tipo', TIPOS[c.tipo_avaliacao])}${linha('Data da avaliação', fmtData(c.data_avaliacao))}
      <h3>3. Caracterização do local</h3>
      ${texto('Área interna', c.area_interna_descricao)}${linha('Área interna (m²)', c.area_interna_m2)}
      ${texto('Área externa', c.area_externa_descricao)}${linha('Área externa (m²)', c.area_externa_m2)}
      ${texto('Áreas vicinais e entorno', c.areas_vicinais)}
      <h3>4. Vetores e pragas encontrados</h3>
      ${linha('Pragas', c.pragas.join(', '))}${c.pragas_outros ? linha('Outros artrópodes', c.pragas_outros) : ''}${c.outras_especies ? linha('Outras espécies', c.outras_especies) : ''}
      ${linha('Responsável pela avaliação', c.avaliador.nome + (c.avaliador.funcao ? ' — ' + c.avaliador.funcao : ''))}
      <h3>5. Parecer do Responsável Técnico</h3>
      ${texto('Parecer', c.parecer.texto)}
      ${apoio.textos && apoio.textos.observacao_fixa ? `<p class="suave"><em>${esc(apoio.textos.observacao_fixa)}</em></p>` : ''}
      ${linha('Responsável Técnico', rt ? rt.nome + (rt.registro_conselho ? ' — ' + rt.registro_conselho : '') : 'não cadastrado')}
      ${linha('Aprovação do RT', c.parecer.alterado === 'nao' ? 'modelo aprovado' : 'aguardando aprovação no escritório')}
      <h3>6. Execução do serviço — produtos</h3>
      ${c.produtos.length ? c.produtos.map((p, i) => `<div class="rev-produto"><strong>${i + 1}. ${esc(p.produto_nome)}</strong>
        <span>${esc([p.ingrediente_ativo, p.grupo_quimico].filter(Boolean).join(' · '))}</span>
        <span>Praga alvo: ${esc(p.praga_alvo || '—')} · Prazo: ${esc(p.prazo_assistencia_dias || '—')} dias · Concentração: ${esc(p.concentracao_uso || '—')}</span>
        ${p.observacoes_diluicao ? `<span>Diluição: ${esc(p.observacoes_diluicao)}</span>` : ''}
        <span class="qtd">Quantidade: ${esc(p.quantidade)} ${esc(p.unidade_medida)}</span></div>`).join('') : '<p>Nenhum produto aplicado.</p>'}
      ${linha('Mapeamento de iscas', c.mapeamento_iscas === 'sim' ? 'Sim (foto anexada)' : 'Não')}
      ${linha('Fotos anexadas', String(c.fotos.length))}
    </div>`;
}

async function telaFaesTravada(app, f, apoio) {
  const pendentes = app.estado.fila.filter(i => (i.dados && (i.dados.faes_id === f.id || (i.dados.conteudo && i.dados.conteudo.id === f.id))));
  const comErro = pendentes.filter(i => i.situacao === 'erro');
  const assin = ['avaliador', 'controlador', 'cliente'].map(p => f.assinaturas[p]).filter(Boolean);
  app.$app.innerHTML = `
    <header class="topo">
      <button class="voltar" id="btn-voltar" type="button">‹ OS</button>
      <h1>FAES nº ${esc(f.numero_formatado)}</h1>
    </header>
    <div class="sinc ${comErro.length ? 'erro' : (pendentes.length ? 'pendente' : 'ok')}">
      <div class="estado"><strong>🔒 FAES travada (assinada pelo cliente)</strong>
      <span class="suave">${comErro.length ? 'Envio com problema: ' + esc(comErro[0].erro) + ' — avise o escritório.'
        : (pendentes.length ? `${pendentes.length} item(ns) pendente(s) de envio (FAES, fotos e assinaturas).` : 'Enviada ao escritório ✓')}</span></div>
    </div>
    <section class="bloco">${await htmlRevisao(f, apoio, { rascunho: false })}
      <h3>7. Comprovante de execução</h3>
      <div class="rev-linha"><span>Data de execução</span><strong>${esc(fmtData(f.conteudo_final.data_execucao))}</strong></div>
      <div class="rev-linha"><span>Controlador de pragas</span><strong>${esc(f.conteudo_final.controlador.nome)}</strong></div>
      <div class="rev-linha"><span>Cliente (nome legível)</span><strong>${esc(f.conteudo_final.cliente_nome_legivel)}</strong></div>
      <h3>Registro de assinaturas eletrônicas</h3>
      ${assin.map((a, i) => `<div class="rev-linha"><span>${['Avaliador', 'Controlador', 'Cliente'][i]}</span>
        <strong>${esc(a.nome)} — ${esc(fmtDataHora(a.assinado_em))}${a.latitude ? ' — local registrado' : ''}</strong></div>`).join('')}
      <p class="hash">Código de integridade (SHA-256): ${esc(f.hash_final)}</p>
      <p class="suave">O PDF para o cliente chega na próxima etapa do sistema (Prompt 4).</p>
    </section>`;
  document.getElementById('btn-voltar').onclick = () => app.voltar(f.os_id);
}
