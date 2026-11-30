// PDFs gerados no próprio celular, sem internet, com a biblioteca gratuita jsPDF (licença MIT):
//  - FAES de controle de pragas (modelo oficial — ANEXO II)
//  - FAES de limpeza de caixa d'água/cisterna + memorial descritivo + informativo pós-serviço + relatório fotográfico + garantia (PDF único)
//  - Comprovante de serviço de jardinagem (J L Santos Raízes Naturais)
// O mesmo arquivo é usado pelo script que gera os PDFs de exemplo no computador (tools/gerar-pdf-exemplo.mjs).

const A4 = { w: 210, h: 297 };
const M = 10;                 // margem (mm)
const L = A4.w - 2 * M;       // largura útil
const FUSO = 'America/Sao_Paulo';
const AZUL = [19, 66, 118];
const VERDE = [47, 110, 58];
const CINZA_CAB = [233, 241, 251];

const fmtData = s => (s && /^\d{4}-\d{2}-\d{2}/.test(s)) ? s.slice(0, 10).split('-').reverse().join('/') : (s || '');
const fmtDataHora = iso => {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d);
};
const fmtHora = iso => (iso ? new Intl.DateTimeFormat('pt-BR', { timeZone: FUSO, hour: '2-digit', minute: '2-digit' }).format(new Date(iso)) : '');
const fmtNum = v => String(v ?? '').replace('.', ',');
const marca = ok => (ok ? '(X)' : '(   )');
const RAMOS = { condominio: 'Condomínio', residencia: 'Residência', industria: 'Indústria', hospital: 'Hospital', escola: 'Escola', orgao_publico: 'Órgão público', comercio: 'Comércio', outro: 'Outro' };
const PAPEIS = { avaliador: 'Responsável pela avaliação prévia', controlador: 'Controlador de pragas', executor: 'Funcionário executor', cliente: 'Cliente', rt: 'Responsável Técnico' };
const MOM = { antes: 'Antes', durante: 'Durante', depois: 'Depois', outro: 'Outro' };

