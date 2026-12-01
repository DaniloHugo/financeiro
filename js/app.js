'use strict';

/* =========================================================================
   Fôlego — app pessoal de finanças que roda direto no navegador.
   Todos os dados ficam no localStorage desta máquina (nada vai para a internet).
   ========================================================================= */

const CHAVE = 'financeiro.dados.v1';

const vazio = () => ({
  versao: 1,
  contasBancarias: [],   // {id, nome, saldo}
  receitas: [],          // {id, nome, valor, dia}            — mensais (salário etc.)
  despesas: [],          // {id, nome, valor, dia, categoria, essencial, recorrente, mes}
  pagamentos: {},        // "tipo:id:AAAA-MM" -> {valor, conta}
  cartoes: [],           // {id, nome, limite, fechamento, vencimento, jurosRotativo}
  faturas: [],           // {id, cartaoId, mes, valor}        — valor real da fatura, mês do vencimento
  parcelamentos: [],     // {id, cartaoId, descricao, valorParcela, totalParcelas, primeiraFatura}
  dividas: [],           // {id, nome, saldoDevedor, parcela, dia, juros, parcelasRestantes}
  metas: [],             // {id, nome, alvo, guardado, prazo}
  importacoes: [],       // faturas anexadas: {id, cartaoId, mes, arquivo, lancamentos: [{d,m,y,descricao,valor,credito,parcela,categoria,dono}]}
  regrasGastos: {},      // o que o app aprendeu com suas correções: "palavras da compra" -> {categoria, dono}
});

let S = carregar();
const ui = { aba: (location.hash || '#painel').slice(1), mes: null };

function carregar() {
  try {
    const bruto = localStorage.getItem(CHAVE);
    if (bruto) return Object.assign(vazio(), JSON.parse(bruto));
  } catch (e) { console.error(e); }
  return vazio();
}
function salvar() {
  S.atualizadoEm = new Date().toISOString();
  localStorage.setItem(CHAVE, JSON.stringify(S));
  render();
  if (window.financeiro.aoSalvar) window.financeiro.aoSalvar();
}

/* Ponte para a sincronização (js/sync.js). Trocar os dados por aqui não dispara um novo envio. */
window.financeiro = {
  get: () => S,
  substituir(dados) {
    S = Object.assign(vazio(), dados);
    localStorage.setItem(CHAVE, JSON.stringify(S));
    render();
  },
  render: () => render(),
  aoSalvar: null,
};

/* ----------------------------- utilitários ----------------------------- */

