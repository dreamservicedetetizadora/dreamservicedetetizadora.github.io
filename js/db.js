// Armazenamento no próprio celular (IndexedDB): sessão, serviços baixados e fila de envio.
// O que está aqui continua guardado mesmo sem internet e depois de fechar o aplicativo.

const NOME = 'dream-tecnico';
const VERSAO = 2; // 2: FAES e arquivos (fotos/assinaturas)
let conexao = null;

function abrir() {
  if (conexao) return conexao;
  conexao = new Promise((resolve, reject) => {
    const req = indexedDB.open(NOME, VERSAO);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('fila')) db.createObjectStore('fila', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('faes')) db.createObjectStore('faes', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('arquivos')) db.createObjectStore('arquivos', { keyPath: 'id' });
    };
    req.onblocked = () => console.warn('Atualização do banco local aguardando outra aba fechar.');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return conexao;
}

async function operacao(loja, modo, fn) {
  const db = await abrir();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(loja, modo);
    const resultado = fn(tx.objectStore(loja));
    tx.oncomplete = () => resolve(resultado && 'result' in resultado ? resultado.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Gravação cancelada'));
  });
}

export const kvLer = chave => operacao('kv', 'readonly', s => s.get(chave));
export const kvGravar = (chave, valor) => operacao('kv', 'readwrite', s => s.put(valor, chave));
export const kvApagar = chave => operacao('kv', 'readwrite', s => s.delete(chave));

/** Coloca um item na fila de envio. Devolve o id do item. */
export const filaAdicionar = item => operacao('fila', 'readwrite', s => s.add({ ...item, criado_em: new Date().toISOString(), situacao: 'pendente' }));
export const filaListar = () => operacao('fila', 'readonly', s => s.getAll());
export const filaAtualizar = item => operacao('fila', 'readwrite', s => s.put(item));
export const filaRemover = id => operacao('fila', 'readwrite', s => s.delete(id));

// FAES (rascunhos e travadas) e arquivos (Blob da foto/assinatura), guardados no celular
export const faesObter = id => operacao('faes', 'readonly', s => s.get(id));
export const faesGravar = f => operacao('faes', 'readwrite', s => s.put(f));
export const faesListar = () => operacao('faes', 'readonly', s => s.getAll());
export const arquivoObter = id => operacao('arquivos', 'readonly', s => s.get(id));
export const arquivoGravar = a => operacao('arquivos', 'readwrite', s => s.put(a));
export const arquivoApagar = id => operacao('arquivos', 'readwrite', s => s.delete(id));
export const faesApagar = id => operacao('faes', 'readwrite', s => s.delete(id));

/** Pede ao navegador para não apagar os dados do aplicativo quando faltar espaço. */
export async function pedirArmazenamentoPersistente() {
  try {
    if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
      await navigator.storage.persist();
    }
  } catch { /* nem todo navegador permite; segue normalmente */ }
}