/** Ferramentas de desenho (tabela com bordas, faixas, imagens, quebra de página, marca d'água e rodapé). */
function novoDesenho(jsPDF, marcaDagua) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4', compress: true });
  const d = { doc, y: M };
  const fonte = (tam, estilo = 'normal', cor = [0, 0, 0]) => { doc.setFont('helvetica', estilo); doc.setFontSize(tam); doc.setTextColor(...cor); };
  const alturaLinha = tam => tam * 0.3528 * 1.18;
  const quebrar = (texto, largura, tam, estilo = 'normal') => { fonte(tam, estilo); return doc.splitTextToSize(String(texto ?? ''), largura); };
  const marcarPagina = () => { if (marcaDagua) { fonte(40, 'bold', [232, 232, 232]); doc.text(marcaDagua, A4.w / 2, A4.h / 2 + 30, { align: 'center', angle: 35 }); } };
  d.fonte = fonte;
  d.novaPagina = () => { doc.addPage(); d.y = M; marcarPagina(); };
  d.garantir = h => { if (d.y + h > A4.h - 14) d.novaPagina(); };
  d.espaco = (h = 1.5) => { d.y += h; };
  function imagem(dataUrl, x, yy, wMax, hMax) {
    let pr = null;
    try { pr = dataUrl && doc.getImageProperties(dataUrl); } catch { pr = null; }
    if (!pr) return;
    const esc = Math.min(wMax / pr.width, hMax / pr.height); // sem distorcer: mantém a proporção do arquivo
    const w = pr.width * esc, h = pr.height * esc;
    doc.addImage(dataUrl, pr.fileType || 'PNG', x + (wMax - w) / 2, yy + (hMax - h) / 2, w, h);
  }
  /** Linha de células com borda. Célula: { w (fração), rotulo, texto, tam, estilo, cor, img, imgH, alinhar, fundo, semImagem } */
  d.linha = (celulas, { minH = 0 } = {}) => {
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
    d.garantir(h);
    let x = M;
    celulas.forEach((cel, i) => {
      const m = medidas[i];
      if (cel.fundo) { doc.setFillColor(...cel.fundo); doc.rect(x, d.y, m.w, h, 'F'); }
      doc.setDrawColor(0); doc.setLineWidth(0.25); doc.rect(x, d.y, m.w, h);
      let yy = d.y + pad;
      if (m.rot.length) {
        fonte(cel.tamRotulo || 7.5, 'bold', cel.corRotulo || [0, 0, 0]);
        doc.text(m.rot, x + pad, yy, { baseline: 'top' });
        yy += m.rot.length * alturaLinha(cel.tamRotulo || 7.5);
      }
      if (m.txt.length) {
        fonte(m.tam, cel.estilo || 'normal', cel.cor || [0, 0, 0]);
        if (cel.alinhar === 'centro') doc.text(m.txt, x + m.w / 2, yy, { baseline: 'top', align: 'center' });
        else doc.text(m.txt, x + pad, yy, { baseline: 'top' });
        yy += m.txt.length * alturaLinha(m.tam);
      }
      if (cel.img !== undefined) {
        if (cel.img) imagem(cel.img, x + pad, yy, m.w - 2 * pad, (cel.imgH || 14));
        else if (cel.semImagem) { fonte(7.5, 'italic', [90, 90, 90]); doc.text(cel.semImagem, x + pad, yy + 2, { baseline: 'top' }); }
      }
      x += m.w;
    });
    d.y += h;
  };
  d.faixa = (texto, cor = AZUL) => d.linha([{ w: 1, texto, tam: 9.5, estilo: 'bold', cor: [255, 255, 255], fundo: cor }]);
  /** Cabeçalho da empresa emissora: logomarca (arquivo original, sem distorcer) + dados. */
  d.cabecalhoEmpresa = (emp, logo) => {
    const endereco = [[emp.endereco, emp.numero].filter(Boolean).join(', '), emp.complemento, emp.bairro, [emp.municipio, emp.uf].filter(Boolean).join('/'), emp.cep ? 'CEP ' + emp.cep : ''].filter(Boolean).join(' — ');
    const contato = [emp.telefone ? 'Telefone' + (emp.whatsapp && emp.whatsapp === emp.telefone ? '/WhatsApp ' : ' ') + emp.telefone : '',
      emp.whatsapp && emp.whatsapp !== emp.telefone ? 'WhatsApp ' + emp.whatsapp : '', emp.email, emp.site, emp.instagram ? 'Instagram ' + emp.instagram : ''].filter(Boolean).join(' · ');
    const registros = ['CNPJ ' + (emp.cnpj || ''), emp.inscricao_municipal ? 'Inscrição Municipal ' + emp.inscricao_municipal : ''].filter(x => x && x !== 'CNPJ ').join(' · ');
    const licencas = [
      emp.licenca_sanitaria ? 'Alvará Sanitário nº ' + emp.licenca_sanitaria + (emp.licenca_sanitaria_validade ? ' (validade ' + fmtData(emp.licenca_sanitaria_validade) + ')' : '') : '',
      emp.cadastro_estadual ? 'Cadastro Estadual (VISA/SESA-ES) nº ' + emp.cadastro_estadual + (emp.cadastro_estadual_validade ? ' (vigência ' + (emp.cadastro_estadual_inicio ? fmtData(emp.cadastro_estadual_inicio) + ' a ' : 'até ') + fmtData(emp.cadastro_estadual_validade) + ')' : '') : '',
      emp.licenca_ambiental ? 'Licença Ambiental (LMR) nº ' + emp.licenca_ambiental + (emp.licenca_ambiental_validade ? ' (validade ' + fmtData(emp.licenca_ambiental_validade) + ')' : '') : ''
    ].filter(Boolean).join('\n');
    d.linha([
      { w: 0.28, img: logo || null, imgH: 20, semImagem: '' },
      { w: 0.72, rotulo: [emp.nome_exibicao || emp.nome_fantasia, emp.razao_social].filter(Boolean).join(' — '), tamRotulo: 10, texto: [registros, endereco, contato, licencas].filter(Boolean).join('\n'), tam: 8.5 }
    ], { minH: 24 });
  };
  d.fotos = (fotos, imagensFotos, rotuloDoc) => {
    for (let i = 0; i < fotos.length; i += 2) {
      const par = fotos.slice(i, i + 2);
      d.linha(par.map((f, j) => ({
        w: 0.5, rotulo: `Foto ${i + j + 1} — ${MOM[f.momento] || f.momento || ''} — ${fmtDataHora(f.tirada_em)}${f.latitude ? ' — local registrado' : ''}`,
        texto: f.legenda || ' ', tam: 8, img: imagensFotos[f.id], imgH: 62
      })).concat(par.length === 1 ? [{ w: 0.5, texto: ' ' }] : []));
    }
  };
  d.registroAssinaturas = (regs, titulo, hash, cor) => {
    d.novaPagina();
    d.faixa('REGISTRO DE ASSINATURAS ELETRÔNICAS', cor);
    d.espaco(2);
    d.linha([{ w: 1, texto: titulo + ' Cada assinatura registra data e hora, local (quando o aparelho permite), aparelho e o código SHA-256 do conteúdo no momento da assinatura. A assinatura do cliente travou o documento: qualquer alteração posterior muda o código de integridade abaixo.', tam: 8.5 }]);
    d.espaco(2);
    const cols = [0.2, 0.22, 0.17, 0.41];
    d.linha(['Papel', 'Nome', 'Data e hora', 'Local, aparelho e códigos'].map((t, i) => ({ w: cols[i], texto: t, tam: 8, estilo: 'bold', fundo: CINZA_CAB })));
    regs.forEach(r => d.linha(r.map((t, i) => ({ w: cols[i], texto: t, tam: i === 3 ? 6.8 : 8 }))));
    d.espaco(3);
    d.linha([{ w: 1, rotulo: 'Código de integridade (SHA-256 do conteúdo travado):', texto: hash, tam: 9, estilo: 'bold' }]);
  };
  d.rodape = texto => {
    const total = doc.getNumberOfPages();
    for (let i = 1; i <= total; i++) {
      doc.setPage(i);
      fonte(7, 'normal', [90, 90, 90]);
      doc.text(`${texto} — página ${i} de ${total}`, A4.w / 2, A4.h - 6, { align: 'center' });
    }
  };
  marcarPagina();
  return d;
}

