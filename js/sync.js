// Login e sincronização com o Supabase.
// O app continua funcionando sem isto (sem internet, por exemplo): os dados ficam no aparelho
// e são enviados quando a conexão voltar.
import { SUPABASE_URL, SUPABASE_KEY, CADASTRO_ABERTO } from './config.js?v=8';

const F = window.financeiro;
const CHAVE_DONO = 'financeiro.nuvem.usuario';   // de quem são os dados guardados neste aparelho
const CHAVE_PENDENTE = 'financeiro.nuvem.pendente';

const estado = { usuario: null, status: 'off', ultima: null, erro: null };
const sync = { estado, configurado: !!(SUPABASE_URL && SUPABASE_KEY), cadastroAberto: CADASTRO_ABERTO };
window.sync = sync;

const atualizarTela = () => F.render();
const msgErro = e => {
  const m = (e && (e.message || e.error_description)) || String(e);
  if (/Invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos.';
  if (/Email not confirmed/i.test(m)) return 'Confirme o e-mail primeiro: abra o link que chegou na sua caixa de entrada.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Sem conexão. Os dados ficam guardados e são enviados quando a internet voltar.';
  if (/Signups not allowed/i.test(m)) return 'Novos cadastros estão desativados.';
  return m;
};

if (sync.configurado) {
  const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2');
  const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } });

  async function enviar() {
    if (!estado.usuario) return;
    const dados = F.get();
    estado.status = 'sincronizando'; atualizarTela();
    const { error } = await sb.from('dados').upsert({
      user_id: estado.usuario.id,
      conteudo: dados,
      atualizado_em: dados.atualizadoEm || new Date().toISOString(),
    });
    if (error) {
      localStorage.setItem(CHAVE_PENDENTE, '1');
      estado.status = 'pendente'; estado.erro = msgErro(error);
    } else {
      localStorage.removeItem(CHAVE_PENDENTE);
      localStorage.setItem(CHAVE_DONO, estado.usuario.id);
      estado.status = 'ok'; estado.erro = null; estado.ultima = new Date().toISOString();
    }
    atualizarTela();
  }

  async function sincronizar() {
    if (!estado.usuario) return;
    estado.status = 'sincronizando'; atualizarTela();
    const { data, error } = await sb.from('dados').select('conteudo, atualizado_em').maybeSingle();
    if (error) { estado.status = 'erro'; estado.erro = msgErro(error); return atualizarTela(); }

    const local = F.get();
    const temLocal = !!local.atualizadoEm;
    const jaEraDesteUsuario = localStorage.getItem(CHAVE_DONO) === estado.usuario.id;

    if (!data) {
      // Conta nova: o que está neste aparelho vira a primeira versão na nuvem.
      if (temLocal) return enviar();
    } else if (!temLocal) {
      F.substituir(data.conteudo);
    } else if (!jaEraDesteUsuario) {
      // Aparelho com dados que nunca foram sincronizados com esta conta: perguntar antes de sobrescrever.
      const quando = new Date(data.atualizado_em).toLocaleString('pt-BR');
      if (confirm(`Encontrei seus dados na nuvem (atualizados em ${quando}).\n\nOK = usar os dados da nuvem neste aparelho (recomendado)\nCancelar = manter os deste aparelho e substituir os da nuvem`)) {
        F.substituir(data.conteudo);
      } else {
        return enviar();
      }
    } else if (localStorage.getItem(CHAVE_PENDENTE) === '1') {
      return enviar();                      // tem alteração feita aqui (offline) que ainda não subiu
    } else if ((data.conteudo.atualizadoEm || '') > local.atualizadoEm) {
      F.substituir(data.conteudo);          // a nuvem está mais nova: veio de outro aparelho
    } else if (local.atualizadoEm > (data.conteudo.atualizadoEm || '')) {
      return enviar();                      // este aparelho está mais novo
    }
    localStorage.setItem(CHAVE_DONO, estado.usuario.id);
    localStorage.removeItem(CHAVE_PENDENTE);
    estado.status = 'ok'; estado.erro = null; estado.ultima = new Date().toISOString();
    atualizarTela();
  }

  let espera = null;
  F.aoSalvar = () => {
    if (!estado.usuario) return;
    localStorage.setItem(CHAVE_PENDENTE, '1');
    estado.status = 'pendente';
    clearTimeout(espera);
    espera = setTimeout(enviar, 1200);
  };

  sync.sincronizar = sincronizar;
  sync.entrar = async (email, senha) => {
    const { error } = await sb.auth.signInWithPassword({ email, password: senha });
    if (error) { estado.erro = msgErro(error); return estado.erro; }
    estado.erro = null;
  };
  sync.criarConta = async (email, senha) => {
    const { data, error } = await sb.auth.signUp({ email, password: senha, options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) { estado.erro = msgErro(error); return estado.erro; }
    estado.erro = null;
    if (!data.session) return 'Conta criada! Abra o e-mail de confirmação que enviamos e depois entre com seu e-mail e senha.';
  };
  sync.sair = async (apagarLocal) => {
    await sb.auth.signOut();
    localStorage.removeItem(CHAVE_DONO);
    localStorage.removeItem(CHAVE_PENDENTE);
    if (apagarLocal) F.substituir({ versao: 1 });
    estado.usuario = null; estado.status = 'off'; estado.ultima = null;
    atualizarTela();
  };

  sync.sb = sb;   // usado também pela Casa compartilhada (js/casa.js)

  sb.auth.onAuthStateChange((evento, sessao) => {
    const antes = estado.usuario && estado.usuario.id;
    estado.usuario = sessao ? sessao.user : null;
    if ((estado.usuario && estado.usuario.id) !== antes) {
      if (estado.usuario) setTimeout(sincronizar, 0);
      window.dispatchEvent(new CustomEvent('folego-sessao', { detail: estado.usuario }));
    }
    atualizarTela();
  });

  // Puxa as novidades quando o app volta para a tela ou a internet volta.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronizar(); });
  window.addEventListener('online', () => {
    if (localStorage.getItem(CHAVE_PENDENTE) === '1') enviar(); else sincronizar();
  });
}

window.dispatchEvent(new Event('folego-sync-pronto'));
atualizarTela();