const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-4);
const r2 = n => Math.round((n || 0) * 100) / 100;
const soma = (lista, f) => r2(lista.reduce((s, x) => s + (f ? f(x) : x), 0));
const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const fm = v => BRL.format(v || 0);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function lerDinheiro(s) {
  if (typeof s === 'number') return r2(s);
  s = String(s || '').trim().replace(/[R$\s]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = parseFloat(s);
  return isNaN(n) ? 0 : r2(n);
}
const dinheiroParaCampo = v => (v || v === 0) ? String(r2(v)).replace('.', ',') : '';

const pad = n => String(n).padStart(2, '0');
const ymDe = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
function hoje() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
const mesAtual = () => ymDe(hoje());
function somaMes(ym, n) { const [y, m] = ym.split('-').map(Number); return ymDe(new Date(y, m - 1 + n, 1)); }
function difMeses(a, b) { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + (mb - ma); }
function dataNoMes(ym, dia) {
  const [y, m] = ym.split('-').map(Number);
  const ultimo = new Date(y, m, 0).getDate();
  return new Date(y, m - 1, Math.min(Math.max(1, dia || 1), ultimo));
}
const difDias = (a, b) => Math.round((b - a) / 86400000);
const fd = d => d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
const nomeMes = ym => { const s = dataNoMes(ym, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' }); return s.charAt(0).toUpperCase() + s.slice(1); };

const CATEGORIAS = ['Moradia', 'Casamento', 'Luz', 'Água', 'Gás', 'Internet/Telefone', 'Mercado', 'Transporte', 'Saúde', 'Educação', 'Assinaturas', 'Lazer', 'Outros'];
const ESSENCIAIS = ['Moradia', 'Luz', 'Água', 'Gás', 'Mercado', 'Saúde'];

/* ------------------------------ cálculos ------------------------------- */

const saldoTotal = () => soma(S.contasBancarias, c => c.saldo);
const contaNome = id => (S.contasBancarias.find(c => c.id === id) || {}).nome;

/** Em qual fatura cai uma compra feita em `data`, e quantos dias até pagar. */
function cicloCompra(c, data = hoje()) {
  let fech = dataNoMes(ymDe(data), c.fechamento);
  if (data >= fech) fech = dataNoMes(somaMes(ymDe(data), 1), c.fechamento); // no dia do fechamento já vai para a próxima
  let venc = dataNoMes(ymDe(fech), c.vencimento);
  if (venc <= fech) venc = dataNoMes(somaMes(ymDe(fech), 1), c.vencimento);
  return { fechamento: fech, vencimento: venc, mesFatura: ymDe(venc), prazo: difDias(data, venc) };
}

function parcelasNoMes(cartaoId, ym) {
  return S.parcelamentos
    .filter(p => p.cartaoId === cartaoId)
    .map(p => ({ p, n: difMeses(p.primeiraFatura, ym) + 1 }))
    .filter(x => x.n >= 1 && x.n <= x.p.totalParcelas);
}

/** Quantas parcelas de uma compra ainda não foram pagas (faturas passadas contam como pagas). */
function parcelasRestantes(p, c) {
  let n = 0;
  for (let i = 0; i < p.totalParcelas; i++) {
    const m = somaMes(p.primeiraFatura, i);
    if (m >= mesAtual() && !fatura(c, m).paga) n++;
  }
  return n;
}

/** A conta/renda vale neste mês? (recorrente dentro de início/fim, ou avulsa do mês) */
function valeNoMes(x, ym) {
  if (x.recorrente === false) return x.mes === ym;
  return (!x.inicio || ym >= x.inicio) && (!x.ate || ym <= x.ate);
}
/** Contas fixas cobradas direto no cartão (assinaturas etc.): entram na fatura, não como conta separada. */
const despesasNoCartao = (cartaoId, ym) => S.despesas.filter(d => d.cartaoId === cartaoId && valeNoMes(d, ym));

function fatura(c, ym) {
  const registro = S.faturas.find(f => f.cartaoId === c.id && f.mes === ym);
  const parcelas = parcelasNoMes(c.id, ym);
  const soParcelas = soma(parcelas, x => x.p.valorParcela);
  const previsto = r2(soParcelas + soma(despesasNoCartao(c.id, ym), d => d.valor));
  const pg = S.pagamentos[`fat:${c.id}:${ym}`];
  const paga = !!pg && !pg.parcial;
  const base = registro ? registro.valor : previsto;
  const jaPago = pg ? pg.valor : 0;
  return {
    valor: paga ? pg.valor : base,                          // valor da fatura
    falta: paga ? 0 : r2(Math.max(0, base - jaPago)),       // o que ainda falta pagar dela
    jaPago, lancada: !!registro, previsto, soParcelas, registro, parcelas, paga,
  };
}

/* Situação de um pagamento/recebimento: nada feito, parcial (falta uma parte) ou quitado.
   "valor" é o que ainda falta (é o que entra nas previsões); "total" é o valor cheio. */
function situacao(k, esperado) {
  const pg = S.pagamentos[k];
  if (!pg) return { ok: false, parcial: false, jaPago: 0, valor: esperado, total: esperado };
  if (pg.parcial) return { ok: false, parcial: true, jaPago: pg.valor, valor: r2(Math.max(0, esperado - pg.valor)), total: esperado };
  return { ok: true, parcial: false, jaPago: pg.valor, valor: pg.valor, total: pg.valor };
}

/** Quanto do limite está comprometido: faturas lançadas não pagas + parcelas futuras.
    Assinaturas futuras não contam: ainda não foram cobradas nem ocupam limite. */
function comprometido(c) {
  const atual = mesAtual();
  let total = soma(S.faturas.filter(f => f.cartaoId === c.id && f.mes < atual && !S.pagamentos[`fat:${c.id}:${f.mes}`]), f => f.valor);
  for (let i = 0; i < 72; i++) {
    const f = fatura(c, somaMes(atual, i));
    if (!f.paga) total += Math.max(0, (f.lancada ? f.valor : f.soParcelas) - f.jaPago);
  }
  return r2(total);
}

function itensDoMes(ym) {
  const itens = [];
  for (const r of S.receitas) {
    if (!valeNoMes(r, ym)) continue;
    itens.push({ tipo: 'rec', id: r.id, nome: r.nome, ...situacao(`rec:${r.id}:${ym}`, r.valor), data: dataNoMes(ym, r.dia), entrada: true });
  }
  for (const d of S.despesas) {
    if (d.cartaoId || !valeNoMes(d, ym)) continue;
    itens.push({ tipo: 'desp', id: d.id, nome: d.nome, ...situacao(`desp:${d.id}:${ym}`, d.valor), data: dataNoMes(ym, d.dia), categoria: d.categoria, essencial: !!d.essencial });
  }
  for (const c of S.cartoes) {
    const f = fatura(c, ym);
    if (f.valor > 0 || f.lancada) itens.push({ tipo: 'fat', id: c.id, nome: `Fatura ${c.nome}`, valor: f.paga ? f.valor : f.falta, total: f.valor, jaPago: f.jaPago, parcial: !f.paga && f.jaPago > 0, data: dataNoMes(ym, c.vencimento), previsto: !f.lancada && !f.paga, juros: c.jurosRotativo, ok: f.paga });
  }
  for (const d of S.dividas) {
    const k = `div:${d.id}:${ym}`;
    if (d.parcela > 0 && (d.parcelasRestantes > 0 || S.pagamentos[k])) {
      itens.push({ tipo: 'div', id: d.id, nome: d.nome, ...situacao(k, d.parcela), data: dataNoMes(ym, d.dia), juros: d.juros });
    }
  }
  // Sua parte das contas da casa compartilhada (js/casa.js), quando você está logado e faz parte de uma casa.
  if (window.casa && window.casa.itensPessoais) itens.push(...window.casa.itensPessoais(ym));
  itens.forEach(i => { i.mes = ym; });
  return itens.sort((a, b) => a.data - b.data);
}

/** Saldo previsto no começo de um mês futuro (saldo de hoje + tudo que falta entrar/sair até lá). */
function saldoInicial(ym) {
  let s = saldoTotal();
  for (let m = mesAtual(); m < ym; m = somaMes(m, 1)) {
    for (const i of itensDoMes(m)) if (!i.ok) s += i.entrada ? i.valor : -i.valor;
  }
  return r2(s);
}

function prioridade(i) {
  if (i.tipo === 'desp' && i.essencial) return { g: 1, rot: 'Essencial', cls: 'critico' };
  if (i.tipo === 'fat') return { g: 2, rot: 'Cartão: pague o total', cls: 'atencao' };
  if (i.tipo === 'div') return { g: 3, rot: `Dívida${i.juros ? ` · ${i.juros}% a.m.` : ''}`, cls: 'atencao' };
  return { g: 4, rot: 'Pode esperar', cls: '' };
}
function ordemPagamento(ym) {
  return itensDoMes(ym).filter(i => !i.entrada && !i.ok).sort((a, b) => {
    const pa = prioridade(a), pb = prioridade(b);
    if (pa.g !== pb.g) return pa.g - pb.g;
    if (pa.g === 3 && (b.juros || 0) !== (a.juros || 0)) return (b.juros || 0) - (a.juros || 0);
    return a.data - b.data;
  });
}

function resumoMensal(ym = mesAtual()) {
  const renda = soma(S.receitas.filter(r => r.recorrente !== false && valeNoMes(r, ym)), r => r.valor);
  const fixas = S.despesas.filter(d => d.recorrente !== false && !d.cartaoId && valeNoMes(d, ym));
  const essenciais = soma(fixas.filter(d => d.essencial), d => d.valor);
  const outrasFixas = soma(fixas.filter(d => !d.essencial), d => d.valor);
  const cartoes = soma(S.cartoes, c => fatura(c, ym).valor);
  const parcelasDividas = soma(S.dividas.filter(d => d.parcelasRestantes > 0), d => d.parcela);
  const gastos = r2(essenciais + outrasFixas + cartoes + parcelasDividas);
  return { renda, essenciais, outrasFixas, cartoes, parcelasDividas, gastos, sobra: r2(renda - gastos) };
}

function totalDevendo() {
  const cartoes = soma(S.cartoes, comprometido);
  const dividas = soma(S.dividas, d => d.saldoDevedor);
  return { cartoes, dividas, total: r2(cartoes + dividas) };
}

function alertas() {
  const lista = [];
  const h = hoje(), atual = mesAtual();
  const itens = itensDoMes(atual);
  const atrasados = itens.filter(i => !i.entrada && !i.ok && i.data < h);
  if (atrasados.length) lista.push({ cls: 'critico', ic: '!', txt: `${atrasados.length} conta(s) vencida(s) sem pagamento: ${atrasados.map(i => esc(i.nome)).join(', ')}.` });
  const semana = [...itens, ...itensDoMes(somaMes(atual, 1))].filter(i => !i.entrada && !i.ok && i.data >= h && difDias(h, i.data) <= 7);
  if (semana.length) lista.push({ cls: 'atencao', ic: '⏰', txt: `Vence em até 7 dias: ${semana.map(i => `${esc(i.nome)} (${fd(i.data)}, ${fm(i.valor)})`).join('; ')}.` });

  const pendentesSaida = soma(itens.filter(i => !i.entrada && !i.ok), i => i.valor);
  const pendentesEntrada = soma(itens.filter(i => i.entrada && !i.ok), i => i.valor);
  const sobra = r2(saldoTotal() + pendentesEntrada - pendentesSaida);
  if (S.contasBancarias.length && sobra < 0) lista.push({ cls: 'critico', ic: '!', txt: `Pelo previsto, faltam ${fm(-sobra)} para fechar o mês. Veja a ordem de pagamento em "Contas do mês".` });

  const res = resumoMensal();
  if (res.renda > 0 && res.cartoes / res.renda > 0.3) lista.push({ cls: 'atencao', ic: '!', txt: `As faturas deste mês somam ${Math.round(res.cartoes / res.renda * 100)}% da sua renda. O ideal é ficar abaixo de 30%.` });

  for (const c of S.cartoes) {
    const uso = c.limite ? comprometido(c) / c.limite : 0;
    if (uso >= 0.8) lista.push({ cls: uso >= 0.95 ? 'critico' : 'atencao', ic: '!', txt: `Cartão ${esc(c.nome)}: ${Math.round(uso * 100)}% do limite comprometido. Evite novas compras parceladas nele.` });
  }
  if (S.dividas.some(d => d.juros >= 5)) lista.push({ cls: 'atencao', ic: '%', txt: 'Você tem dívida com juros de 5% ao mês ou mais. Quitar ela antes rende mais do que quase qualquer aplicação.' });
  if (res.renda > 0 && !S.metas.some(m => /reserva|emerg/i.test(m.nome))) lista.push({ cls: 'info', ic: 'i', txt: 'Você ainda não tem uma meta de reserva de emergência. Veja a sugestão em "Planejar e guardar".' });
  return lista;
}

/* ------------------------------ formulário ----------------------------- */

const modal = document.getElementById('modal');
const modalForm = document.getElementById('modal-form');
document.getElementById('modal-cancelar').onclick = () => modal.close();

function abrirForm({ titulo, texto = '', campos, valores = {}, aoSalvar, semSalvar = false }) {
  document.getElementById('modal-titulo').textContent = titulo;
  document.getElementById('modal-texto').textContent = texto;
  document.getElementById('modal-campos').innerHTML = campos.map(c => {
    const v = valores[c.nome] ?? c.padrao;
    const dica = c.dica ? `<div class="dica">${esc(c.dica)}</div>` : '';
    const req = c.obrig ? 'required' : '';
    if (c.tipo === 'checkbox') return `<div class="campo check"><label><input type="checkbox" name="${c.nome}" ${v ? 'checked' : ''}> ${esc(c.rotulo)}</label>${dica}</div>`;
    let input;
    if (c.tipo === 'select') input = `<select name="${c.nome}">${c.opcoes.map(o => `<option value="${esc(o.v)}" ${String(o.v) === String(v ?? '') ? 'selected' : ''}>${esc(o.t)}</option>`).join('')}</select>`;
    else if (c.tipo === 'dinheiro') input = `<input name="${c.nome}" inputmode="decimal" placeholder="0,00" value="${esc(dinheiroParaCampo(v))}" ${req}>`;
    else if (c.tipo === 'dia') input = `<input name="${c.nome}" type="number" min="1" max="31" value="${esc(v ?? '')}" ${req}>`;
    else if (c.tipo === 'inteiro') input = `<input name="${c.nome}" type="number" min="0" step="1" value="${esc(v ?? '')}" ${req}>`;
    else if (c.tipo === 'percentual') input = `<input name="${c.nome}" inputmode="decimal" placeholder="0" value="${esc(v ?? '')}">`;
    else if (c.tipo === 'mes') input = `<input name="${c.nome}" type="month" value="${esc(v ?? '')}" ${req}>`;
    else if (c.tipo === 'email') input = `<input name="${c.nome}" type="email" autocomplete="username" value="${esc(v ?? '')}" ${req}>`;
    else if (c.tipo === 'senha') input = `<input name="${c.nome}" type="password" minlength="8" autocomplete="${c.nova ? 'new-password' : 'current-password'}" ${req}>`;
    else input = `<input name="${c.nome}" value="${esc(v ?? '')}" ${req}>`;
    return `<div class="campo"><label>${esc(c.rotulo)}</label>${input}${dica}</div>`;
  }).join('');
  modalForm.onsubmit = e => {
    e.preventDefault();
    const d = {};
    for (const c of campos) {
      const el = modalForm.elements[c.nome];
      if (c.tipo === 'checkbox') d[c.nome] = el.checked;
      else if (c.tipo === 'dinheiro') d[c.nome] = lerDinheiro(el.value);
      else if (['dia', 'inteiro'].includes(c.tipo)) d[c.nome] = parseInt(el.value, 10) || 0;
      else if (c.tipo === 'percentual') d[c.nome] = parseFloat(String(el.value).replace(',', '.')) || 0;
      else d[c.nome] = el.value.trim();
    }
    if (aoSalvar(d) !== false) { modal.close(); if (!semSalvar) salvar(); }
  };
  modal.showModal();
  const primeiro = modal.querySelector('input,select');
  if (primeiro) primeiro.focus();
}

const opcoesContas = (comNenhuma = true) => [
  ...S.contasBancarias.map(c => ({ v: c.id, t: c.nome })),
  ...(comNenhuma ? [{ v: '', t: 'Não mexer no saldo' }] : []),
];
const opcoesCartoes = () => S.cartoes.map(c => ({ v: c.id, t: c.nome }));

/* --------------------------- ações (cadastros) -------------------------- */

const formularios = {
  conta: (id) => {
    const x = S.contasBancarias.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar conta/carteira' : 'Nova conta/carteira',
      texto: 'Onde está o seu dinheiro hoje: conta corrente, poupança, dinheiro em espécie…',
      campos: [
        { nome: 'nome', rotulo: 'Nome', obrig: true, padrao: 'Conta corrente' },
        { nome: 'saldo', rotulo: 'Saldo atual (R$)', tipo: 'dinheiro', obrig: true },
      ],
      valores: x,
      aoSalvar: d => { id ? Object.assign(x, d) : S.contasBancarias.push({ id: uid(), ...d }); },
    });
  },
  receita: (id) => {
    const x = S.receitas.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar renda' : 'Nova renda',
      campos: [
        { nome: 'nome', rotulo: 'Descrição', obrig: true, padrao: 'Salário' },
        { nome: 'valor', rotulo: 'Valor líquido (R$)', tipo: 'dinheiro', obrig: true },
        { nome: 'dia', rotulo: 'Dia em que cai na conta', tipo: 'dia', obrig: true, padrao: 5 },
        { nome: 'recorrente', rotulo: 'Entra todo mês', tipo: 'checkbox', padrao: true, dica: 'Desmarque para entradas avulsas: 13º, presente, freela, reembolso.' },
        { nome: 'mes', rotulo: 'Mês (só para entrada avulsa)', tipo: 'mes', padrao: ui.mes },
      ],
      valores: x,
      aoSalvar: d => {
        if (!d.recorrente && !d.mes) { alert('Informe o mês da entrada avulsa.'); return false; }
        id ? Object.assign(x, d) : S.receitas.push({ id: uid(), ...d });
      },
    });
  },
  despesa: (id) => {
    const x = S.despesas.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar conta' : 'Nova conta (luz, água, aluguel…)',
      campos: [
        { nome: 'nome', rotulo: 'Nome', obrig: true },
        { nome: 'categoria', rotulo: 'Categoria', tipo: 'select', opcoes: CATEGORIAS.map(c => ({ v: c, t: c })), padrao: 'Outros' },
        { nome: 'valor', rotulo: 'Valor (R$), uma média se variar', tipo: 'dinheiro', obrig: true },
        { nome: 'dia', rotulo: 'Dia do vencimento', tipo: 'dia', obrig: true, padrao: 10 },
        { nome: 'essencial', rotulo: 'É essencial (moradia, luz, água, saúde…)', tipo: 'checkbox', padrao: true },
        { nome: 'recorrente', rotulo: 'Repete todo mês', tipo: 'checkbox', padrao: true },
        { nome: 'mes', rotulo: 'Mês (só para conta que não repete)', tipo: 'mes', padrao: ui.mes },
        { nome: 'inicio', rotulo: 'Começa em (opcional)', tipo: 'mes' },
        { nome: 'ate', rotulo: 'Último mês (opcional)', tipo: 'mes', dica: 'Para parcelas combinadas com pessoas: pedra, edredom…' },
        { nome: 'cartaoId', rotulo: 'É cobrada direto no cartão?', tipo: 'select', opcoes: [{ v: '', t: 'Não, pago separado' }, ...opcoesCartoes()], dica: 'Assinaturas no cartão entram na previsão da fatura, e não como conta separada.' },
      ],
      valores: x,
      aoSalvar: d => {
        if (!d.recorrente && !d.mes) { alert('Informe o mês da conta avulsa.'); return false; }
        id ? Object.assign(x, d) : S.despesas.push({ id: uid(), ...d });
      },
    });
  },
  cartao: (id) => {
    const x = S.cartoes.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar cartão' : 'Novo cartão de crédito',
      campos: [
        { nome: 'nome', rotulo: 'Nome', obrig: true, padrao: 'Inter' },
        { nome: 'limite', rotulo: 'Limite total (R$)', tipo: 'dinheiro', obrig: true },
        { nome: 'fechamento', rotulo: 'Dia em que a fatura fecha', tipo: 'dia', obrig: true, dica: 'Está no app do banco, normalmente como "melhor dia de compra".' },
        { nome: 'vencimento', rotulo: 'Dia do vencimento', tipo: 'dia', obrig: true },
        { nome: 'jurosRotativo', rotulo: 'Juros do rotativo (% ao mês)', tipo: 'percentual', dica: 'Aparece na fatura. Usado para ordenar o que pagar primeiro.' },
      ],
      valores: x,
      aoSalvar: d => { id ? Object.assign(x, d) : S.cartoes.push({ id: uid(), ...d }); },
    });
  },
  fatura: (cartaoId, mes) => {
    const c = S.cartoes.find(k => k.id === cartaoId);
    const f = fatura(c, mes);
    abrirForm({
      titulo: `Fatura ${c.nome}: ${nomeMes(mes)}`,
      texto: `Valor fechado da fatura que vence em ${fd(dataNoMes(mes, c.vencimento))}. Enquanto não houver valor lançado, o app usa a soma das parcelas (${fm(f.previsto)}).`,
      campos: [{ nome: 'valor', rotulo: 'Valor da fatura (R$)', tipo: 'dinheiro', obrig: true }],
      valores: { valor: f.registro ? f.registro.valor : (f.previsto || '') },
      aoSalvar: d => { f.registro ? (f.registro.valor = d.valor) : S.faturas.push({ id: uid(), cartaoId, mes, valor: d.valor }); },
    });
  },
  parcelamento: (id, cartaoId) => {
    const x = S.parcelamentos.find(p => p.id === id) || {};
    const cId = x.cartaoId || cartaoId || (S.cartoes[0] || {}).id;
    const c = S.cartoes.find(k => k.id === cId);
    abrirForm({
      titulo: id ? 'Editar compra parcelada' : 'Nova compra parcelada',
      texto: 'As parcelas entram sozinhas nas faturas dos próximos meses e ocupam o limite.',
      campos: [
        { nome: 'cartaoId', rotulo: 'Cartão', tipo: 'select', opcoes: opcoesCartoes() },
        { nome: 'descricao', rotulo: 'Descrição', obrig: true },
        { nome: 'valorParcela', rotulo: 'Valor de cada parcela (R$)', tipo: 'dinheiro', obrig: true },
        { nome: 'totalParcelas', rotulo: 'Número de parcelas', tipo: 'inteiro', obrig: true, padrao: 2 },
        { nome: 'primeiraFatura', rotulo: 'Mês da fatura da 1ª parcela', tipo: 'mes', obrig: true, padrao: c ? cicloCompra(c).mesFatura : mesAtual(), dica: 'Use o mês do vencimento da fatura. Para uma compra antiga, informe o mês em que ela começou.' },
      ],
      valores: { cartaoId: cId, ...x },
      aoSalvar: d => { id ? Object.assign(x, d) : S.parcelamentos.push({ id: uid(), ...d }); },
    });
  },
  divida: (id) => {
    const x = S.dividas.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar dívida' : 'Nova dívida/empréstimo',
      campos: [
        { nome: 'nome', rotulo: 'Nome', obrig: true },
        { nome: 'saldoDevedor', rotulo: 'Quanto falta pagar hoje (R$)', tipo: 'dinheiro', obrig: true },
        { nome: 'parcela', rotulo: 'Valor da parcela mensal (R$)', tipo: 'dinheiro' },
        { nome: 'parcelasRestantes', rotulo: 'Parcelas restantes', tipo: 'inteiro' },
        { nome: 'dia', rotulo: 'Dia do vencimento', tipo: 'dia', padrao: 10 },
        { nome: 'juros', rotulo: 'Juros (% ao mês)', tipo: 'percentual', dica: 'Está no contrato como "taxa de juros mensal" ou CET.' },
      ],
      valores: x,
      aoSalvar: d => { id ? Object.assign(x, d) : S.dividas.push({ id: uid(), ...d }); },
    });
  },
  meta: (id, sugestao = {}) => {
    const x = S.metas.find(c => c.id === id) || {};
    abrirForm({
      titulo: id ? 'Editar meta' : 'Nova meta para guardar dinheiro',
      campos: [
        { nome: 'nome', rotulo: 'Objetivo', obrig: true },
        { nome: 'alvo', rotulo: 'Quanto quer juntar (R$)', tipo: 'dinheiro', obrig: true },
        { nome: 'guardado', rotulo: 'Quanto já tem guardado (R$)', tipo: 'dinheiro', padrao: 0 },
        { nome: 'prazo', rotulo: 'Até quando', tipo: 'mes', obrig: true, padrao: somaMes(mesAtual(), 12) },
      ],
      valores: { ...sugestao, ...x },
      aoSalvar: d => { id ? Object.assign(x, d) : S.metas.push({ id: uid(), ...d }); },
    });
  },
};

