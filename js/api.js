// Conversa com a API (Google Apps Script).
// Content-Type text/plain com JSON dentro: evita o "preflight" de CORS que o Apps Script não aceita.
import { URL_API } from '../config.js';

/** Erro de rede (sem internet, sinal fraco, servidor fora). O pedido pode ser repetido depois. */
export class ErroRede extends Error {}

export async function chamarApi(acao, dados = {}, token, tempoLimiteMs = 30000) {
  if (!navigator.onLine) throw new ErroRede('Sem internet');
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), tempoLimiteMs);
  let resp;
  try {
    resp = await fetch(URL_API, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ acao, token, dados }),
      redirect: 'follow',
      signal: controle.signal,
      cache: 'no-store'
    });
  } catch (e) {
    throw new ErroRede(e.name === 'AbortError' ? 'Internet muito lenta' : 'Sem conexão com o servidor');
  } finally {
    clearTimeout(timer);
  }
  try {
    return await resp.json();
  } catch {
    throw new ErroRede('Resposta inesperada do servidor (HTTP ' + resp.status + ')');
  }
}
