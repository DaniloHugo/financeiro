'use strict';

/* =========================================================================
   Anexar fatura: lê o arquivo do banco (PDF, CSV ou OFX), separa cada compra,
   sugere a categoria e de quem é, e mostra os gastos por categoria.
   O arquivo é lido aqui no aparelho: ele não é enviado para lugar nenhum.
   Só os lançamentos (data, descrição, valor) ficam salvos nos seus dados.
   ========================================================================= */

window.telasExtras = window.telasExtras || {};
window.acoesExtras = window.acoesExtras || {};

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/';
const DONOS = ['Eu', 'Mãe', 'Pai', 'Outro'];
const MESES_ABREV = { jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12 };

const semAcento = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/* Regras de categoria por palavra-chave (texto já sem acento e minúsculo). */
const REGRAS_CAT = [
  ['Casamento', /maria imacul|infpay|buffet|espaco vista/],
  ['Comer fora', /ifood|ifd\*|99 ?food|rappi|restaur|lanch|burger|burguer|hamburg|pizz|churrasc|mc ?donald|burger king|subway|starbucks|padaria|panific|acai|sorvet|doceria|confeit|\bbar\b|boteco|espetinho|pastel|sushi|bodega|outback|coco bambu|madero|novilho|giraffas|habib|spoleto|carretao|cafeteria|\bcafe\b/],
  ['Combustível', /\bposto\b|auto ?posto|combust|shell|ipiranga|petrobras|br mania|premmia|\bale\b|raizen/],
  ['Mercado', /mercad|supermerc|assai|atacad|carrefour|pao de acucar|sacolao|varejao|hortifr|acougue|casa de carnes|frigor|quitanda|emporio|lourencin/],
  ['Transporte', /uber|99 ?(app|pop|taxi)|99\*|cabify|\bzul\b|autopass|estacion|pedagio|sem parar|conectcar|veloe|metro|cptm|bilhete unico|loovi/],
  ['Assinaturas', /claude|anthropic|openai|chatgpt|apple|icloud|netflix|spotify|deezer|youtube|google|disney|hbo|prime video|amazon prime|wellhub|gympass|globoplay|paramount|\bclaro\b|\bvivo\b|\btim\b|microsoft|adobe|canva|prime passaporte/],
  ['Saúde', /drog|farmac|raia|pague menos|panvel|hospital|clinica|laborat|medic|odonto|dentist|otica/],
  ['Compras', /shopee|mercado ?livre|mercadolivre|\bml\b|amazon|magalu|magazine|aliexpress|shein|renner|riachuelo|c&a|marisa|zara|centauro|netshoes|americanas|casas bahia|kabum|reebok|nike|adidas|\bloja|store|shop|afeet|tecidos/],
  ['Casa', /leroy|tintas|telhanorte|madeir|constru|ferrag|tok ?stok|camicado|electrolux|moveis|utilidades|mercadocar/],
  ['Lazer', /cinema|ingresso|sympla|eventim|teatro|parque|airbnb|hotel|booking|decolar|passagem|\bgol\b|latam/],
  ['Educação', /curso|escola|faculd|udemy|alura|livrar|editora/],
];
const RE_CREDITO = /pagamento|pagto|estorno|credito|desconto|reembolso|cashback|ajuste a credito/;
const RE_IGNORAR = /^(total|subtotal|saldo anterior|saldo|limite|pagamento minimo|valor minimo|vencimento|fatura anterior)/;