function registrarPagamento(tipo, id, ym) {
  if (tipo === 'casa') { ui.mes = ym; location.hash = 'casa'; return; }   // contas da casa são marcadas na aba Casa
  const k = `${tipo}:${id}:${ym}`;
  const pg = S.pagamentos[k];
  if (pg && !pg.parcial) {
    if (!confirm('Desmarcar este lançamento? O valor volta para o saldo da conta usada.')) return;
    desfazerPagamento(tipo, id, k);
    return salvar();
  }
  const item = itensDoMes(ym).find(i => i.tipo === tipo && i.id === id);
  if (!item) return;
  const verbo = item.entrada ? 'recebido' : 'pago';
  abrirForm({
    titulo: item.entrada ? `Recebi: ${item.nome}` : `Paguei: ${item.nome}`,
    texto: pg
      ? `Já ${verbo}: ${fm(pg.valor)} de ${fm(item.total)}. Falta ${fm(item.valor)}.`
      : `Se ${item.entrada ? 'entrou' : 'pagou'} só uma parte, coloque o valor ${verbo}: o restante continua pendente.`,
    campos: [
      { nome: 'valor', rotulo: `Valor ${verbo} agora (R$)`, tipo: 'dinheiro', obrig: true },
      { nome: 'conta', rotulo: item.entrada ? 'Entrou em qual conta' : 'Saiu de qual conta', tipo: 'select', opcoes: opcoesContas() },
      { nome: 'quitar', rotulo: item.entrada ? 'Não vai entrar mais nada (fechar mesmo sendo menos)' : 'Conta quitada (fechar mesmo sendo menos)', tipo: 'checkbox', padrao: false,
        dica: 'Marque quando o valor final foi menor que o previsto, como uma conta de luz mais barata. Sem marcar, a diferença fica pendente.' },
    ],
    valores: { valor: item.valor, conta: (S.contasBancarias[0] || {}).id || '' },
    aoSalvar: d => {
      const parciais = pg ? (pg.parciais || [{ valor: pg.valor, conta: pg.conta, em: pg.em }]) : [];
      parciais.push({ valor: d.valor, conta: d.conta || null, em: new Date().toISOString() });
      const totalFeito = r2(soma(parciais, p => p.valor));
      const parcial = !d.quitar && totalFeito < r2(item.total) - 0.004;
      S.pagamentos[k] = { valor: totalFeito, parciais, parcial, conta: d.conta || null, em: new Date().toISOString() };
      const conta = S.contasBancarias.find(c => c.id === d.conta);
      if (conta) conta.saldo = r2(conta.saldo + (item.entrada ? d.valor : -d.valor));
      if (tipo === 'div') {
        const dv = S.dividas.find(x => x.id === id);
        if (!parcial) dv.parcelasRestantes = Math.max(0, (dv.parcelasRestantes || 0) - 1);
        dv.saldoDevedor = Math.max(0, r2(dv.saldoDevedor - d.valor));
      }
    },
  });
}
/** Desfaz tudo o que foi registrado (todas as partes) e devolve os valores às contas usadas. */
function desfazerPagamento(tipo, id, k) {
  const pg = S.pagamentos[k];
  if (!pg) return;
  for (const p of pg.parciais || [{ valor: pg.valor, conta: pg.conta }]) {
    const conta = S.contasBancarias.find(c => c.id === p.conta);
    if (conta) conta.saldo = r2(conta.saldo + (tipo === 'rec' ? -p.valor : p.valor));
  }
  if (tipo === 'div') {
    const dv = S.dividas.find(x => x.id === id);
    if (dv) { if (!pg.parcial) dv.parcelasRestantes = (dv.parcelasRestantes || 0) + 1; dv.saldoDevedor = r2(dv.saldoDevedor + pg.valor); }
  }
  delete S.pagamentos[k];
}

