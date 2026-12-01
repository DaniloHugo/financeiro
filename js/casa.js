'use strict';

/* =========================================================================
   Casa compartilhada: contas da casa (luz, internet, aluguel…) que você e quem
   mora com você veem e editam juntos. Fica no Supabase, nas tabelas casas,
   casa_membros e casa_dados, e só os membros têm acesso. Os dados pessoais de
   cada um continuam separados.
   ========================================================================= */

const CASA = {
  casa: null, membros: [], dados: null, base: null,
  carregando: false, salvando: false, erro: null,
  sujo: new Set(),
};
window.casa = CASA;

const casaSb = () => window.sync && window.sync.sb;
const casaEu = () => window.sync && window.sync.estado && window.sync.estado.usuario;
const casaCache = () => `folego.casa.${(casaEu() || {}).id || 'anon'}`;

const casaVazia = () => ({ versao: 1, contas: [], pagamentos: {}, valoresMes: {}, anexos: [] });
const normalizarCasa = c => Object.assign(casaVazia(), c || {});
const nomeMembro = id => {
  const m = CASA.membros.find(x => x.user_id === id);
  if (!m) return 'alguém';
  if (casaEu() && m.user_id === casaEu().id) return 'Você';
  return m.nome || (m.email || '').split('@')[0];
};

/* ------------------------------ servidor ------------------------------- */

async function carregarCasa() {
  if (!casaSb() || !casaEu()) { CASA.casa = null; CASA.dados = null; return window.financeiro.render(); }
  if (CASA.sujo.size) return;                 // tem alteração nossa esperando para subir
  CASA.carregando = !CASA.casa; CASA.erro = null;
  if (!CASA.casa) {
    try { Object.assign(CASA, JSON.parse(localStorage.getItem(casaCache()) || '{}')); CASA.dados = CASA.dados && normalizarCasa(CASA.dados); } catch (e) { /* sem cache */ }
  }
  window.financeiro.render();
  try {
    const sb = casaSb();
    const { data: minhas, error: e1 } = await sb.from('casa_membros').select('casa_id').eq('user_id', casaEu().id).limit(1);
    if (e1) throw e1;
    if (!minhas.length) { Object.assign(CASA, { casa: null, membros: [], dados: null, base: null }); localStorage.removeItem(casaCache()); return; }
    const id = minhas[0].casa_id;
    const [casa, membros, dados] = await Promise.all([
      sb.from('casas').select('*').eq('id', id).single(),
      sb.from('casa_membros').select('*').eq('casa_id', id).order('entrou_em'),
      sb.from('casa_dados').select('conteudo, atualizado_em').eq('casa_id', id).single(),
    ]);
    for (const r of [casa, membros, dados]) if (r.error) throw r.error;
    Object.assign(CASA, { casa: casa.data, membros: membros.data, dados: normalizarCasa(dados.data.conteudo), base: dados.data.atualizado_em });
    localStorage.setItem(casaCache(), JSON.stringify({ casa: CASA.casa, membros: CASA.membros, dados: CASA.dados, base: CASA.base }));
  } catch (e) {
    console.error(e);
    CASA.erro = /fetch|network|load failed/i.test(e.message || '') ? 'Sem conexão: mostrando a última versão salva da casa.' : (e.message || String(e));
  } finally {
    CASA.carregando = false;
    window.financeiro.render();
  }
}

/* Junta as alterações feitas aqui com a versão mais nova do servidor (se a outra pessoa mexeu no meio tempo). */
function mesclarCasa(remoto, local, sujo) {
  const r = normalizarCasa(JSON.parse(JSON.stringify(remoto)));
  for (const chave of sujo) {
    const [tipo, ...resto] = chave.split(':');
    const id = resto.join(':');
    if (tipo === 'conta' || tipo === 'anexo') {
      const lista = tipo === 'conta' ? 'contas' : 'anexos';
      const meu = local[lista].find(x => x.id === id);
      r[lista] = r[lista].filter(x => x.id !== id);
      if (meu) r[lista].push(meu);
    } else if (tipo === 'pag' || tipo === 'val') {
      const mapa = tipo === 'pag' ? 'pagamentos' : 'valoresMes';
      if (local[mapa][id] !== undefined) r[mapa][id] = local[mapa][id]; else delete r[mapa][id];
    }
  }
  return r;
}

