// PDF da FAES (Prompt 4) — gerado no próprio celular, sem internet, com a biblioteca gratuita jsPDF (licença MIT).
// Segue a ordem e as seções do modelo oficial (ANEXO II — FICHA DE AVALIAÇÃO PARA EXECUÇÃO DO SERVIÇO — FAES).
// Páginas: 1) FAES  2) observações, fotos e croqui  3) registro de assinaturas eletrônicas.
// O mesmo arquivo é usado pelo script que gera os PDFs de exemplo no computador (tools/gerar-pdf-exemplo.mjs).

const A4 = { w: 210, h: 297 };
const M = 10;                 // margem (mm)
const L = A4.w - 2 * M;       // largura útil
const FUSO = 'America/Sao_Paulo';
const AZUL = [19, 66, 118];

const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}/.test(s)) ? s.slice(0, 10).split('-').reverse().join('/') : (s || '');
const fmtDataHora = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
};
const fmtNum = v => String(v ?? '').replace('.', ',');
const marca = ok => (ok ? '(X)' : '(   )');
const RAMOS = { condominio: 'Condomínio', residencia: 'Residência', industria: 'Indústria', hospital: 'Hospital', escola: 'Escola', orgao_publico: 'Órgão público', comercio: 'Comércio', outro: 'Outro' };
const PAPEIS = { avaliador: 'Responsável pela avaliação prévia', controlador: 'Controlador de pragas', cliente: 'Cliente', rt: 'Responsável Técnico' };

/**
 * @param {object} p
 * @param {Function} p.jsPDF    construtor do jsPDF (window.jspdf.jsPDF no navegador; import 'jspdf' no Node)
 * @param {object} p.c          conteúdo final (travado) da FAES
 * @param {string} p.hash       código de integridade (SHA-256 do conteúdo)
 * @param {object} p.apoio      dados de apoio (empresa, rt, avaliador, pragas, textos)
 * @param {object} p.assinaturas registro das assinaturas { controlador, cliente } (nome, assinado_em, latitude, longitude, dispositivo, hash_*)
 * @param {object} p.imagens    data URLs: { logo, avaliador, rt, controlador, cliente, croqui, fotos: { [id]: dataUrl } }
 * @returns {ArrayBuffer}
 */