const colecoes = { conta: 'contasBancarias', receita: 'receitas', despesa: 'despesas', cartao: 'cartoes', parcelamento: 'parcelamentos', divida: 'dividas', meta: 'metas' };
function excluir(tipo, id) {
  const col = colecoes[tipo];
  const x = S[col].find(i => i.id === id);
  if (!x || !confirm(`Excluir "${x.nome || x.descricao}"?`)) return;
  S[col] = S[col].filter(i => i.id !== id);
  if (tipo === 'cartao') {
    S.faturas = S.faturas.filter(f => f.cartaoId !== id);
    S.parcelamentos = S.parcelamentos.filter(p => p.cartaoId !== id);
  }
  salvar();
}

function guardarNaMeta(id, sinal) {
  const m = S.metas.find(x => x.id === id);
  abrirForm({
    titulo: sinal > 0 ? `Guardar em "${m.nome}"` : `Retirar de "${m.nome}"`,
    campos: [
      { nome: 'valor', rotulo: 'Valor (R$)', tipo: 'dinheiro', obrig: true },
      { nome: 'conta', rotulo: sinal > 0 ? 'Tirar de qual conta' : 'Devolver para qual conta', tipo: 'select', opcoes: opcoesContas() },
    ],
    valores: { conta: '' },
    aoSalvar: d => {
      m.guardado = Math.max(0, r2((m.guardado || 0) + sinal * d.valor));
      const conta = S.contasBancarias.find(c => c.id === d.conta);
      if (conta) conta.saldo = r2(conta.saldo - sinal * d.valor);
    },
  });
}

/* ------------------------------ backup -------------------------------- */