let esperaCasa = null;
function editarCasa(mudanca, chaves) {
  mudanca(CASA.dados);
  chaves.forEach(k => CASA.sujo.add(k));
  window.financeiro.render();
  clearTimeout(esperaCasa);
  esperaCasa = setTimeout(enviarCasa, 600);
}

async function enviarCasa() {
  if (!CASA.sujo.size || CASA.salvando) return;
  CASA.salvando = true; window.financeiro.render();
  const enviando = new Set(CASA.sujo);
  try {
    const sb = casaSb();
    const { data: remoto, error: e1 } = await sb.from('casa_dados').select('conteudo, atualizado_em').eq('casa_id', CASA.casa.id).single();
    if (e1) throw e1;
    const final = remoto.atualizado_em === CASA.base ? CASA.dados : mesclarCasa(remoto.conteudo, CASA.dados, enviando);
    const { data, error } = await sb.from('casa_dados')
      .update({ conteudo: final, atualizado_em: new Date().toISOString(), atualizado_por: casaEu().id })
      .eq('casa_id', CASA.casa.id).select('atualizado_em').single();
    if (error) throw error;
    enviando.forEach(k => CASA.sujo.delete(k));
    CASA.dados = CASA.sujo.size ? mesclarCasa(final, CASA.dados, CASA.sujo) : normalizarCasa(final);
    CASA.base = data.atualizado_em; CASA.erro = null;
    localStorage.setItem(casaCache(), JSON.stringify({ casa: CASA.casa, membros: CASA.membros, dados: CASA.dados, base: CASA.base }));
  } catch (e) {
    console.error(e);
    CASA.erro = 'Não consegui salvar na casa agora (sem internet?). Vou tentar de novo quando a conexão voltar.';
  } finally {
    CASA.salvando = false;
    window.financeiro.render();
    if (CASA.sujo.size && !CASA.erro) enviarCasa();
  }
}

/* ------------------------------- cálculos ------------------------------- */

const contasDaCasaNoMes = ym => CASA.dados ? CASA.dados.contas.filter(c => valeNoMes(c, ym)) : [];
const chaveCasa = (c, ym) => `${c.id}:${ym}`;
const valorCasa = (c, ym) => { const pg = CASA.dados.pagamentos[chaveCasa(c, ym)]; return pg ? pg.valor : (CASA.dados.valoresMes[chaveCasa(c, ym)] ?? c.valor); };

/* Quanto cabe a cada pessoa numa conta: dividida igualmente ou de uma pessoa só. */
function partesCasa(c, valor) {
  const ids = CASA.membros.map(m => m.user_id);
  if (c.divisao && c.divisao !== 'dividido' && ids.includes(c.divisao)) return { [c.divisao]: valor };
  return Object.fromEntries(ids.map(id => [id, r2(valor / ids.length)]));
}
const textoDivisao = c => (!c.divisao || c.divisao === 'dividido' || !CASA.membros.some(m => m.user_id === c.divisao))
  ? (CASA.membros.length > 1 ? 'dividida' : 'dividida (quando houver mais gente)') : `só ${nomeMembro(c.divisao) === 'Você' ? 'você' : nomeMembro(c.divisao)}`;

function acertoDoMes(ym) {
  const saldo = Object.fromEntries(CASA.membros.map(m => [m.user_id, 0]));
  for (const c of contasDaCasaNoMes(ym)) {
    const pg = CASA.dados.pagamentos[chaveCasa(c, ym)];
    if (!pg) continue;
    for (const [id, parte] of Object.entries(partesCasa(c, pg.valor))) saldo[id] = r2((saldo[id] || 0) - parte);
    saldo[pg.por] = r2((saldo[pg.por] || 0) + pg.valor);
  }
  return saldo;   // positivo = pagou a mais (tem a receber); negativo = deve
}