function adivinharCategoria(desc) {
  const t = semAcento(desc);
  const r = REGRAS_CAT.find(([, re]) => re.test(t));
  return r ? r[0] : 'Outros';
}
/* Chave para lembrar o que você corrigiu (sem número de parcela, datas e números). */
const chaveRegra = desc => semAcento(desc).replace(/parcela\s*\d+\s*(\/|de)\s*\d+/g, '').replace(/[\d*#.\-/]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').slice(0, 3).join(' ');

function detectarParcela(desc) {
  const m = desc.match(/parc(?:ela)?\.?\s*(\d{1,2})\s*(?:\/|de)\s*(\d{1,2})/i) || desc.match(/\s(\d{1,2})\/(\d{1,2})\s*$/);
  if (!m) return null;
  const n = +m[1], t = +m[2];
  return n >= 1 && t >= n && t <= 48 ? `${n}/${t}` : null;
}

/* ------------------------------ leitores ------------------------------ */

function lerData(txt) {
  txt = String(txt || '').trim();
  let m = txt.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  m = txt.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (m) return { d: +m[1], m: +m[2], y: m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : null };
  m = semAcento(txt).match(/^(\d{1,2})\s*(?:de\s*)?(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?(?:\s*(?:de\s*)?(\d{4}))?/);
  if (m) return { d: +m[1], m: MESES_ABREV[m[2]], y: m[3] ? +m[3] : null };
  return null;
}

function separarCSV(txt) {
  const primeira = txt.split(/\r?\n/)[0] || '';
  const sep = (primeira.match(/;/g) || []).length > (primeira.match(/,/g) || []).length ? ';' : ',';
  const linhas = [];
  let campo = '', linha = [], aspas = false;
  for (let i = 0; i < txt.length; i++) {
    const c = txt[i];
    if (aspas) {
      if (c === '"' && txt[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === sep) { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && txt[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      if (linha.some(x => x.trim())) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some(x => x.trim())) linhas.push(linha);
  return linhas;
}

function lerCSV(txt) {
  const linhas = separarCSV(txt.replace(/^﻿/, ''));
  if (!linhas.length) return [];
  const cab = linhas[0].map(semAcento);
  const achar = re => cab.findIndex(c => re.test(c));
  const iTipo = achar(/^tipo/);
  let iData = achar(/^(data|date|dt)/), iDesc = achar(/titulo|title|lancamento|descri|historico|estabelecimento|memo/), iValor = achar(/^valor|amount|montante|quantia|valor \(r\$\)/);
  let corpo = linhas.slice(1);
  if (iData < 0 || iValor < 0) {           // sem cabeçalho reconhecido: data na 1ª coluna, valor na última
    corpo = linhas.filter(l => lerData(l[0]));
    iData = 0; iValor = -1; iDesc = -1;
  }
  return corpo.map(l => {
    const valorTxt = iValor >= 0 ? l[iValor] : l[l.length - 1];
    let desc = iDesc >= 0 ? l[iDesc] : l.slice(1, -1).join(' ');
    if (iTipo >= 0 && /parcela/i.test(l[iTipo] || '')) desc = `${desc} - ${l[iTipo].trim()}`;
    const d = lerData(l[iData]);
    const tipo = semAcento(l.join(' '));
    let valor = lerDinheiro(valorTxt);
    if (/estorno|pagamento|credito/.test(tipo) && valor > 0 && !/compra/.test(tipo) && RE_CREDITO.test(semAcento(desc))) valor = -valor;
    return d && valorTxt ? { ...d, descricao: String(desc || '').trim(), valor } : null;
  }).filter(Boolean);
}

function lerOFX(txt) {
  const itens = [];
  for (const bloco of txt.split(/<STMTTRN>/i).slice(1)) {
    const tag = t => { const m = bloco.match(new RegExp('<' + t + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; };
    const dt = tag('DTPOSTED'), v = parseFloat(tag('TRNAMT').replace(',', '.'));
    if (!dt || isNaN(v)) continue;
    itens.push({ y: +dt.slice(0, 4), m: +dt.slice(4, 6), d: +dt.slice(6, 8), descricao: tag('MEMO') || tag('NAME'), valor: v });
  }
  // Em fatura de cartão os gastos costumam vir negativos: deixa gasto = positivo.
  if (itens.filter(x => x.valor < 0).length > itens.length / 2) itens.forEach(x => { x.valor = -x.valor; });
  return itens;
}

const RE_LINHA = /^(\d{1,2}(?:\/\d{1,2}(?:\/\d{2,4})?|\s*(?:de\s*)?(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)[a-z]*\.?))\s+(.+?)\s+(-\s*)?(?:r\$\s*)?(-\s*)?(\d{1,3}(?:\.\d{3})*,\d{2})(\s*-)?$/i;
function lerLinhasTexto(linhas) {
  const itens = [];
  for (const linha of linhas) {
    const m = linha.trim().match(RE_LINHA);
    if (!m) continue;
    const desc = m[2].replace(/\s+(r\$|us\$|usd)\s*[\d.,]+$/i, '').trim();
    if (RE_IGNORAR.test(semAcento(desc))) continue;
    const d = lerData(m[1]);
    if (!d) continue;
    let valor = lerDinheiro(m[5]);
    if (m[3] || m[4] || m[6]) valor = -valor;
    itens.push({ ...d, descricao: desc, valor });
  }
  return itens;
}

async function textoDoPDF(buffer) {
  const pdfjs = await import(PDFJS + 'pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  const tarefa = pdfjs.getDocument({ data: new Uint8Array(buffer) });
  tarefa.onPassword = (responder, motivo) => {
    const senha = prompt(motivo === 2
      ? 'Senha incorreta. Tente de novo:'
      : 'Este PDF é protegido por senha (no Bradesco costuma ser parte do seu CPF). Digite a senha do arquivo:');
    if (senha === null) tarefa.destroy(); else responder(senha);
  };
  const doc = await tarefa.promise;
  const linhas = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const conteudo = await (await doc.getPage(p)).getTextContent();
    const porLinha = new Map();
    for (const it of conteudo.items) {
      if (!it.str || !it.str.trim()) continue;
      const y = Math.round(it.transform[5] / 3) * 3;
      if (!porLinha.has(y)) porLinha.set(y, []);
      porLinha.get(y).push(it);
    }
    for (const y of [...porLinha.keys()].sort((a, b) => b - a)) {
      linhas.push(porLinha.get(y).sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str.trim()).join(' ').replace(/\s+/g, ' '));
    }
  }
  return linhas;
}

async function lerArquivoFatura(arquivo) {
  const nome = arquivo.name.toLowerCase();
  if (nome.endsWith('.pdf') || arquivo.type === 'application/pdf') {
    return lerLinhasTexto(await textoDoPDF(await arquivo.arrayBuffer()));
  }
  const txt = await arquivo.text();
  if (/<OFX>|<STMTTRN>/i.test(txt)) return lerOFX(txt);
  const csv = lerCSV(txt);
  return csv.length ? csv : lerLinhasTexto(txt.split(/\r?\n/));
}

/* --------------------------- montar lançamentos --------------------------- */

function completarAno(l, mesFatura) {
  if (l.y) return l.y;
  const [y, m] = mesFatura.split('-').map(Number);
  return l.m > m ? y - 1 : y;
}

function prepararLancamentos(brutos, mesFatura) {
  const regras = S.regrasGastos || {};
  return brutos.filter(b => b.valor !== 0 && b.descricao).map(b => {
    const regra = regras[chaveRegra(b.descricao)] || {};
    const auto = adivinharCategoria(b.descricao);
    const credito = b.valor < 0 || RE_CREDITO.test(semAcento(b.descricao));
    return {
      d: b.d, m: b.m, y: b.y || null,
      descricao: b.descricao,
      valor: r2(Math.abs(b.valor)),
      credito,
      parcela: detectarParcela(b.descricao),
      categoria: regra.categoria || auto,
      dono: regra.dono || 'Eu',
      _auto: auto,
    };
  });
}

function aprenderRegra(l) {
  if (l.credito) return;
  S.regrasGastos = S.regrasGastos || {};
  const chave = chaveRegra(l.descricao);
  if (!chave) return;
  if (l.dono !== 'Eu' || l.categoria !== adivinharCategoria(l.descricao)) S.regrasGastos[chave] = { categoria: l.categoria, dono: l.dono };
  else delete S.regrasGastos[chave];
}

/* ------------------------------- estado -------------------------------- */

const imp = { cartaoId: null, previa: null, lendo: false, erro: null };
const nomeCartao = id => (S.cartoes.find(c => c.id === id) || {}).nome || 'Cartão';
const CATS_GASTO = ['Comer fora', 'Combustível', 'Mercado', 'Transporte', 'Assinaturas', 'Saúde', 'Compras', 'Casa', 'Lazer', 'Educação', 'Casamento', 'Moradia', 'Outros'];

async function processarArquivo(arquivo) {
  imp.lendo = true; imp.erro = null; render();
  try {
    const brutos = await lerArquivoFatura(arquivo);
    if (!brutos.length) throw new Error('Não encontrei lançamentos nesse arquivo. Tente o CSV ou o OFX da fatura, que são mais fáceis de ler.');
    const cartao = S.cartoes.find(c => c.id === imp.cartaoId) || S.cartoes[0];
    // Mês da fatura: o vencimento da compra mais recente (dá para trocar antes de salvar).
    const comAno = brutos.filter(b => b.y);
    let mes = mesAtual();
    if (comAno.length) {
      const ultima = comAno.map(b => new Date(b.y, b.m - 1, b.d)).sort((a, b) => b - a)[0];
      mes = cicloCompra(cartao, ultima).mesFatura;
    }
    const lancamentos = prepararLancamentos(brutos, mes);
    imp.previa = { cartaoId: cartao.id, mes, arquivo: arquivo.name, lancamentos, atualizar: true, valorFatura: null };
  } catch (e) {
    console.error(e);
    imp.erro = e && e.name === 'PasswordException' ? 'Não foi possível abrir o PDF sem a senha.' : (e.message || String(e));
  }
  imp.lendo = false;
  render();
}

const totais = lanc => {
  const gastos = lanc.filter(l => !l.credito);
  return {
    gastos: soma(gastos, l => l.valor),
    creditos: soma(lanc.filter(l => l.credito), l => l.valor),
    meu: soma(gastos.filter(l => l.dono === 'Eu'), l => l.valor),
    porDono: DONOS.filter(d => d !== 'Eu').map(d => [d, soma(gastos.filter(l => l.dono === d), l => l.valor)]).filter(([, v]) => v > 0),
  };
};

/* -------------------------------- telas -------------------------------- */

const opcoesSel = (lista, atual) => lista.map(v => `<option ${v === atual ? 'selected' : ''}>${esc(v)}</option>`).join('');
const dataCurta = l => `${pad(l.d)}/${pad(l.m)}`;

function tabelaLancamentos(lanc, attr, mes) {
  return `<table><thead><tr><th>Data</th><th>Compra</th><th>Categoria</th><th>De quem</th><th class="num">Valor</th></tr></thead><tbody>
    ${lanc.map((l, i) => `<tr class="${l.credito ? 'pago' : ''}">
      <td class="data">${dataCurta(l, mes)}</td>
      <td>${nomeCel({ categoria: l.categoria }, l.descricao, `${l.parcela ? `<span class="selo">parcela ${l.parcela}</span>` : ''}${l.credito ? '<span class="selo bom">pagamento/estorno</span>' : ''}`)}</td>
      <td>${l.credito ? '' : `<select class="sel-mini" ${attr}="${i}" data-campo="categoria">${opcoesSel(CATS_GASTO, l.categoria)}</select>`}</td>
      <td>${l.credito ? '' : `<select class="sel-mini" ${attr}="${i}" data-campo="dono">${opcoesSel(DONOS, l.dono)}</select>`}</td>
      <td class="num ${l.credito ? 'pos' : ''}">${l.credito ? '+ ' : ''}${fm(l.valor)}</td>
    </tr>`).join('')}
  </tbody></table>`;
}

function htmlPrevia() {
  const p = imp.previa, t = totais(p.lancamentos);
  const valorFatura = p.valorFatura ?? r2(t.gastos - soma(p.lancamentos.filter(l => l.credito && !/pagamento|pagto/.test(semAcento(l.descricao))), l => l.valor));
  return `<div class="alerta info"><span class="ic">📄</span><span>Li <strong>${p.lancamentos.length} lançamentos</strong> em <strong>${esc(p.arquivo)}</strong>. Confira as categorias e de quem é cada compra antes de salvar. O app aprende com as suas correções.</span></div>
    <div class="grade" style="margin:12px 0">
      ${tile('Total de gastos', fm(t.gastos))}
      ${tile('Sua parte', fm(t.meu), t.porDono.map(([d, v]) => `${d}: ${fm(v)}`).join(' · '))}
      ${tile('Pagamentos e estornos', fm(t.creditos))}
    </div>
    <div class="barra-acoes">
      <label class="campo-inline">Cartão <select id="imp-prev-cartao">${S.cartoes.map(c => `<option value="${c.id}" ${c.id === p.cartaoId ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label>
      <label class="campo-inline">Fatura de <input type="month" id="imp-prev-mes" value="${p.mes}"></label>
    </div>
    <label class="campo-inline check"><input type="checkbox" id="imp-prev-atualizar" ${p.atualizar ? 'checked' : ''}> Usar como valor da fatura do ${esc(nomeCartao(p.cartaoId))} em ${esc(nomeMes(p.mes))}: R$ <input id="imp-prev-valor" inputmode="decimal" value="${dinheiroParaCampo(valorFatura)}" style="width:110px"></label>
    <div class="barra-acoes"><button class="pri" data-a="imp-salvar">Salvar fatura</button><button class="sec" data-a="imp-cancelar">Cancelar</button></div>
    ${tabelaLancamentos(p.lancamentos, 'data-prev', p.mes)}`;
}

function htmlCategorias(lanc) {
  const meus = lanc.filter(l => !l.credito && l.dono === 'Eu');
  const total = soma(meus, l => l.valor);
  if (!total) return '<div class="vazio">Nenhum gasto seu nesta fatura.</div>';
  const porCat = CATS_GASTO.map(c => [c, soma(meus.filter(l => l.categoria === c), l => l.valor)]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const maior = porCat[0][1];
  const tetos = S.despesas.filter(d => /teto/i.test(d.nome));
  const tetoDe = c => tetos.find(d => semAcento(d.nome).includes(semAcento(c)) || d.categoria === c);
  return porCat.map(([c, v]) => {
    const teto = tetoDe(c);
    const passou = teto && v > teto.valor;
    const qtd = meus.filter(l => l.categoria === c).length;
    return `<div class="linha-cat">
      ${nomeCel({ categoria: c }, c, `<span class="muted pequeno">${qtd} compra${qtd > 1 ? 's' : ''} · ${Math.round(v / total * 100)}% dos seus gastos</span>`)}
      <div class="barra-cat"><div class="medidor ${passou ? 'critico' : ''}"><span style="width:${(v / maior * 100).toFixed(1)}%"></span></div>
        ${teto ? `<span class="pequeno ${passou ? 'neg' : 'muted'}">${passou ? `! passou ${fm(v - teto.valor)} do teto de ${fm(teto.valor)}` : `✓ dentro do teto de ${fm(teto.valor)}`}</span>` : ''}</div>
      <div class="num valor-cat">${fm(v)}</div>
    </div>`;
  }).join('');
}

function telaGastos() {
  let h = '<h2>Anexar fatura</h2><div class="cartao">';
  if (!S.cartoes.length) return h + '<div class="vazio">Cadastre um cartão primeiro, na aba Cartões.</div></div>';
  if (!imp.cartaoId) imp.cartaoId = S.cartoes[0].id;
  if (imp.previa) h += htmlPrevia();
  else {
    h += `<div class="barra-acoes" style="margin-top:0"><label class="campo-inline">Cartão <select id="imp-cartao">${S.cartoes.map(c => `<option value="${c.id}" ${c.id === imp.cartaoId ? 'selected' : ''}>${esc(c.nome)}</option>`).join('')}</select></label></div>
      <label class="anexo ${imp.lendo ? 'lendo' : ''}"><input type="file" id="imp-arquivo" accept=".pdf,.csv,.ofx,.txt,application/pdf,text/csv">
        <span class="anexo-ic" aria-hidden="true">${imp.lendo ? '⏳' : '📎'}</span>
        <span><strong>${imp.lendo ? 'Lendo a fatura…' : 'Toque para anexar a fatura'}</strong><br><span class="muted pequeno">PDF, CSV ou OFX baixado do app do banco. O arquivo é lido aqui no aparelho e não é enviado para lugar nenhum.</span></span>
      </label>
      ${imp.erro ? `<div class="alerta critico" style="margin-top:12px"><span class="ic">!</span><span>${esc(imp.erro)}</span></div>` : ''}
      <details class="dica-bancos"><summary>Onde baixar a fatura em cada banco</summary>
        <ul class="pequeno">
          <li><strong>Nubank:</strong> no app, abra a fatura, toque em "Exportar fatura" e escolha CSV (ou receba o PDF por e-mail).</li>
          <li><strong>Inter:</strong> Cartões → Fatura → ícone de compartilhar ou "Baixar fatura" (PDF ou CSV).</li>
          <li><strong>Bradesco:</strong> Cartões → Fatura → "Ver em PDF". O PDF costuma ter senha: geralmente os primeiros dígitos do CPF.</li>
        </ul></details>`;
  }
  h += '</div>';

  const lista = [...(S.importacoes || [])].sort((a, b) => b.mes.localeCompare(a.mes) || nomeCartao(a.cartaoId).localeCompare(nomeCartao(b.cartaoId)));
  if (!lista.length) return h;
  const atual = lista.find(i => i.id === ui.importacao) || lista[0];
  const t = totais(atual.lancamentos);
  h += `<h2>Gastos da fatura</h2>
    <div class="barra-acoes">${lista.map(i => `<button class="${i.id === atual.id ? 'pri' : 'sec'}" data-a="imp-ver" data-id="${i.id}">${esc(nomeCartao(i.cartaoId))} · ${esc(nomeMes(i.mes))}</button>`).join('')}</div>
    <div class="grade">
      ${tile('Total de gastos', fm(t.gastos), `${atual.lancamentos.filter(l => !l.credito).length} compras`)}
      ${tile('Sua parte', fm(t.meu), t.porDono.length ? t.porDono.map(([d, v]) => `${d}: ${fm(v)}`).join(' · ') : 'tudo seu')}
      ${t.porDono.length ? tile('A receber de outras pessoas', fm(soma(t.porDono, ([, v]) => v)), t.porDono.map(([d]) => d).join(', ')) : ''}
    </div>
    <h2>Seus gastos por categoria</h2><div class="cartao">${htmlCategorias(atual.lancamentos)}</div>
    <h2>Todas as compras</h2><div class="cartao">${tabelaLancamentos(atual.lancamentos, 'data-imp', atual.mes)}</div>
    <div class="barra-acoes"><span class="muted pequeno">Arquivo: ${esc(atual.arquivo)}</span><button class="lnk perigo" data-a="imp-excluir" data-id="${atual.id}">excluir esta fatura anexada</button></div>`;
  return h;
}
window.telasExtras.gastos = telaGastos;

/* ------------------------------- ações --------------------------------- */

Object.assign(window.acoesExtras, {
  'imp-cancelar': () => { imp.previa = null; render(); },
  'imp-ver': b => { ui.importacao = b.dataset.id; render(); },
  'imp-excluir': b => {
    const i = (S.importacoes || []).find(x => x.id === b.dataset.id);
    if (!i || !confirm(`Excluir a fatura anexada do ${nomeCartao(i.cartaoId)} de ${nomeMes(i.mes)}? O valor da fatura no cartão continua como está.`)) return;
    S.importacoes = S.importacoes.filter(x => x.id !== i.id);
    salvar();
  },
  'imp-salvar': () => {
    const p = imp.previa;
    S.importacoes = S.importacoes || [];
    const existente = S.importacoes.find(i => i.cartaoId === p.cartaoId && i.mes === p.mes);
    if (existente && !confirm(`Já existe uma fatura anexada do ${nomeCartao(p.cartaoId)} de ${nomeMes(p.mes)}. Substituir?`)) return;
    const lancamentos = p.lancamentos.map(({ _auto, ...l }) => ({ ...l, y: completarAno(l, p.mes) }));
    lancamentos.forEach(aprenderRegra);
    const nova = { id: uid(), cartaoId: p.cartaoId, mes: p.mes, arquivo: p.arquivo, criadoEm: new Date().toISOString(), lancamentos };
    S.importacoes = S.importacoes.filter(i => i !== existente).concat(nova);
    if (p.atualizar) {
      const valor = lerDinheiro(document.getElementById('imp-prev-valor').value);
      const reg = S.faturas.find(f => f.cartaoId === p.cartaoId && f.mes === p.mes);
      if (reg) reg.valor = valor; else S.faturas.push({ id: uid(), cartaoId: p.cartaoId, mes: p.mes, valor });
    }
    ui.importacao = nova.id;
    imp.previa = null;
    salvar();
  },
});

document.getElementById('conteudo').addEventListener('change', e => {
  const el = e.target;
  if (el.id === 'imp-cartao') { imp.cartaoId = el.value; return; }
  if (el.id === 'imp-arquivo') { if (el.files[0]) processarArquivo(el.files[0]); return; }
  const p = imp.previa;
  if (p && el.id === 'imp-prev-cartao') { p.cartaoId = el.value; return render(); }
  if (p && el.id === 'imp-prev-mes') { if (el.value) p.mes = el.value; return render(); }
  if (p && el.id === 'imp-prev-atualizar') { p.atualizar = el.checked; return; }
  if (p && el.id === 'imp-prev-valor') { p.valorFatura = lerDinheiro(el.value); return; }
  if (p && el.dataset.prev !== undefined) { p.lancamentos[+el.dataset.prev][el.dataset.campo] = el.value; return render(); }
  if (el.dataset.imp !== undefined) {
    const atual = (S.importacoes || []).find(i => i.id === ui.importacao) || [...(S.importacoes || [])].sort((a, b) => b.mes.localeCompare(a.mes))[0];
    const l = atual && atual.lancamentos[+el.dataset.imp];
    if (!l) return;
    l[el.dataset.campo] = el.value;
    aprenderRegra(l);
    salvar();
  }
});