const localAss = a => (a.latitude && a.longitude ? `Local: ${Number(a.latitude).toFixed(5)}, ${Number(a.longitude).toFixed(5)}` : 'Local: não informado');
const linhaAssinatura = (papel, a) => [PAPEIS[papel], a.nome, fmtDataHora(a.assinado_em),
  `${localAss(a)}\nAparelho: ${a.dispositivo || ''}\nImagem da assinatura: ${a.hash_arquivo || ''}\nConteúdo assinado: ${a.hash_conteudo || ''}`];

/** Reservatórios em texto: "2 em polietileno de 1.000 L e 1 em fibra de vidro de 500 L". */
export function resumoReservatorios(res = []) {
  const n = v => Number(v).toLocaleString('pt-BR');
  return res.map(r => `${r.quantidade} em ${String(r.material === 'Outro' ? (r.material_outro || 'outro material') : r.material).toLowerCase()} de ${n(r.capacidade_l)} L`).join(' e ');
}

/**
 * FAES (controle de pragas ou caixa d'água/cisterna).
 * imagens: data URLs { logo, avaliador, rt (só vem quando o RT autorizou), controlador, cliente, croqui, fotos: { [id]: dataUrl } }
 */
export function gerarPdfFaes({ jsPDF, c, hash, apoio, assinaturas = {}, imagens = {}, marcaDagua = '' }) {
  const d = novoDesenho(jsPDF, marcaDagua);
  const { linha, faixa, espaco } = d;
  const caixa = c.tipo_documento === 'faes_caixa';
  const cisterna = caixa && c.servico_reservatorio === 'cisterna';
  const emp = (apoio.emissores && apoio.emissores.dream) || apoio.empresa || {};
  const rt = apoio.rt || null;
  const rtTexto = rt ? [rt.nome, rt.funcao, rt.registro_conselho].filter(Boolean).join(' — ') : '(Responsável Técnico não cadastrado)';
  const rtImg = imagens.rt || null; // só existe quando o próprio RT cadastrou e autorizou
  const rtAprovou = c.parecer && c.parecer.alterado === 'nao' && rt;
  const assRtFaes = rtAprovou ? rtImg : null;
  const semRtFaes = !rtAprovou ? 'Parecer aguardando aprovação do RT' : (rtImg ? '' : '(assinatura do RT ainda não autorizada por ele no sistema)');
  const numero = `Nº ${c.numero_formatado} — ${fmtData(c.data_execucao)}`;
  const cli = c.cliente || {};
  const av = c.avaliador || {};

  // ---------- FAES ----------
  linha([
    { w: 0.7, texto: 'ANEXO II - FICHA DE AVALIAÇÃO PARA EXECUÇÃO DO SERVIÇO - FAES', tam: 10, estilo: 'bold' },
    { w: 0.3, texto: numero, tam: 11, estilo: 'bold', cor: [170, 0, 0], alinhar: 'centro' }
  ], { minH: 9 });
  espaco();
  d.cabecalhoEmpresa(emp, imagens.logo);
  espaco();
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

  if (caixa) {
    linha([{ w: 1, rotulo: 'Caracterização do local', texto: `Serviço: limpeza e higienização de ${cisterna ? 'cisterna' : 'caixa d\'água'} — ${resumoReservatorios(c.reservatorios)}.`, tam: 8.5 }]);
    const colR = [0.46, 0.22, 0.18, 0.14];
    linha(['Reservatório (identificação)', 'Material', 'Capacidade', 'Quantidade'].map((t, i) => ({ w: colR[i], texto: t, tam: 7.5, estilo: 'bold', fundo: CINZA_CAB })));
    (c.reservatorios || []).forEach(r => linha([
      { w: colR[0], texto: r.identificacao || '—', tam: 8 }, { w: colR[1], texto: r.material === 'Outro' ? (r.material_outro || 'Outro') : r.material, tam: 8 },
      { w: colR[2], texto: Number(r.capacidade_l).toLocaleString('pt-BR') + ' L', tam: 8 }, { w: colR[3], texto: String(r.quantidade), tam: 8 }
    ]));
    linha([{ w: 0.14, rotulo: 'Vetores e pragas encontradas durante a inspeção:' }, { w: 0.86, texto: 'Não se aplica — serviço de higienização de reservatório de água.', tam: 8.5, estilo: 'italic' }]);
  } else {
    const m2 = v => (v ? fmtNum(v) + ' m²' : '');
    linha([
      { w: 0.2, rotulo: 'Caracterização do local', texto: 'do ambiente, da área, da sala, do imóvel', tam: 7.5, estilo: 'italic' },
      { w: 0.6, rotulo: 'Descrição da área interna:', texto: c.area_interna_descricao },
      { w: 0.2, rotulo: 'Área (m²):', texto: m2(c.area_interna_m2) }
    ], { minH: 14 });
    linha([{ w: 0.2, texto: ' ' }, { w: 0.6, rotulo: 'Descrição da área externa:', texto: c.area_externa_descricao }, { w: 0.2, rotulo: 'Área (m²):', texto: m2(c.area_externa_m2) }], { minH: 14 });
    linha([{ w: 1, rotulo: 'Características das áreas vicinais e do entorno:', texto: c.areas_vicinais }], { minH: 10 });
    const pragasSis = (apoio.pragas || []).filter(p => p.mostrar_na_faes === 'sim');
    const marcadas = new Set(c.pragas || []);
    const listaGrupo = g => pragasSis.filter(p => p.grupo === g).map(p => `${marca(marcadas.has(p.nome))} ${p.nome_cientifico && g === 'roedor' ? p.nome_cientifico : p.nome}`);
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
  }
  linha([
    { w: 0.5, rotulo: 'Responsável pela avaliação prévia: (Nome e função)', texto: `${av.nome || ''}${av.funcao ? ' — Função: ' + av.funcao : ''}` },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.avaliador || null, imgH: 12, semImagem: '(assinatura não disponível)' }
  ]);
  espaco();
  linha([{ w: 1, rotulo: 'Parecer do Responsável Técnico:', texto: (c.parecer && c.parecer.texto) || '' }], { minH: 14 });
  linha([{ w: 1, texto: 'OBS: INFORMAÇÕES ADICIONAIS ÀS CONSTANTES NA FAES se farão por emissão de relatórios descritivos e/ou fotográficos dos serviços prestados.', tam: 7.5, estilo: 'italic' }]);
  linha([
    { w: 0.5, rotulo: 'Nome e nº do registro de conselho de classe:', texto: rtTexto },
    { w: 0.5, rotulo: 'Assinatura:', img: assRtFaes, imgH: 12, semImagem: semRtFaes }
  ]);
  espaco();

  faixa('EXECUÇÃO DO SERVIÇO');
  const col = [0.19, 0.12, 0.12, 0.08, 0.12, 0.25, 0.12];
  const cab = ['Nome comum do produto / Ingrediente ativo', 'Grupo químico', 'Praga alvo', 'Prazo de assistência (dias)', 'Concentração de uso', 'Observações (diluição)', 'Quantidade utilizada'];
  linha(cab.map((t, i) => ({ w: col[i], texto: t, tam: 7.5, estilo: 'bold', fundo: CINZA_CAB })));
  const produtos = c.produtos || [];
  if (caixa && !produtos.length) {
    linha([{ w: 1, texto: 'Não se aplica — limpeza e higienização de reservatório.', tam: 9, estilo: 'bold' }]);
    linha([{ w: 0.5, rotulo: 'Prazo de assistência:', texto: (c.prazo_assistencia_dias || '180') + ' dias', tam: 9 }, { w: 0.5, rotulo: 'Próxima limpeza:', texto: fmtData(c.proxima_limpeza), tam: 9 }]);
  } else if (!produtos.length) linha([{ w: 1, texto: 'Nenhum produto aplicado.', tam: 8.5, estilo: 'italic' }]);
  produtos.forEach(p => linha([
    { w: col[0], texto: [p.produto_nome, p.ingrediente_ativo].filter(Boolean).join('\n'), tam: 8 },
    { w: col[1], texto: p.grupo_quimico || '', tam: 8 },
    { w: col[2], texto: p.praga_alvo || (caixa ? 'Não se aplica' : ''), tam: 8 },
    { w: col[3], texto: p.prazo_assistencia_dias || '', tam: 8 },
    { w: col[4], texto: p.concentracao_uso || '', tam: 8.5, estilo: 'bold' },
    { w: col[5], texto: p.observacoes_diluicao || '', tam: 8 },
    { w: col[6], texto: `${fmtNum(p.quantidade)} ${p.unidade_medida || ''}`, tam: 9, estilo: 'bold' }
  ]));
  const mapa = c.mapeamento_iscas === 'sim';
  linha([{ w: 1, texto: caixa ? 'Mapeamento de Iscas: não se aplica.' : `Mapeamento de Iscas: ${marca(mapa)} sim  ${marca(c.mapeamento_iscas === 'nao')} não.${mapa ? '  Layout do mapeamento anexado (página de fotos).' : ''}`, tam: 8.5, estilo: 'bold' }]);
  if (cisterna) {
    const n = c.nr33 || {};
    linha([
      { w: 0.34, rotulo: 'NR-33 — Permissão de entrada e trabalho (PET) nº:', texto: n.pet_numero || '' },
      { w: 0.33, rotulo: 'Supervisor de entrada:', texto: n.supervisor || '' },
      { w: 0.33, rotulo: 'Vigia:', texto: n.vigia || '' }
    ]);
  }
  linha([
    { w: 0.5, rotulo: 'Responsável Técnico — Nome:', texto: rtTexto },
    { w: 0.5, rotulo: 'Assinatura:', img: assRtFaes, imgH: 12, semImagem: semRtFaes }
  ]);
  espaco();
  linha([
    { w: caixa ? 0.45 : 0.7, texto: 'COMPROVANTE DE EXECUÇÃO DO SERVIÇO', tam: 9.5, estilo: 'bold' },
    { w: caixa ? 0.27 : 0.3, rotulo: 'Data de execução:', texto: fmtData(c.data_execucao), tam: 9.5, estilo: 'bold' }
  ].concat(caixa ? [{ w: 0.28, rotulo: 'Próxima limpeza:', texto: fmtData(c.proxima_limpeza), tam: 9.5, estilo: 'bold' }] : []));
  linha([
    { w: 0.5, rotulo: 'Controlador de Pragas — Nome:', texto: (c.controlador && c.controlador.nome) || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.controlador || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  linha([{ w: 1, rotulo: 'Cliente', texto: (apoio.textos && apoio.textos.declaracao_cliente) || '', tam: 8, estilo: 'bold' }]);
  linha([
    { w: 0.5, rotulo: 'Nome:', texto: c.cliente_nome_legivel || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.cliente || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  linha([{ w: 0.5, rotulo: 'Número do telefone do Centro de Informação Toxicológica:' }, { w: 0.5, texto: emp.telefone_ceatox || '', tam: 10, estilo: 'bold' }], { minH: 8 });

  const cuidados = String(c.cuidados_cliente || '').split('\n').map(x => x.trim()).filter(Boolean);
  if (cuidados.length) {
    espaco(3);
    faixa(caixa ? 'CUIDADOS ANTES, DURANTE E DEPOIS DO SERVIÇO' : 'CUIDADOS ANTES, DURANTE E DEPOIS DO CONTROLE DE PRAGAS');
    cuidados.forEach(par => {
      const i = par.indexOf(' — ');
      linha([i > 0 ? { w: 1, rotulo: par.slice(0, i), tamRotulo: 8, texto: par.slice(i + 3), tam: 8 } : { w: 1, texto: par, tam: 8 }]);
    });
  }

  const textos = c.textos_documento || {};
  const fotos = (c.fotos || []).filter(f => imagens.fotos && imagens.fotos[f.id]);
  if (caixa) {
    // ---------- MEMORIAL DESCRITIVO ----------
    d.novaPagina();
    linha([{ w: 0.7, texto: 'MEMORIAL DESCRITIVO', tam: 11, estilo: 'bold' }, { w: 0.3, texto: numero, tam: 10, estilo: 'bold', cor: [170, 0, 0], alinhar: 'centro' }], { minH: 9 });
    espaco();
    d.cabecalhoEmpresa(emp, imagens.logo);
    espaco();
    linha([{ w: 0.66, rotulo: 'Cliente:', texto: cli.nome }, { w: 0.34, rotulo: 'Data do serviço:', texto: fmtData(c.data_execucao) }]);
    linha([{ w: 0.66, rotulo: 'Endereço:', texto: [cli.endereco, cli.municipio].filter(Boolean).join(' — ') }, { w: 0.34, rotulo: 'Próxima limpeza:', texto: fmtData(c.proxima_limpeza) }]);
    espaco(2);
    String(textos.memorial || '').split('\n').map(x => x.trim()).filter(Boolean).forEach(l => {
      const titulo = /^\d+\.\d+\s/.test(l);
      linha([{ w: 1, texto: l, tam: titulo ? 9 : 8.5, estilo: titulo ? 'bold' : 'normal', fundo: titulo ? CINZA_CAB : undefined }]);
    });
    espaco(3);
    linha([
      { w: 0.5, rotulo: 'Responsável Técnico:', texto: rtTexto, img: rtImg, imgH: 14, semImagem: rtImg ? '' : '(assinatura do RT ainda não autorizada por ele no sistema)' },
      { w: 0.5, rotulo: 'Técnico executor:', texto: (c.controlador && c.controlador.nome) || '', img: imagens.controlador || null, imgH: 14, semImagem: '' }
    ]);

    // ---------- INFORMATIVO PÓS-SERVIÇO ----------
    d.novaPagina();
    linha([{ w: 0.7, texto: 'INFORMATIVO PÓS-SERVIÇO', tam: 11, estilo: 'bold' }, { w: 0.3, texto: numero, tam: 10, estilo: 'bold', cor: [170, 0, 0], alinhar: 'centro' }], { minH: 9 });
    espaco();
    linha([{ w: 0.66, rotulo: 'Cliente:', texto: cli.nome }, { w: 0.34, rotulo: 'Data do serviço:', texto: fmtData(c.data_execucao) }]);
    espaco(2);
    linha([{ w: 1, texto: textos.informativo || '', tam: 8.5, estilo: 'italic' }]);
    espaco(2);
    const ncs = c.nao_conformidades || [];
    if (ncs.length) {
      linha([{ w: 0.45, texto: 'Não conformidade', tam: 8.5, estilo: 'bold', fundo: CINZA_CAB }, { w: 0.55, texto: 'Ação corretiva', tam: 8.5, estilo: 'bold', fundo: CINZA_CAB }]);
      ncs.forEach(n => linha([{ w: 0.45, texto: n.titulo, tam: 8 }, { w: 0.55, texto: n.acao, tam: 8 }]));
    } else {
      linha([{ w: 1, texto: textos.sem_nao_conformidade || 'Não foram identificadas não conformidades na execução do serviço.', tam: 9, estilo: 'bold' }]);
    }
    if (c.observacao_tecnico) { espaco(2); linha([{ w: 1, rotulo: 'Observações do técnico:', texto: c.observacao_tecnico }]); }

    // ---------- RELATÓRIO FOTOGRÁFICO ----------
    if (fotos.length) {
      d.novaPagina();
      faixa(`RELATÓRIO FOTOGRÁFICO — ${numero} — ${cli.nome || ''}`);
      espaco(2);
      d.fotos(fotos, imagens.fotos);
    }

    // ---------- GARANTIA ----------
    espaco(4);
    faixa('GARANTIA');
    linha([{ w: 1, texto: textos.garantia || '', tam: 9 }]);
  } else if (c.observacao_tecnico || fotos.length || (mapa && imagens.croqui)) {
    // ---------- anexos da FAES de pragas ----------
    d.novaPagina();
    faixa(`Anexos da FAES nº ${c.numero_formatado} — ${cli.nome || ''}`);
    espaco(2);
    if (c.observacao_tecnico) { linha([{ w: 1, rotulo: 'Observações do controlador de pragas:', texto: c.observacao_tecnico }]); espaco(2); }
    if (mapa && imagens.croqui) {
      linha([{ w: 1, rotulo: `Layout do mapeamento de iscas${c.mapeamento_arquivo && c.mapeamento_arquivo.origem === 'cadastro' ? ' (croqui do cadastro do endereço)' : ' (croqui fotografado no local)'}`, img: imagens.croqui, imgH: 95 }]);
      espaco(2);
    }
    d.fotos(fotos, imagens.fotos);
  }

  // ---------- registro de assinaturas ----------
  const regs = [];
  if (c.versao === '2') {
    regs.push(['Responsável pela avaliação prévia', `${av.nome}${av.funcao ? ' — ' + av.funcao : ''}`, 'Assinatura cadastrada no escritório',
      `Aplicada automaticamente.\nImagem da assinatura (SHA-256): ${av.assinatura_hash || ''}`]);
  }
  for (const papel of ['controlador', 'cliente']) {
    const a = assinaturas[papel] || (c.assinaturas || []).find(x => x.papel === papel);
    if (a) regs.push(linhaAssinatura(papel, a));
  }
  regs.push(['Responsável Técnico', rtTexto, rtAprovou ? 'Modelo de parecer aprovado' : 'Aguardando aprovação',
    (rtAprovou ? 'Parecer de modelo aprovado pelo RT no sistema.' : 'O parecer será aprovado pelo RT no painel do escritório.') +
    (rtImg ? ' Assinatura cadastrada e autorizada pelo próprio RT.' : ' Assinatura do RT ainda não autorizada por ele no sistema.')]);
  d.registroAssinaturas(regs, `FAES ${numero} — ${cli.nome || ''}.`, hash);
  d.linha([{ w: 1, texto: 'Documento gerado eletronicamente pelo Sistema Dream Service. Assinaturas colhidas na tela do aparelho do controlador de pragas.', tam: 7.5, estilo: 'italic' }]);
  d.rodape(`FAES ${numero} — ${emp.nome_exibicao || emp.nome_fantasia || emp.razao_social || ''} — integridade ${String(hash).slice(0, 16)}…`);
  return d.doc.output('arraybuffer');
}

/** Comprovante de serviço de jardinagem — J L Santos Raízes Naturais. */
export function gerarPdfComprovante({ jsPDF, c, hash, apoio, assinaturas = {}, imagens = {}, marcaDagua = '' }) {
  const d = novoDesenho(jsPDF, marcaDagua);
  const { linha, faixa, espaco } = d;
  const emp = (apoio.emissores && apoio.emissores.raizes) || {};
  const cli = c.cliente || {};
  const numero = `Nº ${c.numero_formatado} — ${fmtData(c.data_execucao)}`;
  linha([
    { w: 0.7, texto: 'COMPROVANTE DE SERVIÇO — JARDINAGEM', tam: 11, estilo: 'bold' },
    { w: 0.3, texto: numero, tam: 11, estilo: 'bold', cor: VERDE, alinhar: 'centro' }
  ], { minH: 9 });
  espaco();
  d.cabecalhoEmpresa(emp, imagens.logo);
  espaco();
  faixa('Dados do Cliente', VERDE);
  linha([{ w: 0.66, rotulo: 'Cliente:', texto: cli.nome }, { w: 0.34, rotulo: 'Telefone de contato:', texto: cli.telefone }]);
  linha([{ w: 0.66, rotulo: 'Endereço:', texto: cli.endereco }, { w: 0.34, rotulo: 'Município:', texto: cli.municipio }]);
  if (cli.contato_nome) linha([{ w: 1, rotulo: 'Contato:', texto: cli.contato_nome }]);
  espaco();
  faixa('Serviço executado', VERDE);
  const lista = (apoio.servicos_jardim || []).length ? apoio.servicos_jardim : c.servicos;
  const extras = (c.servicos || []).filter(s => !lista.includes(s));
  linha([{ w: 1, rotulo: 'Serviço(s):', texto: lista.concat(extras).map(s => `${marca((c.servicos || []).includes(s))} ${s}`).join('     '), tam: 9 }]);
  if (c.descricao_servico || c.area_total_m2) {
    linha([{ w: 0.75, rotulo: 'Descrição / local tratado:', texto: c.descricao_servico || '' }, { w: 0.25, rotulo: 'Área aproximada:', texto: c.area_total_m2 ? fmtNum(c.area_total_m2) + ' m²' : '' }]);
  }
  linha([
    { w: 0.34, rotulo: 'Data de execução:', texto: fmtData(c.data_execucao), tam: 9, estilo: 'bold' },
    { w: 0.33, rotulo: 'Chegada:', texto: fmtHora(c.chegada_em) },
    { w: 0.33, rotulo: 'Saída:', texto: fmtHora(c.saida_em) || 'registrada ao final da assinatura' }
  ]);
  linha([{ w: 1, rotulo: 'Destino dos resíduos verdes:', texto: c.residuos_destino, tam: 9 }]);
  if (c.autorizacao_prefeitura) linha([{ w: 1, rotulo: 'Autorização da prefeitura nº (corte ou supressão de árvores):', texto: c.autorizacao_prefeitura, tam: 9 }]);
  if (c.observacao_tecnico) linha([{ w: 1, rotulo: 'Observações:', texto: c.observacao_tecnico }]);
  espaco();
  linha([
    { w: 0.5, rotulo: 'Funcionário executor — Nome:', texto: (c.executor && c.executor.nome) || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.executor || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  linha([{ w: 1, rotulo: 'Cliente', texto: c.declaracao || '', tam: 8.5, estilo: 'bold' }]);
  linha([
    { w: 0.5, rotulo: 'Nome:', texto: c.cliente_nome_legivel || '' },
    { w: 0.5, rotulo: 'Assinatura:', img: imagens.cliente || null, imgH: 14, semImagem: '(assinatura não disponível)' }
  ]);
  const fotos = (c.fotos || []).filter(f => imagens.fotos && imagens.fotos[f.id]);
  if (fotos.length) {
    d.novaPagina();
    faixa(`FOTOS — ANTES E DEPOIS — ${numero}`, VERDE);
    espaco(2);
    d.fotos(fotos, imagens.fotos);
  }
  const regs = ['executor', 'cliente'].map(p => [p, assinaturas[p] || (c.assinaturas || []).find(x => x.papel === p)]).filter(x => x[1]).map(([p, a]) => linhaAssinatura(p, a));
  d.registroAssinaturas(regs, `Comprovante ${numero} — ${cli.nome || ''}.`, hash, VERDE);
  d.rodape(`Comprovante ${numero} — ${emp.nome_fantasia || emp.razao_social || ''} — integridade ${String(hash).slice(0, 16)}…`);
  return d.doc.output('arraybuffer');
}

/** Nome do arquivo: FAES_0451-26_2026-12-01_CLIENTE.pdf / COMPROVANTE_0001-26_... */
export function nomeArquivoPdf(c) {
  const cliente = String((c.cliente && c.cliente.nome) || 'cliente').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
  const prefixo = c.tipo_documento === 'comprovante_jardim' ? 'COMPROVANTE' : 'FAES';
  return `${prefixo}_${c.numero_formatado}_${c.data_execucao}_${cliente}.pdf`;
}

/** Mensagem padrão para o cliente (editável em Configurações). Troca {cliente}, {numero}, {data}. */
export function mensagemCliente(modelo, c) {
  const padrao = 'Olá! Segue o documento nº {numero} do serviço realizado em {data}.';
  return String(modelo || padrao)
    .replace(/\{cliente\}/g, (c.cliente && c.cliente.nome) || '')
    .replace(/\{numero\}/g, c.numero_formatado || '')
    .replace(/\{data\}/g, fmtData(c.data_execucao));
}

/** Troca [data], [quantidade], [material], [capacidade], [endereço] e [data + 6 meses] nos textos de caixa d'água. */
export function preencherTextoCaixa(texto, { data, proxima, reservatorios = [], endereco }) {
  const qtd = reservatorios.reduce((t, r) => t + (parseInt(r.quantidade, 10) || 0), 0);
  const unico = reservatorios.length === 1 ? reservatorios[0] : null;
  const nomeMat = r => String(r.material === 'Outro' ? (r.material_outro || 'outro material') : r.material).toLowerCase();
  const e = l => (l.length > 1 ? l.slice(0, -1).join(', ') + ' e ' + l[l.length - 1] : l.join(''));
  // vários reservatórios: 'polietileno (2) e fibra de vidro (1)' / '1.000 e 500'
  const material = unico ? nomeMat(unico) : e(reservatorios.map(r => nomeMat(r) + ' (' + r.quantidade + ')'));
  const capacidade = unico ? Number(unico.capacidade_l).toLocaleString('pt-BR') : e(reservatorios.map(r => Number(r.capacidade_l).toLocaleString('pt-BR')));
  return String(texto || '')
    .replace(/\[data \+ 6 meses\]/gi, fmtData(proxima))
    .replace(/\[data\]/gi, fmtData(data))
    .replace(/\[quantidade\]/gi, String(qtd))
    .replace(/\[material\]/gi, material)
    .replace(/\[capacidade\]/gi, capacidade)
    .replace(/\[endere[çc]o\]/gi, endereco || '');
}

/** Data + 6 meses (aaaa-mm-dd). */
export function maisSeisMeses(iso) {
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + 6);
  return d.toISOString().slice(0, 10);
}