/* Sua parte das contas da casa, para entrar no seu "Contas do mês". */
CASA.itensPessoais = ym => {
  if (!CASA.dados || !casaEu()) return [];
  return contasDaCasaNoMes(ym).map(c => {
    const valor = valorCasa(c, ym);
    const minha = partesCasa(c, valor)[casaEu().id] || 0;
    if (!minha) return null;
    return { tipo: 'casa', id: c.id, nome: `Casa: ${c.nome}`, valor: minha, data: dataNoMes(ym, c.dia), categoria: c.categoria, essencial: true, ok: !!CASA.dados.pagamentos[chaveCasa(c, ym)], mes: ym };
  }).filter(Boolean);
};

/* -------------------------------- ações --------------------------------- */

function formContaCasa(id) {
  const x = CASA.dados.contas.find(c => c.id === id) || {};
  abrirForm({
    titulo: id ? 'Editar conta da casa' : 'Nova conta da casa',
    texto: 'Contas que são da casa e que todos os moradores veem: luz, água, internet, aluguel, condomínio…',
    semSalvar: true,
    campos: [
      { nome: 'nome', rotulo: 'Nome', obrig: true },
      { nome: 'categoria', rotulo: 'Categoria', tipo: 'select', opcoes: CATEGORIAS.map(c => ({ v: c, t: c })), padrao: 'Moradia' },
      { nome: 'valor', rotulo: 'Valor (R$), uma média se variar', tipo: 'dinheiro', obrig: true },
      { nome: 'dia', rotulo: 'Dia do vencimento', tipo: 'dia', obrig: true, padrao: 10 },
      { nome: 'divisao', rotulo: 'Quem paga', tipo: 'select', opcoes: [{ v: 'dividido', t: 'Dividida igualmente' }, ...CASA.membros.map(m => ({ v: m.user_id, t: `Só ${nomeMembro(m.user_id) === 'Você' ? 'eu' : nomeMembro(m.user_id)}` }))], padrao: 'dividido' },
      { nome: 'recorrente', rotulo: 'Repete todo mês', tipo: 'checkbox', padrao: true },
      { nome: 'mes', rotulo: 'Mês (só para conta que não repete)', tipo: 'mes', padrao: ui.mes },
      { nome: 'inicio', rotulo: 'Começa em (opcional)', tipo: 'mes' },
      { nome: 'ate', rotulo: 'Último mês (opcional)', tipo: 'mes' },
    ],
    valores: x,
    aoSalvar: d => {
      if (!d.recorrente && !d.mes) { alert('Informe o mês da conta avulsa.'); return false; }
      const cid = id || uid();
      editarCasa(c => { c.contas = c.contas.filter(k => k.id !== cid).concat({ ...x, ...d, id: cid }); }, [`conta:${cid}`]);
    },
  });
}

function pagarContaCasa(id, ym) {
  const c = CASA.dados.contas.find(k => k.id === id);
  const k = chaveCasa(c, ym);
  const pg = CASA.dados.pagamentos[k];
  if (pg) {
    if (!confirm(`Desmarcar o pagamento de "${c.nome}" em ${nomeMes(ym)}?`)) return;
    if (pg.por === casaEu().id && pg.contaPessoal) {
      const conta = S.contasBancarias.find(x => x.id === pg.contaPessoal);
      if (conta) { conta.saldo = r2(conta.saldo + pg.valor); salvar(); }
    }
    return editarCasa(d => { delete d.pagamentos[k]; }, [`pag:${k}`]);
  }
  abrirForm({
    titulo: `Pago: ${c.nome} (${nomeMes(ym)})`,
    semSalvar: true,
    campos: [
      { nome: 'valor', rotulo: 'Valor pago (R$)', tipo: 'dinheiro', obrig: true },
      { nome: 'por', rotulo: 'Quem pagou', tipo: 'select', opcoes: CASA.membros.map(m => ({ v: m.user_id, t: nomeMembro(m.user_id) === 'Você' ? 'Eu' : nomeMembro(m.user_id) })) },
      { nome: 'conta', rotulo: 'Se foi você: saiu de qual conta', tipo: 'select', opcoes: opcoesContas() },
    ],
    valores: { valor: valorCasa(c, ym), por: casaEu().id, conta: (S.contasBancarias[0] || {}).id || '' },
    aoSalvar: d => {
      const meu = d.por === casaEu().id;
      const contaPessoal = meu && d.conta ? d.conta : null;
      if (contaPessoal) {
        const conta = S.contasBancarias.find(x => x.id === contaPessoal);
        if (conta) { conta.saldo = r2(conta.saldo - d.valor); salvar(); }
      }
      editarCasa(x => { x.pagamentos[k] = { valor: d.valor, por: d.por, contaPessoal, em: new Date().toISOString() }; }, [`pag:${k}`]);
    },
  });
}

