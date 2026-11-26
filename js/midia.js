// Fotos (comprimidas no próprio celular) e assinatura na tela (canvas).

const LADO_MAX = 1600;   // pixels (regra do CLAUDE.md)
const QUALIDADE = 0.7;   // JPEG

/** Reduz a foto para no máximo 1600 px e JPEG 0,7. Devolve um Blob. */
export async function comprimirFoto(arquivo) {
  let imagem;
  try {
    imagem = await createImageBitmap(arquivo, { imageOrientation: 'from-image' });
  } catch {
    imagem = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Não foi possível abrir a foto.'));
      img.src = URL.createObjectURL(arquivo);
    });
  }
  const w = imagem.width, h = imagem.height;
  const escala = Math.min(1, LADO_MAX / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * escala);
  canvas.height = Math.round(h * escala);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(imagem, 0, 0, canvas.width, canvas.height);
  if (imagem.close) imagem.close();
  return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Falha ao comprimir a foto.')), 'image/jpeg', QUALIDADE));
}

/** Abre a câmera (ou galeria) e devolve o arquivo escolhido, ou null. */
export function escolherFoto() {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.capture = 'environment';
    input.onchange = () => resolve(input.files && input.files[0] ? input.files[0] : null);
    input.click();
  });
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * Tela cheia para assinar. Devolve { blob (PNG), nome } ou null se cancelar.
 * opcoes: { titulo, nome, pedirNome, rotuloNome, textoAcima }
 */
export function pedirAssinatura({ titulo, nome = '', pedirNome = true, rotuloNome = 'Nome', textoAcima = '' }) {
  return new Promise(resolve => {
    const cx = document.createElement('div');
    cx.className = 'assinatura-tela';
    cx.setAttribute('role', 'dialog');
    cx.setAttribute('aria-modal', 'true');
    cx.innerHTML = `
      <div class="assinatura-caixa">
        <h2>${esc(titulo)}</h2>
        ${textoAcima ? `<p class="declaracao">${esc(textoAcima)}</p>` : ''}
        ${pedirNome ? `<label class="campo"><span>${esc(rotuloNome)}</span><input class="nome-assinante" value="${esc(nome)}" autocomplete="off"></label>` : ''}
        <p class="suave">Assine com o dedo no quadro abaixo.</p>
        <canvas class="assinatura-quadro" aria-label="Quadro de assinatura"></canvas>
        <div class="assinatura-botoes">
          <button type="button" class="btn btn-claro" data-a="limpar">Limpar</button>
          <button type="button" class="btn btn-claro" data-a="cancelar">Cancelar</button>
          <button type="button" class="btn btn-verde" data-a="ok">Confirmar assinatura</button>
        </div>
        <p class="erro" hidden></p>
      </div>`;
    document.body.appendChild(cx);
    document.body.style.overflow = 'hidden';
    const canvas = cx.querySelector('canvas');
    const ctx = canvas.getContext('2d');
    let tracos = 0, desenhando = false, ultimo = null;

    function preparar() {
      const r = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, r.width, r.height);
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = '#0b2a6b';
      tracos = 0;
    }
    preparar();
    const ponto = e => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
    canvas.addEventListener('pointerdown', e => { e.preventDefault(); canvas.setPointerCapture(e.pointerId); desenhando = true; ultimo = ponto(e); });
    canvas.addEventListener('pointermove', e => {
      if (!desenhando) return;
      e.preventDefault();
      const p = ponto(e);
      ctx.beginPath(); ctx.moveTo(ultimo.x, ultimo.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      ultimo = p; tracos++;
    });
    const parar = () => { desenhando = false; };
    canvas.addEventListener('pointerup', parar);
    canvas.addEventListener('pointercancel', parar);

    const fechar = valor => { document.body.style.overflow = ''; cx.remove(); resolve(valor); };
    const msgErro = cx.querySelector('.erro');
    cx.addEventListener('click', e => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a === 'limpar') preparar();
      if (a === 'cancelar') fechar(null);
      if (a === 'ok') {
        const nomeDigitado = pedirNome ? cx.querySelector('.nome-assinante').value.trim() : nome;
        if (pedirNome && nomeDigitado.length < 3) { msgErro.textContent = 'Escreva o nome (legível).'; msgErro.hidden = false; return; }
        if (tracos < 8) { msgErro.textContent = 'Assine no quadro antes de confirmar.'; msgErro.hidden = false; return; }
        canvas.toBlob(b => fechar({ blob: b, nome: nomeDigitado }), 'image/png');
      }
    });
  });
}