export function gerarPdfFaes({ jsPDF, c, hash, apoio, assinaturas = {}, imagens = {}, marcaDagua = '' }) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const emp = apoio.empresa || {};
  const rt = apoio.rt || null;
  const rtAprovou = c.parecer && c.parecer.alterado === 'nao' && rt;
  const numero = `Nº ${c.numero_formatado} — ${fmtData(c.data_execucao)}`;
  let y = M;

  // ---------- utilidades de desenho ----------
  const fonte = (tam, estilo = 'normal', cor = [0, 0, 0]) => { doc.setFont('helvetica', estilo); doc.setFontSize(tam); doc.setTextColor(...cor); };
  const alturaLinha = tam => tam * 0.3528 * 1.18;
  const quebrar = (texto, largura, tam, estilo = 'normal') => { fonte(tam, estilo); return doc.splitTextToSize(String(texto ?? ''), largura); };
  // marca d'água (só nos exemplos) desenhada ANTES do conteúdo, para não cobrir o texto
  const marcarPagina = () => { if (marcaDagua) { fonte(40, 'bold', [232, 232, 232]); doc.text(marcaDagua, A4.w / 2, A4.h / 2 + 30, { align: 'center', angle: 35 }); } };
  const novaPagina = () => { doc.addPage(); y = M; marcarPagina(); };
  const garantir = h => { if (y + h > A4.h - 14) novaPagina(); };
  function propsImagem(dataUrl) {
    try { return doc.getImageProperties(dataUrl); } catch { return null; }
  }
  function imagem(dataUrl, x, yy, wMax, hMax) {
    const pr = dataUrl && propsImagem(dataUrl);
    if (!pr) return;
    const esc = Math.min(wMax / pr.width, hMax / pr.height);
    const w = pr.width * esc, h = pr.height * esc;
    doc.addImage(dataUrl, pr.fileType || 'PNG', x + (wMax - w) / 2, yy + (hMax - h) / 2, w, h);
  }

  /**
   * Linha de células com borda. Cada célula: { w (fração), rotulo, texto, tam, estilo, cor, img, imgH, alinhar, fundo }
   * A altura é a maior necessária entre as células (texto quebrado + imagem).
   */
  function linha(celulas, { minH = 0, quebraPagina = true } = {}) {
    const pad = 1.4;
    const medidas = celulas.map(cel => {
      const w = cel.w * L;
      const tam = cel.tam || 8.5;
      const rot = cel.rotulo ? quebrar(cel.rotulo, w - 2 * pad, cel.tamRotulo || 7.5, 'bold') : [];
      const txt = cel.texto !== undefined && cel.texto !== null ? quebrar(cel.texto === '' ? ' ' : cel.texto, w - 2 * pad, tam, cel.estilo || 'normal') : [];
      const h = 2 * pad + rot.length * alturaLinha(cel.tamRotulo || 7.5) + txt.length * alturaLinha(tam) + (cel.img !== undefined ? (cel.imgH || 14) : 0);
      return { w, tam, rot, txt, h };
    });
    const h = Math.max(minH, ...medidas.map(m => m.h));
    if (quebraPagina) garantir(h);
    let x = M;
    celulas.forEach((cel, i) => {
      const m = medidas[i];
      if (cel.fundo) { doc.setFillColor(...cel.fundo); doc.rect(x, y, m.w, h, 'F'); }
      doc.setDrawColor(0); doc.setLineWidth(0.25); doc.rect(x, y, m.w, h);
      let yy = y + pad;
      if (m.rot.length) {
        fonte(cel.tamRotulo || 7.5, 'bold', cel.corRotulo || [0, 0, 0]);
        doc.text(m.rot, x + pad, yy, { baseline: 'top' });
        yy += m.rot.length * alturaLinha(cel.tamRotulo || 7.5);
      }
      if (m.txt.length) {
        fonte(m.tam, cel.estilo || 'normal', cel.cor || [0, 0, 0]);
        const opt = { baseline: 'top' };
        if (cel.alinhar === 'centro') doc.text(m.txt, x + m.w / 2, yy, { ...opt, align: 'center' });
        else doc.text(m.txt, x + pad, yy, opt);
        yy += m.txt.length * alturaLinha(m.tam);
      }
      if (cel.img !== undefined) {
        if (cel.img) imagem(cel.img, x + pad, yy, m.w - 2 * pad, (cel.imgH || 14));
        else if (cel.semImagem) { fonte(7.5, 'italic', [90, 90, 90]); doc.text(cel.semImagem, x + pad, yy + 2, { baseline: 'top' }); }
      }
      x += m.w;
    });
    y += h;
  }
  const faixa = (texto, cor = AZUL) => linha([{ w: 1, texto, tam: 9.5, estilo: 'bold', cor: [255, 255, 255], fundo: cor }]);
  const espaco = (h = 1.5) => { y += h; };

  // ---------- PÁGINA 1: FAES ----------
  marcarPagina();
  linha([
    { w: 0.7, texto: 'ANEXO II - FICHA DE AVALIAÇÃO PARA EXECUÇÃO DO SERVIÇO - FAES', tam: 10, estilo: 'bold' },
    { w: 0.3, texto: numero, tam: 11, estilo: 'bold', cor: [170, 0, 0], alinhar: 'centro' }
  ], { minH: 9 });
  espaco();
  const enderecoEmp = [[emp.endereco, emp.numero].filter(Boolean).join(', '), emp.complemento, emp.bairro, [emp.municipio, emp.uf].filter(Boolean).join('/'), emp.cep ? 'CEP ' + emp.cep : ''].filter(Boolean).join(' — ');
  const contatoEmp = [emp.telefone ? 'Tel. ' + emp.telefone : '', emp.whatsapp ? 'WhatsApp ' + emp.whatsapp : '', emp.email, emp.site].filter(Boolean).join(' · ');
  const registros = [emp.inscricao_municipal ? 'Inscrição Municipal: ' + emp.inscricao_municipal : '', emp.cadastro_estadual ? 'Cadastro Estadual: ' + emp.cadastro_estadual : '', emp.lmr ? 'LMR: ' + emp.lmr : ''].filter(Boolean).join(' · ');
  const licencas = [emp.licenca_sanitaria ? 'Licença Sanitária: ' + emp.licenca_sanitaria + (emp.licenca_sanitaria_validade ? ' (val. ' + fmtData(emp.licenca_sanitaria_validade) + ')' : '') : '',
    emp.licenca_ambiental ? 'Licença Ambiental: ' + emp.licenca_ambiental + (emp.licenca_ambiental_validade ? ' (val. ' + fmtData(emp.licenca_ambiental_validade) + ')' : '') : ''].filter(Boolean).join(' · ');
  linha([
    { w: 0.28, img: imagens.logo || null, imgH: 20, semImagem: '' },
    { w: 0.72, rotulo: [emp.razao_social, emp.nome_fantasia].filter(Boolean).join(' / '), tamRotulo: 10,
      texto: ['CNPJ ' + (emp.cnpj || ''), registros, enderecoEmp, contatoEmp, licencas].filter(x => x && x !== 'CNPJ ').join('\n'), tam: 8.5 }
  ], { minH: 24 });
  espaco();

  const cli = c.cliente || {};
  faixa('Dados do Cliente');
  linha([{ w: 0.66, rotulo: 'Nome da empresa:', texto: cli.nome }, { w: 0.34, rotulo: 'Ramo de Atividade:', texto: cli.ramo_atividade === 'outro' ? 'Outro: ' + cli.ramo_atividade_outro : RAMOS[cli.ramo_atividade] }]);
  linha([{ w: 0.66, rotulo: 'Endereço completo:', texto: cli.endereco }, { w: 0.34, rotulo: 'Município:', texto: cli.municipio }]);
  linha([{ w: 0.66, rotulo: 'Contato:', texto: cli.contato_nome || '' }, { w: 0.34, rotulo: 'Telefone de contato:', texto: cli.telefone }]);
  espaco();

  const prop = c.tipo_avaliacao === 'proposta_tecnica', mon = c.tipo_avaliacao === 'monitoramento';
  linha([
    { w: 0.5, texto: `${marca(prop)} PROPOSTA TÉCNICA - Data da Avaliação: ${prop ? fmtData(c.data_avaliacao) : '__/__/____'}`, tam: 8.5, estilo: 'bold' },
    { w: 0.5, texto: `${marca(mon)} MONITORAMENTO - Data da Avaliação: ${mon ? fmtData(c.data_avaliacao) : '__/__/____'}`, tam: 8.5, estilo: 'bold' }
  ], { minH: 8 });
  const m2 = v => (v ? fmtNum(v) + ' m²' : '');
  linha([
    { w: 0.2, rotulo: 'Caracterização do local', texto: 'do ambiente, da área, da sala, do imóvel', tam: 7.5, estilo: 'italic' },
    { w: 0.6, rotulo: 'Descrição da área interna:', texto: c.area_interna_descricao },
    { w: 0.2, rotulo: 'Área (m²):', texto: m2(c.area_interna_m2) }
  ], { minH: 14 });
  linha([
    { w: 0.2, texto: ' ' },
    { w: 0.6, rotulo: 'Descrição da área externa:', texto: c.area_externa_descricao },
    { w: 0.2, rotulo: 'Área (m²):', texto: m2(c.area_externa_m2) }
  ], { minH: 14 });
  linha([{ w: 1, rotulo: 'Características das áreas vicinais e do entorno:', texto: c.areas_vicinais }], { minH: 10 });

  // Vetores e pragas (checklist igual ao modelo, a partir da lista de pragas do sistema)
  const pragasSis = (apoio.pragas || []).filter(p => p.mostrar_na_faes === 'sim');
  const marcadas = new Set(c.pragas || []);
  const grupo = g => pragasSis.filter(p => p.grupo === g);
  const listaGrupo = g => grupo(g).map(p => `${marca(marcadas.has(p.nome))} ${p.nome_cientifico && g === 'roedor' ? p.nome_cientifico : p.nome}`);
  const conhecidas = new Set(pragasSis.map(p => p.nome));
  const extras = [...marcadas].filter(n => !conhecidas.has(n));
  const artropodes = listaGrupo('artropode');
  artropodes.push(`${marca(!!c.pragas_outros || extras.length)} outros: ${[c.pragas_outros, ...extras].filter(Boolean).join(', ')}`);
  const outras = listaGrupo('outras');
  outras.push(`${marca(!!c.outras_especies)} Outras espécies de interesse à saúde: ${c.outras_especies || ''}`);
  linha([
    { w: 0.14, rotulo: 'Vetores e pragas encontradas durante a inspeção:' },
    { w: 0.34, rotulo: 'Artrópodes:', texto: artropodes.join('\n'), tam: 8 },
    { w: 0.22, rotulo: 'Roedores:', texto: listaGrupo('roedor').join('\n'), tam: 8 },
    { w: 0.30, rotulo: 'Outras espécies:', texto: outras.join('\n'), tam: 8 }
  ]);
  if (c.pragas_alteradas_no_local === 'sim') linha([{ w: 1, texto: 'Pragas confirmadas/corrigidas pelo controlador de pragas no local.', tam: 7.5, estilo: 'italic' }]);
  const av = c.avaliador || {};
  linha([
    { w: 0.5, rotulo: 'Responsável pela avaliação prévia: (Nome e função)', texto: `${av.nome || ''}${av.funcao ? ' — Função: ' + av.funcao : ''}` },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.avaliador || null, imgH: 12, semImagem: '(assinatura não disponível)' }
  ]);
  espaco();

  linha([{ w: 1, rotulo: 'Parecer do Responsável Técnico:', texto: (c.parecer && c.parecer.texto) || '' }], { minH: 14 });
  linha([{ w: 1, texto: 'OBS: INFORMAÇÕES ADICIONAIS ÀS CONSTANTES NA FAES se farão por emissão de relatórios descritivos e/ou fotográficos dos serviços prestados.', tam: 7.5, estilo: 'italic' }]);
  const rtTexto = rt ? `${rt.nome}${rt.registro_conselho ? ' — ' + rt.registro_conselho : ''}` : '(Responsável Técnico não cadastrado)';
  linha([
    { w: 0.5, rotulo: 'Nome e nº do registro de conselho de classe:', texto: rtTexto },
    { w: 0.5, rotulo: 'Assinatura:', img: rtAprovou ? (imagens.rt || null) : null, imgH: 12,
      semImagem: rtAprovou ? '(assinatura não disponível)' : 'Parecer aguardando aprovação do RT' }
  ]);
  espaco();

  // Execução do serviço — produtos
  faixa('EXECUÇÃO DO SERVIÇO');
  const col = [0.19, 0.12, 0.12, 0.08, 0.12, 0.25, 0.12];
  const cab = ['Nome comum do produto / Ingrediente ativo', 'Grupo químico', 'Praga alvo', 'Prazo de assistência (dias)', 'Concentração de uso', 'Observações (diluição)', 'Quantidade utilizada'];
  linha(cab.map((t, i) => ({ w: col[i], texto: t, tam: 7.5, estilo: 'bold', fundo: [233, 241, 251] })));
  const produtos = c.produtos || [];
  if (!produtos.length) linha([{ w: 1, texto: 'Nenhum produto aplicado.', tam: 8.5, estilo: 'italic' }]);
  produtos.forEach(p => {
    linha([
      { w: col[0], texto: [p.produto_nome, p.ingrediente_ativo].filter(Boolean).join('\n'), tam: 8 },
      { w: col[1], texto: p.grupo_quimico || '', tam: 8 },
      { w: col[2], texto: p.praga_alvo || '', tam: 8 },
      { w: col[3], texto: p.prazo_assistencia_dias || '', tam: 8 },
      { w: col[4], texto: p.concentracao_uso || '', tam: 8.5, estilo: 'bold' },
      { w: col[5], texto: p.observacoes_diluicao || '', tam: 8 },
      { w: col[6], texto: `${fmtNum(p.quantidade)} ${p.unidade_medida || ''}`, tam: 9, estilo: 'bold' }
    ]);
  });
  const mapa = c.mapeamento_iscas === 'sim';
  linha([{ w: 1, texto: `Mapeamento de Iscas: ${marca(mapa)} sim  ${marca(c.mapeamento_iscas === 'nao')} não.${mapa ? '  Layout do mapeamento anexado (página de fotos).' : ''}`, tam: 8.5, estilo: 'bold' }]);
  linha([
    { w: 0.5, rotulo: 'Responsável Técnico — Nome:', texto: rtTexto },
    { w: 0.5, rotulo: 'Assinatura:', img: rtAprovou ? (imagens.rt || null) : null, imgH: 12, semImagem: rtAprovou ? '(assinatura não disponível)' : 'Aguardando aprovação do RT' }
  ]);
  espaco();

  // Comprovante de execução
  linha([
    { w: 0.7, texto: 'COMPROVANTE DE EXECUÇÃO DO SERVIÇO', tam: 9.5, estilo: 'bold' },
    { w: 0.3, rotulo: 'Data de execução:', texto: fmtData(c.data_execucao), tam: 9.5, estilo: 'bold' }
  ]);
  linha([
    { w: 0.5, rotulo: 'Controlador de Pragas — Nome:', texto: (c.controlador && c.controlador.nome) || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.controlador || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  linha([{ w: 1, rotulo: 'Cliente', texto: (apoio.textos && apoio.textos.declaracao_cliente) || '', tam: 8, estilo: 'bold' }]);
  linha([
    { w: 0.5, rotulo: 'Nome:', texto: c.cliente_nome_legivel || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.cliente || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  linha([
    { w: 0.5, rotulo: 'Número do telefone do Centro de Informação Toxicológica:' },
    { w: 0.5, texto: emp.telefone_ceatox || '', tam: 10, estilo: 'bold' }
  ], { minH: 8 });

  // ---------- Cuidados antes, durante e depois (texto editável em Configurações, travado na FAES) ----------
  const cuidados = String(c.cuidados_cliente || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (cuidados.length) {
    espaco(3);
    faixa('CUIDADOS ANTES, DURANTE E DEPOIS DO CONTROLE DE PRAGAS');
    cuidados.forEach(par => {
      const i = par.indexOf(' — ');
      linha([i > 0 ? { w: 1, rotulo: par.slice(0, i), tamRotulo: 8, texto: par.slice(i + 3), tam: 8 } : { w: 1, texto: par, tam: 8 }]);
    });
  }

  // ---------- PÁGINA 2: observações, fotos e croqui ----------
  const fotos = (c.fotos || []).filter(f => imagens.fotos && imagens.fotos[f.id]);
  if (c.observacao_tecnico || fotos.length || (mapa && imagens.croqui)) {
    novaPagina();
    faixa(`Anexos da FAES nº ${c.numero_formatado} — ${cli.nome || ''}`);
    espaco(2);
    if (c.observacao_tecnico) { linha([{ w: 1, rotulo: 'Observações do controlador de pragas:', texto: c.observacao_tecnico }]); espaco(2); }
    if (mapa && imagens.croqui) {
      linha([{ w: 1, rotulo: `Layout do mapeamento de iscas${c.mapeamento_arquivo && c.mapeamento_arquivo.origem === 'cadastro' ? ' (croqui do cadastro do endereço)' : ' (croqui fotografado no local)'}`, img: imagens.croqui, imgH: 95 }]);
      espaco(2);
    }
    const MOM = { antes: 'Antes', durante: 'Durante', depois: 'Depois', outro: 'Outro' };
    for (let i = 0; i < fotos.length; i += 2) {
      const par = fotos.slice(i, i + 2);
      linha(par.map((f, j) => ({
        w: 0.5, rotulo: `Foto ${i + j + 1} — ${MOM[f.momento] || f.momento || ''} — ${fmtDataHora(f.tirada_em)}${f.latitude ? ' — local registrado' : ''}`,
        texto: f.legenda || ' ', tam: 8, img: imagens.fotos[f.id], imgH: 62
      })).concat(par.length === 1 ? [{ w: 0.5, texto: ' ' }] : []));
    }
  }

  // ---------- ÚLTIMA PÁGINA: registro de assinaturas eletrônicas ----------
  novaPagina();
  faixa('REGISTRO DE ASSINATURAS ELETRÔNICAS');
  espaco(2);
  linha([{ w: 1, texto: `FAES nº ${c.numero_formatado} — ${cli.nome || ''} — execução em ${fmtData(c.data_execucao)}. Cada assinatura registra data e hora, local (quando o aparelho permite), aparelho e o código SHA-256 do conteúdo da FAES no momento da assinatura. A assinatura do cliente travou a FAES: qualquer alteração posterior muda o código de integridade abaixo.`, tam: 8.5 }]);
  espaco(2);
  const cols = [0.2, 0.22, 0.17, 0.41];
  linha(['Papel', 'Nome', 'Data e hora', 'Local, aparelho e códigos'].map((t, i) => ({ w: cols[i], texto: t, tam: 8, estilo: 'bold', fundo: [233, 241, 251] })));
  const local = a => (a.latitude && a.longitude ? `Local: ${Number(a.latitude).toFixed(5)}, ${Number(a.longitude).toFixed(5)}` : 'Local: não informado');
  const regs = [];
  if (c.versao === '2') {
    regs.push(['Responsável pela avaliação prévia', `${av.nome}${av.funcao ? ' — ' + av.funcao : ''}`, 'Assinatura cadastrada no escritório',
      `Aplicada automaticamente.\nImagem da assinatura (SHA-256): ${av.assinatura_hash || ''}`]);
  }
  for (const papel of ['controlador', 'cliente']) {
    const a = assinaturas[papel] || (c.assinaturas || []).find(x => x.papel === papel);
    if (!a) continue;
    regs.push([PAPEIS[papel], a.nome, fmtDataHora(a.assinado_em),
      `${local(a)}\nAparelho: ${a.dispositivo || ''}\nImagem da assinatura: ${a.hash_arquivo || ''}\nConteúdo assinado: ${a.hash_conteudo || ''}`]);
  }
  regs.push(['Responsável Técnico', rtTexto, rtAprovou ? 'Modelo de parecer aprovado' : 'Aguardando aprovação',
    rtAprovou ? 'Parecer de modelo aprovado pelo RT no sistema (assinatura cadastrada).' : 'O parecer será aprovado pelo RT no painel do escritório.']);
  regs.forEach(r => linha(r.map((t, i) => ({ w: cols[i], texto: t, tam: i === 3 ? 6.8 : 8 }))));
  espaco(3);
  linha([{ w: 1, rotulo: 'Código de integridade da FAES (SHA-256 do conteúdo travado):', texto: hash, tam: 9, estilo: 'bold' }]);
  espaco(2);
  linha([{ w: 1, texto: 'Documento gerado eletronicamente pelo Sistema Dream Service. Assinaturas colhidas na tela do aparelho do controlador de pragas.', tam: 7.5, estilo: 'italic' }]);

  // ---------- rodapé em todas as páginas ----------
  const total = doc.getNumberOfPages();
  for (let i = 1; i <= total; i++) {
    doc.setPage(i);
    fonte(7, 'normal', [90, 90, 90]);
    doc.text(`FAES ${numero} — ${emp.nome_fantasia || emp.razao_social || ''} — página ${i} de ${total} — integridade ${String(hash).slice(0, 16)}…`, A4.w / 2, A4.h - 6, { align: 'center' });
  }
  return doc.output('arraybuffer');
}

/** Nome do arquivo: FAES_0449_2026-11-26_CLIENTE.pdf */
export function nomeArquivoPdf(c) {
  const cliente = String((c.cliente && c.cliente.nome) || 'cliente').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  return `FAES_${c.numero_formatado}_${c.data_execucao}_${cliente}.pdf`;
}

/** Mensagem padrão para o cliente (a gestora edita em Configurações). Troca {cliente}, {numero}, {data}. */
export function mensagemCliente(modelo, c) {
  const padrao = 'Olá! Segue a FAES nº {numero} do serviço realizado em {data}.';
  return String(modelo || padrao)
    .replace(/\{cliente\}/g, (c.cliente && c.cliente.nome) || '')
    .replace(/\{numero\}/g, c.numero_formatado || '')
    .replace(/\{data\}/g, fmtData(c.data_execucao));
}