function valorDoMesCasa(id, ym) {
  const c = CASA.dados.contas.find(k => k.id === id);
  const k = chaveCasa(c, ym);
  abrirForm({
    titulo: `${c.nome}: valor de ${nomeMes(ym)}`,
    texto: `Para contas que mudam todo mês, como a luz. O valor padrão é ${fm(c.valor)}.`,
    semSalvar: true,
    campos: [{ nome: 'valor', rotulo: 'Valor deste mês (R$)', tipo: 'dinheiro', obrig: true }],
    valores: { valor: CASA.dados.valoresMes[k] ?? c.valor },
    aoSalvar: d => editarCasa(x => { x.valoresMes[k] = d.valor; }, [`val:${k}`]),
  });
}

async function anexarArquivoCasa(contaId, ym, arquivo) {
  if (arquivo.size > 10 * 1024 * 1024) return alert('Arquivo grande demais (máximo de 10 MB).');
  const nomeLimpo = arquivo.name.normalize('NFD').replace(/[^\w.\-]+/g, '_').slice(-60);
  const caminho = `${CASA.casa.id}/${ym}/${uid()}-${nomeLimpo}`;
  CASA.enviandoArquivo = `${contaId}:${ym}`; window.financeiro.render();
  const { error } = await casaSb().storage.from('casa').upload(caminho, arquivo, { contentType: arquivo.type || 'application/octet-stream' });
  CASA.enviandoArquivo = null;
  if (error) { alert('Não consegui enviar o arquivo: ' + error.message); return window.financeiro.render(); }
  const id = uid();
  editarCasa(d => { d.anexos.push({ id, contaId, mes: ym, caminho, nome: arquivo.name, por: casaEu().id, em: new Date().toISOString() }); }, [`anexo:${id}`]);
}

async function verAnexoCasa(id) {
  const a = CASA.dados.anexos.find(x => x.id === id);
  const janela = window.open('', '_blank');
  const { data, error } = await casaSb().storage.from('casa').createSignedUrl(a.caminho, 120);
  if (error) { if (janela) janela.close(); return alert('Não consegui abrir o arquivo: ' + error.message); }
  if (janela) janela.location = data.signedUrl; else location.href = data.signedUrl;
}

async function excluirAnexoCasa(id) {
  const a = CASA.dados.anexos.find(x => x.id === id);
  if (!a || !confirm(`Excluir o arquivo "${a.nome}"?`)) return;
  await casaSb().storage.from('casa').remove([a.caminho]);
  editarCasa(d => { d.anexos = d.anexos.filter(x => x.id !== id); }, [`anexo:${id}`]);
}

/* Se a conexão com o servidor ainda não carregou (ou o navegador misturou versões), avisa em vez de falhar calado. */
const semServidor = () => {
  if (casaSb()) return false;
  alert('Não consegui falar com o servidor agora. Recarregue a página (Ctrl+F5 no computador; no celular, feche e abra o app) e tente de novo.');
  return true;
};