function exportar() {
  const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `financeiro-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  S.ultimoBackup = new Date().toISOString();
  salvar();
}
const arquivo = document.getElementById('importar-arquivo');
arquivo.onchange = async () => {
  const f = arquivo.files[0];
  if (!f) return;
  try {
    const dados = JSON.parse(await f.text());
    if (!dados || dados.versao !== 1) throw new Error('Arquivo não reconhecido');
    if (!confirm('Substituir todos os dados atuais pelos do backup?')) return;
    S = Object.assign(vazio(), dados);
    salvar();
  } catch (e) { alert('Não consegui ler esse arquivo: ' + e.message); }
  arquivo.value = '';
};

/* ------------------------------ telas --------------------------------- */

/* Ícone e cor de cada categoria (a cor pinta o fundo do ícone). */
const VISUAL_CAT = {
  Moradia: ['🏠', '#6366f1'], Casamento: ['💍', '#ec4899'], Luz: ['💡', '#f59e0b'], 'Água': ['💧', '#0ea5e9'],
  'Gás': ['🔥', '#f97316'], 'Internet/Telefone': ['📶', '#06b6d4'], Mercado: ['🛒', '#22c55e'], Transporte: ['🚗', '#3b82f6'],
  'Saúde': ['💊', '#ef4444'], 'Educação': ['🎓', '#8b5cf6'], Assinaturas: ['🔁', '#a855f7'], Lazer: ['🎟️', '#f43f5e'], Outros: ['📦', '#64748b'],
  'Comer fora': ['🍔', '#f97316'], 'Combustível': ['⛽', '#3b82f6'], Compras: ['🛍️', '#d946ef'], Casa: ['🛠️', '#a16207'],
};
function chipCat(item) {
  let [ic, cor] = VISUAL_CAT[item.categoria] || VISUAL_CAT.Outros;
  if (item.tipo === 'rec' || item.entrada) [ic, cor] = ['💰', '#10b981'];
  else if (item.tipo === 'fat') [ic, cor] = ['💳', '#6366f1'];
  else if (item.tipo === 'div') [ic, cor] = ['🏦', '#ef4444'];
  return `<span class="chip-cat" style="--c:${cor}" aria-hidden="true">${ic}</span>`;
}
const nomeCel = (item, nome, selos = '') => `<div class="nome-cel">${chipCat(item)}<div class="txt"><span class="titulo">${esc(nome)}</span>${selos.trim() ? `<span class="selos">${selos}</span>` : ''}</div></div>`;

const ICONE_TILE = [
  [/^Saldo/, '👛'], [/entrar|Entradas|Renda/, '💰'], [/pagar|Contas do mês|Outras contas/, '🧾'], [/^Sobra|^Resultado/, '🎯'],
  [/deve|cartões|Faturas/, '💳'], [/Empréstimos|Parcelas de dívidas/, '🏦'], [/essenciais/, '🏠'],
];
const tile = (rotulo, valor, nota = '', cls = '') => {
  const ic = (ICONE_TILE.find(([re]) => re.test(rotulo)) || [0, '📊'])[1];
  const destaque = /^Sobra|^Resultado/.test(rotulo) ? ` destaque${cls === 'neg' ? ' ruim' : ''}` : '';
  return `<div class="cartao tile${destaque}"><div class="topo-tile"><span class="ico" aria-hidden="true">${ic}</span><div class="rotulo">${rotulo}</div></div><div class="valor ${cls}">${valor}</div>${nota ? `<div class="nota">${nota}</div>` : ''}</div>`;
};
const medidor = (frac, cls = '') => `<div class="medidor ${cls}" role="meter" aria-valuenow="${Math.round(frac * 100)}" aria-valuemin="0" aria-valuemax="100"><span style="width:${Math.min(100, Math.max(0, frac * 100)).toFixed(1)}%"></span></div>`;
const botoesEditar = (tipo, id) => `<button class="lnk" data-a="editar" data-t="${tipo}" data-id="${id}">editar</button><button class="lnk perigo" data-a="excluir" data-t="${tipo}" data-id="${id}">excluir</button>`;
const seletorMes = () => `<div class="seletor-mes"><button class="mini" data-a="mes" data-n="-1" aria-label="Mês anterior">‹</button><strong>${nomeMes(ui.mes)}</strong><button class="mini" data-a="mes" data-n="1" aria-label="Próximo mês">›</button>${ui.mes !== mesAtual() ? '<button class="lnk" data-a="mes" data-n="0">voltar para hoje</button>' : ''}</div>`;

function telaPainel() {
  const atual = mesAtual();
  const itens = itensDoMes(atual);
  const entrar = soma(itens.filter(i => i.entrada && !i.ok), i => i.valor);
  const sair = soma(itens.filter(i => !i.entrada && !i.ok), i => i.valor);
  const sobra = r2(saldoTotal() + entrar - sair);
  const dev = totalDevendo();
  const primeiroUso = !S.contasBancarias.length && !S.receitas.length && !S.cartoes.length;

  let h = '';
  if (primeiroUso) {
    h += `<div class="cartao"><h3>Bem-vindo! Comece por aqui:</h3>
      <ol>
        <li><button class="lnk" data-a="novo" data-t="conta">Cadastre seu saldo</button> (conta corrente, poupança…)</li>
        <li><button class="lnk" data-a="novo" data-t="receita">Cadastre seu salário</button></li>
        <li><button class="lnk" data-a="novo" data-t="cartao">Cadastre seu cartão</button> (dia que fecha e vence)</li>
        <li><button class="lnk" data-a="novo" data-t="despesa">Cadastre suas contas fixas</button> (luz, água, internet…)</li>
      </ol>
      <p class="muted pequeno">Tudo fica salvo só neste navegador. Faça backup de vez em quando na aba "Saldo e renda".</p></div>`;
  }
  h += `<div class="grade">
    ${tile('Saldo hoje', fm(saldoTotal()), `${S.contasBancarias.length} conta(s)`, saldoTotal() < 0 ? 'neg' : '')}
    ${tile('Ainda vai entrar no mês', fm(entrar))}
    ${tile('Ainda falta pagar no mês', fm(sair))}
    ${tile('Sobra prevista no fim do mês', fm(sobra), 'saldo + entradas − contas', sobra < 0 ? 'neg' : 'pos')}
    ${tile('Total que você deve', fm(dev.total), `cartões ${fm(dev.cartoes)} · dívidas ${fm(dev.dividas)}`)}
  </div>`;

  const al = alertas();
  h += `<h2>Atenção</h2>${al.length ? al.map(a => `<div class="alerta ${a.cls}"><span class="ic" aria-hidden="true">${a.ic}</span><span>${a.txt}</span></div>`).join('') : '<div class="alerta bom"><span class="ic">✓</span><span>Nada urgente por agora.</span></div>'}`;

  h += `<div class="grade2"><div><h2>Próximas contas</h2><div class="cartao">${tabelaItens([...itens, ...itensDoMes(somaMes(atual, 1))].filter(i => !i.entrada && !i.ok).slice(0, 8), atual, false) || '<div class="vazio">Nenhuma conta pendente.</div>'}</div></div>
    <div><h2>Qual cartão usar hoje</h2><div class="cartao">${rankingCartoes()}</div></div></div>`;
  return h;
}

function tabelaItens(itens, ym, comSaldo) {
  if (!itens.length) return '';
  const h0 = hoje();
  let saldo = comSaldo ? saldoInicial(ym) : 0;
  const linhas = itens.map(i => {
    if (comSaldo && !i.ok) saldo = r2(saldo + (i.entrada ? i.valor : -i.valor));
    const atrasado = !i.ok && !i.entrada && i.data < h0;
    const selos = [
      i.previsto ? '<span class="selo">previsto</span>' : '',
      i.essencial ? '<span class="selo">essencial</span>' : '',
      i.parcial ? `<span class="selo atencao">${i.entrada ? 'recebido' : 'pago'} ${fm(i.jaPago)} de ${fm(i.total)}</span>` : '',
      atrasado ? `<span class="selo critico">! ${i.parcial ? 'resto vencido' : 'vencida'}</span>` : '',
    ].join(' ');
    const acao = i.tipo === 'fat'
      ? `<button class="lnk" data-a="fatura" data-id="${i.id}" data-m="${i.mes || ym}">valor</button>` : '';
    const desfazer = i.parcial ? `<button class="lnk perigo" data-a="desfazer-pag" data-t="${i.tipo}" data-id="${i.id}" data-m="${i.mes || ym}">desfazer</button>` : '';
    const rotulo = i.ok ? '✓ ' + (i.entrada ? 'recebido' : 'pago') : i.parcial ? (i.entrada ? 'recebi mais' : 'paguei mais') : (i.entrada ? 'recebi' : 'paguei');
    return `<tr class="${i.ok ? 'pago' : ''}">
      <td class="data">${fd(i.data)}</td>
      <td class="nome">${nomeCel(i, i.nome, selos)}</td>
      <td class="num ${i.entrada ? 'pos' : ''}">${i.entrada ? '+' : '−'} ${fm(i.valor)}${i.parcial ? `<div class="muted pequeno" style="font-weight:500">${i.entrada ? 'falta entrar' : 'falta pagar'}</div>` : ''}</td>
      ${comSaldo ? `<td class="num ${saldo < 0 && !i.ok ? 'neg' : 'muted'}">${i.ok ? '' : fm(saldo)}</td>` : ''}
      <td class="num">${acao}${desfazer}<button class="mini${i.ok ? ' feito' : ''}" data-a="pagar" data-t="${i.tipo}" data-id="${i.id}" data-m="${i.mes || ym}">${rotulo}</button></td>
    </tr>`;
  }).join('');
  return `<table><thead><tr><th>Data</th><th>Descrição</th><th class="num">Valor</th>${comSaldo ? '<th class="num">Saldo depois</th>' : ''}<th></th></tr></thead><tbody>${linhas}</tbody></table>`;
}

function rankingCartoes() {
  if (!S.cartoes.length) return '<div class="vazio">Cadastre um cartão na aba "Cartões".</div>';
  const lista = S.cartoes.map(c => {
    const ciclo = cicloCompra(c);
    const disp = r2(c.limite - comprometido(c));
    return { c, ciclo, disp };
  }).sort((a, b) => (b.disp > 0) - (a.disp > 0) || b.ciclo.prazo - a.ciclo.prazo);
  return `<table><thead><tr><th>Cartão</th><th class="num">Paga em</th><th class="num">Prazo</th><th class="num">Disponível</th></tr></thead><tbody>${lista.map((x, i) => `
    <tr><td>${esc(x.c.nome)} ${i === 0 && x.disp > 0 ? '<span class="selo bom">✓ melhor hoje</span>' : ''}${x.disp <= 0 ? ' <span class="selo critico">sem limite</span>' : ''}</td>
    <td class="num">${fd(x.ciclo.vencimento)}</td><td class="num">${x.ciclo.prazo} dias</td><td class="num">${fm(x.disp)}</td></tr>`).join('')}</tbody></table>
    <p class="muted pequeno">Compras feitas no dia do fechamento ou depois só são cobradas na fatura seguinte, o que dá mais tempo para pagar.</p>`;
}

function telaMes() {
  const ym = ui.mes;
  const itens = itensDoMes(ym);
  const passado = ym < mesAtual();
  const entradas = soma(itens.filter(i => i.entrada), i => i.total ?? i.valor);
  const saidas = soma(itens.filter(i => !i.entrada), i => i.total ?? i.valor);
  const ordem = ordemPagamento(ym);
  let h = seletorMes();
  h += `<div class="grade">
    ${tile('Entradas do mês', fm(entradas))}
    ${tile('Contas do mês', fm(saidas))}
    ${tile('Resultado', fm(entradas - saidas), 'entradas − contas', entradas - saidas < 0 ? 'neg' : 'pos')}
    ${passado ? '' : tile('Saldo previsto no início', fm(ym === mesAtual() ? saldoTotal() : saldoInicial(ym)), ym === mesAtual() ? 'saldo de hoje' : 'se tudo antes for pago')}
  </div>`;
  h += `<div class="barra-acoes"><button class="pri" data-a="novo" data-t="despesa">+ Nova conta (luz, água…)</button><button class="sec" data-a="novo" data-t="receita">+ Nova renda</button></div>`;
  h += `<h2>Tudo do mês, por data</h2><div class="cartao">${tabelaItens(itens, ym, !passado) || '<div class="vazio">Nada cadastrado para este mês.</div>'}</div>`;

  if (ordem.length) {
    h += `<h2>Ordem sugerida de pagamento</h2>
      <p class="muted pequeno">Se o dinheiro não der para tudo, pague nesta ordem: primeiro o essencial (casa, luz, água), depois o cartão para fugir do rotativo, depois as dívidas com os juros mais altos. O que fica por último é o que menos custa atrasar.</p>
      <div class="cartao"><table><thead><tr><th>#</th><th>Conta</th><th>Prioridade</th><th class="num">Vence</th><th class="num">Valor</th></tr></thead><tbody>
      ${ordem.map((i, n) => { const p = prioridade(i); return `<tr><td class="data">${n + 1}º</td><td>${nomeCel(i, i.nome)}</td><td><span class="selo ${p.cls}">${p.rot}</span></td><td class="num">${fd(i.data)}</td><td class="num">${fm(i.valor)}</td></tr>`; }).join('')}
      </tbody></table></div>`;
  }

  h += `<h2>Contas cadastradas</h2><div class="cartao">${S.despesas.length ? `<table><thead><tr><th>Nome</th><th>Categoria</th><th class="num">Dia</th><th class="num">Valor</th><th></th></tr></thead><tbody>
    ${S.despesas.map(d => `<tr><td>${nomeCel(d, d.nome, `${d.essencial ? '<span class="selo">essencial</span>' : ''} ${d.recorrente === false ? `<span class="selo">só ${esc(nomeMes(d.mes))}</span>` : ''} ${d.inicio ? `<span class="selo">desde ${esc(nomeMes(d.inicio))}</span>` : ''} ${d.ate ? `<span class="selo">até ${esc(nomeMes(d.ate))}</span>` : ''} ${d.cartaoId ? `<span class="selo">no cartão ${esc((S.cartoes.find(c => c.id === d.cartaoId) || {}).nome)}</span>` : ''}`)}</td><td class="muted">${esc(d.categoria)}</td><td class="num">${d.dia}</td><td class="num">${fm(d.valor)}</td><td class="num">${botoesEditar('despesa', d.id)}</td></tr>`).join('')}
    </tbody></table>` : '<div class="vazio">Nenhuma conta ainda.</div>'}</div>`;
  return h;
}

function telaCartoes() {
  let h = `<div class="barra-acoes"><button class="pri" data-a="novo" data-t="cartao">+ Novo cartão</button>${S.cartoes.length ? '<button class="sec" data-a="novo" data-t="parcelamento">+ Compra parcelada</button>' : ''}</div>`;
  if (!S.cartoes.length) return h + '<div class="cartao vazio">Nenhum cartão cadastrado.</div>';
  h += `<h2>Qual cartão usar hoje</h2><div class="cartao">${rankingCartoes()}</div>`;
  const atual = mesAtual();
  for (const c of S.cartoes) {
    const comp = comprometido(c);
    const uso = c.limite ? comp / c.limite : 0;
    const ciclo = cicloCompra(c);
    const meses = Array.from({ length: 6 }, (_, i) => somaMes(atual, i));
    const parcelas = S.parcelamentos.filter(p => p.cartaoId === c.id);
    h += `<h2>${esc(c.nome)}</h2><div class="cartao">
      <div class="barra-acoes" style="justify-content:space-between;margin-top:0">
        <span>Fecha dia <strong>${c.fechamento}</strong> · vence dia <strong>${c.vencimento}</strong> · melhor dia para comprar: <strong>${c.fechamento}</strong>${c.jurosRotativo ? ` · rotativo ${c.jurosRotativo}% a.m.` : ''}</span>
        <span>${botoesEditar('cartao', c.id)}</span>
      </div>
      <div>Limite comprometido: <strong>${fm(comp)}</strong> de ${fm(c.limite)}. Disponível: <strong>${fm(c.limite - comp)}</strong> <span class="selo ${uso >= 0.95 ? 'critico' : uso >= 0.8 ? 'atencao' : 'bom'}">${Math.round(uso * 100)}% usado</span></div>
      ${medidor(uso, uso >= 0.95 ? 'critico' : uso >= 0.8 ? 'atencao' : '')}
      <p class="muted pequeno">Uma compra feita hoje fecha em ${fd(ciclo.fechamento)} e vence em ${fd(ciclo.vencimento)}, ou seja, ${ciclo.prazo} dias para pagar.</p>
      <h3>Próximas faturas</h3>
      <table><thead><tr><th>Mês</th><th class="num">Vence</th><th class="num">Parcelas</th><th class="num">Valor</th><th>Situação</th><th></th></tr></thead><tbody>
      ${meses.map(m => { const f = fatura(c, m); return `<tr class="${f.paga ? 'pago' : ''}"><td class="nome">${nomeMes(m)}</td><td class="num">${fd(dataNoMes(m, c.vencimento))}</td><td class="num">${fm(f.previsto)}</td><td class="num">${fm(f.valor)}</td>
        <td>${f.paga ? '<span class="selo bom">✓ paga</span>' : f.jaPago ? `<span class="selo atencao">pago ${fm(f.jaPago)}, falta ${fm(f.falta)}</span>` : f.lancada ? '<span class="selo">lançada</span>' : '<span class="selo">só parcelas (prevista)</span>'}</td>
        <td class="num"><button class="lnk" data-a="fatura" data-id="${c.id}" data-m="${m}">lançar valor</button><button class="mini" data-a="pagar" data-t="fat" data-id="${c.id}" data-m="${m}">${f.paga ? 'desfazer' : 'paguei'}</button></td></tr>`; }).join('')}
      </tbody></table>
      <h3 style="margin-top:16px">Compras parceladas</h3>
      ${parcelas.length ? `<table><thead><tr><th>Compra</th><th class="num">Parcela</th><th class="num">Andamento</th><th class="num">Falta pagar</th><th></th></tr></thead><tbody>
        ${parcelas.map(p => { const restam = parcelasRestantes(p, c); return `<tr><td>${esc(p.descricao)}</td><td class="num">${fm(p.valorParcela)}</td><td class="num">${p.totalParcelas - restam}/${p.totalParcelas} pagas</td><td class="num">${fm(restam * p.valorParcela)}</td><td class="num">${botoesEditar('parcelamento', p.id)}</td></tr>`; }).join('')}
      </tbody></table>` : '<div class="vazio">Nenhuma compra parcelada cadastrada.</div>'}
      <div class="barra-acoes"><button class="sec" data-a="novo" data-t="parcelamento" data-c="${c.id}">+ Compra parcelada neste cartão</button></div>
    </div>`;
  }
  return h;
}

function telaDividas() {
  const dev = totalDevendo();
  const ordenadas = [...S.dividas].sort((a, b) => (b.juros || 0) - (a.juros || 0));
  let h = `<div class="grade">${tile('Total que você deve', fm(dev.total))}${tile('Em cartões (faturas + parcelas)', fm(dev.cartoes))}${tile('Empréstimos e outras dívidas', fm(dev.dividas))}</div>`;
  h += `<div class="barra-acoes"><button class="pri" data-a="novo" data-t="divida">+ Nova dívida/empréstimo</button></div>`;
  h += `<h2>Dívidas: quite primeiro a de cima</h2><div class="cartao">${ordenadas.length ? `<table><thead><tr><th>#</th><th>Dívida</th><th class="num">Juros a.m.</th><th class="num">Parcela</th><th class="num">Restam</th><th class="num">Saldo devedor</th><th></th></tr></thead><tbody>
    ${ordenadas.map((d, i) => `<tr><td>${i + 1}</td><td>${esc(d.nome)}</td><td class="num">${d.juros ? d.juros + '%' : '<span class="muted">?</span>'}</td><td class="num">${fm(d.parcela)}</td><td class="num">${d.parcelasRestantes || 0}</td><td class="num">${fm(d.saldoDevedor)}</td><td class="num">${botoesEditar('divida', d.id)}</td></tr>`).join('')}
    </tbody></table>` : '<div class="vazio">Nenhuma dívida cadastrada. Faturas e parcelas do cartão aparecem na aba "Cartões".</div>'}</div>`;
  h += `<div class="cartao"><h3>Como sair das dívidas</h3>
    <ul>
      <li><strong>Pague sempre a fatura inteira.</strong> O rotativo e o parcelamento da fatura costumam ser os juros mais caros do Brasil.</li>
      <li><strong>Método avalanche</strong> (a ordem acima): pague o mínimo em todas e jogue todo dinheiro extra na dívida de <em>maior juros</em>. É o que economiza mais.</li>
      <li><strong>Método bola de neve</strong>: jogue o extra na de <em>menor saldo</em>. Custa um pouco mais, mas você vê dívidas sumindo rápido, o que ajuda a manter o ritmo.</li>
      <li><strong>Pare de parcelar até as parcelas atuais acabarem.</strong> Cada parcela nova já tira dinheiro dos próximos meses.</li>
      <li>Dívida cara pode ser trocada por uma mais barata (portabilidade, consignado), desde que você <em>não</em> volte a usar o limite liberado.</li>
    </ul></div>`;
  return h;
}

function telaPlanejar() {
  const r = resumoMensal(ui.mes);
  const reserva6 = r2((r.essenciais + r.outrasFixas + r.cartoes) * 6);
  let h = `<h2>Raio-x do mês</h2>${seletorMes()}`;
  if (!r.renda) h += '<div class="alerta info"><span class="ic">i</span><span>Cadastre sua renda na aba "Saldo e renda" para ver o planejamento.</span></div>';
  h += `<div class="grade">
    ${tile('Renda mensal', fm(r.renda))}
    ${tile('Contas essenciais', fm(r.essenciais), r.renda ? `${Math.round(r.essenciais / r.renda * 100)}% da renda` : '')}
    ${tile('Outras contas fixas', fm(r.outrasFixas))}
    ${tile('Faturas deste mês', fm(r.cartoes), r.renda ? `${Math.round(r.cartoes / r.renda * 100)}% da renda` : '')}
    ${tile('Parcelas de dívidas', fm(r.parcelasDividas))}
    ${tile('Sobra do mês', fm(r.sobra), 'renda − tudo acima', r.sobra < 0 ? 'neg' : 'pos')}
  </div>`;

  if (r.renda) {
    const linha = (nome, ideal, real, dica) => {
      const frac = ideal ? real / ideal : 0;
      const cls = nome === 'Guardar' ? (real >= ideal ? 'bom' : 'atencao') : (real <= ideal ? 'bom' : 'atencao');
      return `<tr><td>${nome}</td><td class="num">${fm(ideal)}</td><td class="num">${fm(real)}</td><td><span class="selo ${cls}">${cls === 'bom' ? '✓ ok' : '! ajustar'}</span></td><td class="muted pequeno">${dica}</td></tr>`;
    };
    h += `<h2>Regra 50/30/20</h2><p class="muted pequeno">Um ponto de partida simples: 50% da renda para necessidades, 30% para o resto e 20% para guardar ou quitar dívidas.</p>
      <div class="cartao"><table><thead><tr><th></th><th class="num">Ideal</th><th class="num">Hoje</th><th></th><th></th></tr></thead><tbody>
      ${linha('Necessidades', r.renda * 0.5, r.essenciais + r.parcelasDividas, 'contas essenciais + parcelas de dívidas')}
      ${linha('Estilo de vida', r.renda * 0.3, r.outrasFixas + r.cartoes, 'contas não essenciais + cartão')}
      ${linha('Guardar', r.renda * 0.2, Math.max(0, r.sobra), 'o que sobra no mês')}
      </tbody></table></div>`;
  }

  h += `<h2>Metas para guardar dinheiro</h2><div class="barra-acoes"><button class="pri" data-a="novo" data-t="meta">+ Nova meta</button>
    ${!S.metas.some(m => /reserva|emerg/i.test(m.nome)) && reserva6 > 0 ? `<button class="sec" data-a="sugerir-reserva" data-v="${reserva6}">+ Criar reserva de emergência (${fm(reserva6)})</button>` : ''}</div>`;
  if (reserva6 > 0) h += `<p class="muted pequeno">Reserva de emergência: o recomendado é ter de 3 a 6 meses do seu custo de vida guardados, entre ${fm(reserva6 / 2)} e ${fm(reserva6)} no seu caso, num lugar seguro e que você consiga sacar a qualquer hora. Se você tem dívida cara, monte primeiro uma reserva pequena (1 mês) e use o resto para quitar a dívida.</p>`;
  if (!S.metas.length) h += '<div class="cartao vazio">Nenhuma meta ainda.</div>';
  for (const m of S.metas) {
    const frac = m.alvo ? (m.guardado || 0) / m.alvo : 0;
    const meses = Math.max(1, difMeses(mesAtual(), m.prazo));
    const falta = Math.max(0, r2(m.alvo - (m.guardado || 0)));
    const porMes = r2(falta / meses);
    const cabe = r.sobra > 0 ? porMes <= r.sobra : false;
    h += `<div class="cartao"><div class="barra-acoes" style="justify-content:space-between;margin:0"><h3 style="margin:0">${esc(m.nome)}</h3><span>${botoesEditar('meta', m.id)}</span></div>
      <div>${fm(m.guardado)} de ${fm(m.alvo)} (${Math.round(frac * 100)}%)</div>${medidor(frac)}
      <div class="pequeno">${falta > 0 ? `Faltam ${fm(falta)}. Guardando <strong>${fm(porMes)}/mês</strong> você chega lá em ${esc(nomeMes(m.prazo))}. ${r.renda ? (cabe ? '<span class="selo bom">✓ cabe na sua sobra</span>' : '<span class="selo atencao">! maior que sua sobra atual</span>') : ''}` : '<span class="selo bom">✓ meta alcançada</span>'}</div>
      <div class="barra-acoes"><button class="mini" data-a="guardar" data-id="${m.id}" data-s="1">+ guardar</button><button class="mini" data-a="guardar" data-id="${m.id}" data-s="-1">− retirar</button></div></div>`;
  }

  h += `<h2>Dicas para sobrar mais</h2><div class="cartao"><ul>
    <li><strong>Pague-se primeiro:</strong> no dia do salário, já separe o valor das metas antes de gastar.</li>
    <li><strong>Teto para delivery e restaurante:</strong> defina um valor por mês (ex.: metade do que gasta hoje) e acompanhe.</li>
    <li><strong>Compre no melhor dia do cartão</strong>, mas só o que já cabe no orçamento. Prazo maior não é dinheiro a mais.</li>
    <li><strong>Revise assinaturas</strong> a cada 3 meses e cancele o que não usa.</li>
    <li><strong>Contas no débito automático</strong> evitam multa e juros por esquecimento.</li>
  </ul><p class="muted pequeno">Este app ajuda a organizar e planejar. Para escolher investimentos específicos, procure um profissional certificado.</p></div>`;
  return h;
}

function telaConfig() {
  let h = `<h2>Onde está seu dinheiro</h2><div class="barra-acoes"><button class="pri" data-a="novo" data-t="conta">+ Nova conta/carteira</button></div><div class="cartao">`;
  h += S.contasBancarias.length ? `<table><thead><tr><th>Conta</th><th class="num">Saldo</th><th></th></tr></thead><tbody>
    ${S.contasBancarias.map(c => `<tr><td>${esc(c.nome)}</td><td class="num ${c.saldo < 0 ? 'neg' : ''}">${fm(c.saldo)}</td><td class="num">${botoesEditar('conta', c.id)}</td></tr>`).join('')}
    <tr><td><strong>Total</strong></td><td class="num"><strong>${fm(saldoTotal())}</strong></td><td></td></tr></tbody></table>
    <p class="muted pequeno">Quando você marca uma conta como paga ou um salário como recebido, o saldo da conta escolhida é atualizado sozinho.</p>` : '<div class="vazio">Nenhuma conta cadastrada.</div>';
  h += `</div><h2>Renda mensal</h2><div class="barra-acoes"><button class="pri" data-a="novo" data-t="receita">+ Nova renda</button></div><div class="cartao">`;
  h += S.receitas.length ? `<table><thead><tr><th>Descrição</th><th class="num">Dia</th><th class="num">Valor</th><th></th></tr></thead><tbody>
    ${S.receitas.map(r => `<tr><td>${esc(r.nome)} ${r.recorrente === false ? `<span class="selo">só ${esc(nomeMes(r.mes))}</span>` : ''}</td><td class="num">${r.dia}</td><td class="num">${fm(r.valor)}</td><td class="num">${botoesEditar('receita', r.id)}</td></tr>`).join('')}
    </tbody></table>` : '<div class="vazio">Nenhuma renda cadastrada.</div>';
  h += `</div><h2>Conta e sincronização</h2><div class="cartao">${painelSync()}</div>`;
  const ultimo = S.ultimoBackup ? new Date(S.ultimoBackup).toLocaleString('pt-BR') : 'nunca';
  h += `<h2>Backup</h2><div class="cartao">
    <p>Os dados ficam salvos neste aparelho${window.sync && window.sync.estado.usuario ? ' e na sua conta' : ''}. Um backup em arquivo de vez em quando é uma garantia a mais.</p>
    <p class="muted pequeno">Último backup: ${ultimo}</p>
    <div class="barra-acoes"><button class="sec" data-a="exportar">Salvar backup (.json)</button><button class="sec" data-a="importar">Restaurar backup</button><button class="lnk perigo" data-a="zerar">Apagar tudo</button></div></div>`;
  return h;
}

function painelSync() {
  const sy = window.sync;
  if (!sy) return '<p class="muted">Sincronização indisponível: sem internet ou ainda carregando. O app funciona normalmente neste aparelho.</p>';
  if (!sy.configurado) return '<p class="muted">Sincronização ainda não configurada.</p>';
  const e = sy.estado;
  if (!e.usuario) {
    return `<p>Entre na sua conta para ver os mesmos dados no celular e no computador.</p>
      <div class="barra-acoes"><button class="pri" data-a="entrar">Entrar</button>${sy.cadastroAberto ? '<button class="sec" data-a="criar-conta">Criar conta</button>' : ''}</div>
      ${e.erro ? `<div class="alerta critico"><span class="ic">!</span><span>${esc(e.erro)}</span></div>` : ''}`;
  }
  const status = {
    ok: `<span class="selo bom">✓ sincronizado</span>`,
    sincronizando: `<span class="selo">sincronizando…</span>`,
    pendente: `<span class="selo atencao">alterações ainda não enviadas</span>`,
    erro: `<span class="selo critico">! erro ao sincronizar</span>`,
  }[e.status] || '';
  return `<p>Conectado como <strong>${esc(e.usuario.email)}</strong> ${status}</p>
    <p class="muted pequeno">Última sincronização: ${e.ultima ? new Date(e.ultima).toLocaleString('pt-BR') : 'ainda não'}. Sem internet, as alterações ficam guardadas e são enviadas quando a conexão voltar.</p>
    ${e.erro ? `<div class="alerta critico"><span class="ic">!</span><span>${esc(e.erro)}</span></div>` : ''}
    <div class="barra-acoes"><button class="sec" data-a="sincronizar">Sincronizar agora</button><button class="lnk perigo" data-a="sair">Sair da conta</button></div>`;
}

function formLogin(criar) {
  abrirForm({
    titulo: criar ? 'Criar conta' : 'Entrar',
    semSalvar: true,
    texto: criar ? 'Use um e-mail seu e uma senha forte (mínimo de 8 caracteres). Você vai receber um e-mail para confirmar.' : '',
    campos: [
      { nome: 'email', rotulo: 'E-mail', tipo: 'email', obrig: true },
      { nome: 'senha', rotulo: 'Senha', tipo: 'senha', obrig: true, nova: criar },
    ],
    aoSalvar: d => {
      (criar ? window.sync.criarConta(d.email, d.senha) : window.sync.entrar(d.email, d.senha))
        .then(msg => { if (msg) alert(msg); render(); });
    },
  });
}

const telas = { painel: telaPainel, mes: telaMes, cartoes: telaCartoes, dividas: telaDividas, planejar: telaPlanejar, config: telaConfig };

function render() {
  // Abas extras (Gastos, Casa) se registram em outros arquivos; até lá, mostra o Painel sem esquecer a aba pedida.
  const tela = telas[ui.aba] || (window.telasExtras || {})[ui.aba] || telas.painel;
  const abaVisivel = tela === telas.painel ? 'painel' : ui.aba;
  if (!ui.mes) {
    // Se o mês atual já não tem nada pendente (ex.: fim do mês), abre direto no próximo.
    const doMes = itensDoMes(mesAtual());
    ui.mes = doMes.length && doMes.every(i => i.ok) ? somaMes(mesAtual(), 1) : mesAtual();
  }
  document.querySelectorAll('#abas button').forEach(b => b.classList.toggle('ativa', b.dataset.aba === abaVisivel));
  document.getElementById('conteudo').innerHTML = tela();
}

/* ------------------------------ eventos ------------------------------- */

document.getElementById('abas').addEventListener('click', e => {
  const b = e.target.closest('button[data-aba]');
  if (!b) return;
  location.hash = b.dataset.aba;
});
window.addEventListener('hashchange', () => {
  ui.aba = location.hash.slice(1) || 'painel';
  render();
  window.scrollTo(0, 0);
});

document.getElementById('conteudo').addEventListener('click', e => {
  const b = e.target.closest('[data-a]');
  if (!b) return;
  const { a, t, id, m } = b.dataset;
  switch (a) {
    case 'novo':
      if ((t === 'parcelamento') && !S.cartoes.length) return alert('Cadastre um cartão primeiro.');
      return t === 'parcelamento' ? formularios.parcelamento(null, b.dataset.c) : formularios[t]();
    case 'editar': return formularios[t](id);
    case 'excluir': return excluir(t, id);
    case 'pagar': return registrarPagamento(t, id, m);
    case 'desfazer-pag':
      if (!confirm('Desfazer tudo o que foi registrado neste lançamento? Os valores voltam para as contas usadas.')) return;
      desfazerPagamento(t, id, `${t}:${id}:${m}`);
      return salvar();
    case 'fatura': return formularios.fatura(id, m);
    case 'guardar': return guardarNaMeta(id, Number(b.dataset.s));
    case 'sugerir-reserva': return formularios.meta(null, { nome: 'Reserva de emergência', alvo: Number(b.dataset.v), guardado: 0 });
    case 'mes': {
      const n = Number(b.dataset.n);
      ui.mes = n === 0 ? mesAtual() : somaMes(ui.mes, n);
      return render();
    }
    case 'entrar': return formLogin(false);
    case 'criar-conta': return formLogin(true);
    case 'sincronizar': return window.sync.sincronizar();
    case 'sair':
      if (!confirm('Sair da conta neste aparelho?')) return;
      return window.sync.sair(confirm('Apagar também os dados guardados neste aparelho? (Eles continuam salvos na sua conta.)'));
    case 'exportar': return exportar();
    case 'importar': return arquivo.click();
    default:
      if ((window.acoesExtras || {})[a]) return window.acoesExtras[a](b);
      return;
    case 'zerar':
      if (confirm('Apagar TODOS os dados deste app? Faça um backup antes se quiser guardar.') && confirm('Tem certeza? Isso não pode ser desfeito.')) { S = vazio(); salvar(); }
      return;
  }
});

render();

/* App instalável e funcionando offline (só quando aberto por http/https, não por arquivo local). */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(e => console.warn('Service worker não registrado', e));
}