Object.assign(window.acoesExtras = window.acoesExtras || {}, {
  'casa-criar': () => !semServidor() && abrirForm({
    titulo: 'Criar a casa',
    texto: 'Depois você convida quem mora com você. Cada pessoa continua com as finanças pessoais separadas.',
    semSalvar: true,
    campos: [
      { nome: 'nome', rotulo: 'Nome da casa', obrig: true, padrao: 'Nossa casa' },
      { nome: 'meuNome', rotulo: 'Seu nome (aparece para os outros)', obrig: true },
    ],
    aoSalvar: d => {
      casaSb().rpc('criar_casa', { nome_casa: d.nome, meu_nome: d.meuNome }).then(({ error }) => {
        if (error) alert('Não consegui criar a casa: ' + error.message);
        carregarCasa();
      });
    },
  }),
  'casa-convidar': () => !semServidor() && abrirForm({
    titulo: 'Convidar para a casa',
    texto: 'A pessoa precisa já ter uma conta no Fôlego. Ela vai ver só as contas da casa, nunca as suas finanças pessoais.',
    semSalvar: true,
    campos: [
      { nome: 'email', rotulo: 'E-mail da conta dela', tipo: 'email', obrig: true },
      { nome: 'nome', rotulo: 'Nome', obrig: true },
    ],
    aoSalvar: d => {
      casaSb().rpc('adicionar_membro', { c: CASA.casa.id, email_pessoa: d.email, nome_pessoa: d.nome }).then(({ data, error }) => {
        if (error) alert('Não consegui convidar: ' + error.message);
        else if (data === 'nao_encontrado') alert('Não achei nenhuma conta com esse e-mail. Primeiro a pessoa precisa criar a conta dela no Fôlego.');
        else alert(`${d.nome} agora faz parte da casa!`);
        carregarCasa();
      });
    },
  }),
  'casa-remover': b => {
    if (!confirm(`Tirar ${nomeMembro(b.dataset.id)} da casa? A pessoa deixa de ver as contas da casa.`)) return;
    casaSb().rpc('remover_membro', { c: CASA.casa.id, pessoa: b.dataset.id }).then(({ error }) => {
      if (error) alert(error.message);
      carregarCasa();
    });
  },
  'casa-nova-conta': () => formContaCasa(),
  'casa-editar': b => formContaCasa(b.dataset.id),
  'casa-excluir': b => {
    const c = CASA.dados.contas.find(k => k.id === b.dataset.id);
    if (c && confirm(`Excluir "${c.nome}" das contas da casa? Isso vale para todos os moradores.`)) editarCasa(d => { d.contas = d.contas.filter(k => k.id !== c.id); }, [`conta:${c.id}`]);
  },
  'casa-pagar': b => pagarContaCasa(b.dataset.id, b.dataset.m),
  'casa-valor': b => valorDoMesCasa(b.dataset.id, b.dataset.m),
  'casa-anexar': b => { const inp = document.getElementById('casa-arquivo'); inp.dataset.conta = b.dataset.id; inp.dataset.mes = b.dataset.m; inp.click(); },
  'casa-ver-anexo': b => verAnexoCasa(b.dataset.id),
  'casa-excluir-anexo': b => excluirAnexoCasa(b.dataset.id),
  'casa-recarregar': () => carregarCasa(),
});

document.getElementById('conteudo').addEventListener('change', e => {
  if (e.target.id !== 'casa-arquivo' || !e.target.files[0]) return;
  anexarArquivoCasa(e.target.dataset.conta, e.target.dataset.mes, e.target.files[0]);
  e.target.value = '';
});

/* -------------------------------- tela --------------------------------- */

function telaCasa() {
  const sy = window.sync;
  if (!sy) return '<h2>Casa</h2><div class="cartao vazio">A casa compartilhada precisa de internet. Abra o app conectado para carregar.</div>';
  if (!casaEu()) return `<h2>Casa</h2><div class="cartao"><p>A aba Casa reúne as contas da casa (luz, internet, aluguel…) para você e quem mora com você verem juntos.</p><p class="muted">Entre na sua conta em <strong>Saldo e renda</strong> para usar.</p></div>`;
  if (CASA.carregando && !CASA.casa) return '<h2>Casa</h2><div class="cartao vazio">Carregando a casa…</div>';
  if (!CASA.casa) {
    return `<h2>Casa</h2><div class="cartao">
      <div class="nome-cel" style="margin-bottom:12px"><span class="chip-cat" style="--c:#6366f1">🏠</span><div class="txt"><span class="titulo">Contas da casa, compartilhadas</span><span class="muted pequeno">Luz, água, internet, aluguel… quem mora com você vê e edita junto. As finanças pessoais de cada um continuam separadas.</span></div></div>
      ${CASA.erro ? `<div class="alerta critico"><span class="ic">!</span><span>${esc(CASA.erro)}</span></div>` : ''}
      <button class="pri" data-a="casa-criar">Criar a casa</button></div>`;
  }

  const ym = ui.mes, d = CASA.dados, euId = casaEu().id;
  const contas = contasDaCasaNoMes(ym).sort((a, b) => a.dia - b.dia);
  const total = soma(contas, c => valorCasa(c, ym));
  const pago = soma(contas.filter(c => d.pagamentos[chaveCasa(c, ym)]), c => valorCasa(c, ym));
  const minha = soma(contas, c => partesCasa(c, valorCasa(c, ym))[euId] || 0);
  const souDono = CASA.membros.some(m => m.user_id === euId && m.papel === 'dono');

  let h = `<h2>${esc(CASA.casa.nome)}</h2><div class="cartao">
    <div class="barra-acoes" style="margin:0;justify-content:space-between">
      <div class="barra-acoes" style="margin:0">${CASA.membros.map(m => `<span class="selo ${m.user_id === euId ? 'bom' : ''}">${m.papel === 'dono' ? '👑 ' : ''}${esc(nomeMembro(m.user_id))}${souDono && m.papel !== 'dono' ? ` <button class="lnk perigo" style="padding:0 2px" data-a="casa-remover" data-id="${m.user_id}" aria-label="Remover">×</button>` : ''}</span>`).join('')}</div>
      <div class="barra-acoes" style="margin:0"><button class="sec" data-a="casa-convidar">+ Convidar pessoa</button><button class="lnk" data-a="casa-recarregar">atualizar</button></div>
    </div>
    ${CASA.erro ? `<div class="alerta atencao" style="margin-top:10px"><span class="ic">!</span><span>${esc(CASA.erro)}</span></div>` : ''}
    ${CASA.salvando || CASA.sujo.size ? '<p class="muted pequeno" style="margin:8px 0 0">Salvando na casa…</p>' : ''}
  </div>`;

  h += seletorMes();
  h += `<div class="grade">
    ${tile('Contas da casa no mês', fm(total), `${contas.length} conta(s)`)}
    ${tile('Já pago', fm(pago))}
    ${tile('Falta pagar', fm(total - pago))}
    ${tile('Sua parte', fm(minha), 'entra no seu "Contas do mês"')}
  </div>`;
  h += `<div class="barra-acoes"><button class="pri" data-a="casa-nova-conta">+ Nova conta da casa</button></div>`;

  h += `<h2>Contas de ${esc(nomeMes(ym))}</h2><div class="cartao">`;
  h += contas.length ? `<table><thead><tr><th>Vence</th><th>Conta</th><th>Quem paga</th><th class="num">Valor</th><th>Arquivo</th><th></th></tr></thead><tbody>
    ${contas.map(c => {
      const k = chaveCasa(c, ym), pg = d.pagamentos[k];
      const anexos = d.anexos.filter(a => a.contaId === c.id && a.mes === ym);
      const enviando = CASA.enviandoArquivo === k;
      const atrasada = !pg && dataNoMes(ym, c.dia) < hoje();
      return `<tr class="${pg ? 'pago' : ''}">
        <td class="data">${fd(dataNoMes(ym, c.dia))}</td>
        <td>${nomeCel(c, c.nome, `${atrasada ? '<span class="selo critico">! vencida</span>' : ''}${pg ? `<span class="selo bom">pago por ${esc(nomeMembro(pg.por).toLowerCase() === 'você' ? 'você' : nomeMembro(pg.por))}</span>` : ''}`)}</td>
        <td class="muted">${esc(textoDivisao(c))}</td>
        <td class="num">${fm(valorCasa(c, ym))}${pg ? '' : ` <button class="lnk" data-a="casa-valor" data-id="${c.id}" data-m="${ym}">valor</button>`}</td>
        <td>${anexos.map(a => `<span class="selo"><button class="lnk" style="padding:0" data-a="casa-ver-anexo" data-id="${a.id}">📄 ver</button> <button class="lnk perigo" style="padding:0 2px" data-a="casa-excluir-anexo" data-id="${a.id}" aria-label="Excluir arquivo">×</button></span>`).join(' ')}
          <button class="lnk" data-a="casa-anexar" data-id="${c.id}" data-m="${ym}">${enviando ? 'enviando…' : '📎 anexar'}</button></td>
        <td class="num"><button class="mini${pg ? ' feito' : ''}" data-a="casa-pagar" data-id="${c.id}" data-m="${ym}">${pg ? '✓ pago' : 'paguei'}</button></td>
      </tr>`;
    }).join('')}</tbody></table>` : '<div class="vazio">Nenhuma conta da casa neste mês. Comece por "+ Nova conta da casa".</div>';
  h += '</div><input type="file" id="casa-arquivo" hidden accept="application/pdf,image/*">';

  if (CASA.membros.length > 1) {
    const ac = acertoDoMes(ym);
    const credores = Object.entries(ac).filter(([, v]) => v > 0.009).sort((a, b) => b[1] - a[1]);
    const devedores = Object.entries(ac).filter(([, v]) => v < -0.009).sort((a, b) => a[1] - b[1]);
    const linhas = [];
    const cr = credores.map(x => [...x]), dv = devedores.map(x => [...x]);
    while (cr.length && dv.length) {
      const v = Math.min(cr[0][1], -dv[0][1]);
      linhas.push(`<strong>${esc(nomeMembro(dv[0][0]))}</strong> ${nomeMembro(dv[0][0]) === 'Você' ? 'deve' : 'deve'} <strong>${fm(v)}</strong> para <strong>${esc(nomeMembro(cr[0][0]) === 'Você' ? 'você' : nomeMembro(cr[0][0]))}</strong>`);
      cr[0][1] = r2(cr[0][1] - v); dv[0][1] = r2(dv[0][1] + v);
      if (cr[0][1] < 0.01) cr.shift();
      if (dv[0][1] > -0.01) dv.shift();
    }
    h += `<h2>Acerto do mês</h2><div class="cartao">${linhas.length
      ? linhas.map(l => `<div class="alerta info"><span class="ic">⇄</span><span>${l}</span></div>`).join('')
      : '<div class="alerta bom"><span class="ic">✓</span><span>Tudo certo: ninguém deve nada a ninguém pelas contas já pagas.</span></div>'}
      <p class="muted pequeno">Conta só o que já foi marcado como pago. Contas divididas valem metade para cada um; "só eu/só ela" vale inteira para a pessoa.</p></div>`;
  }

  if (d.contas.length) {
    h += `<h2>Contas cadastradas da casa</h2><div class="cartao"><table><thead><tr><th>Nome</th><th>Quem paga</th><th class="num">Dia</th><th class="num">Valor</th><th></th></tr></thead><tbody>
      ${d.contas.map(c => `<tr><td>${nomeCel(c, c.nome, `${c.recorrente === false ? `<span class="selo">só ${esc(nomeMes(c.mes))}</span>` : ''}${c.inicio ? `<span class="selo">desde ${esc(nomeMes(c.inicio))}</span>` : ''}${c.ate ? `<span class="selo">até ${esc(nomeMes(c.ate))}</span>` : ''}`)}</td><td class="muted">${esc(textoDivisao(c))}</td><td class="num">${c.dia}</td><td class="num">${fm(c.valor)}</td>
        <td class="num"><button class="lnk" data-a="casa-editar" data-id="${c.id}">editar</button><button class="lnk perigo" data-a="casa-excluir" data-id="${c.id}">excluir</button></td></tr>`).join('')}
    </tbody></table></div>`;
  }
  return h;
}
(window.telasExtras = window.telasExtras || {}).casa = telaCasa;

/* ------------------------------ ligações ------------------------------- */

window.addEventListener('folego-sessao', () => { CASA.casa = null; CASA.dados = null; CASA.sujo.clear(); carregarCasa(); });
window.addEventListener('folego-sync-pronto', () => { if (casaEu()) carregarCasa(); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && casaEu()) carregarCasa(); });
window.addEventListener('online', () => { if (CASA.sujo.size) { CASA.erro = null; enviarCasa(); } else if (casaEu()) carregarCasa(); });
if (casaEu()) carregarCasa();
window.financeiro.render();
