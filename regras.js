// Regras do que pode ser gravado: o que só o administrador faz (proibido) e o formato mínimo de cada registro
// (invalido). Ficam fora do server.js para serem testadas e para conferir dados já existentes contra elas.

import { cpfValido } from "./auth.js";

// Cadastro de cliente novo pela tela interna: os mesmos campos obrigatórios do formulário público.
// Devolve a lista do que falta (vazia = completo). Vale só na criação, para não travar fichas antigas.
export function faltamNoCliente(d) {
  const txt = v => (typeof v === "string" ? v.trim() : ""), dig = v => txt(v).replace(/\D/g, "").length;
  return [
    [txt(d.nome).length >= 5 && txt(d.nome).includes(" "), "nome completo"], [cpfValido(txt(d.cpf).replace(/\D/g, "")), "CPF válido"],
    [txt(d.rg).replace(/[^0-9A-Za-z]/g, "").length >= 5, "RG"], [dig(d.telefone) >= 10, "telefone com DDD"],
    [txt(d.endereco).length >= 8, "endereço residencial"], [txt(d.profissao), "profissão"], [txt(d.empresa), "nome da empresa"],
    [txt(d.enderecoTrabalho).length >= 8, "endereço do local de trabalho"], [txt(d.tempoRegistro), "tempo de carteira"],
    [typeof d.renda === "number" && d.renda > 0, "renda mensal"],
    [txt(d.referencias).split("\n").filter(l => l.trim()).length >= 2, "duas referências (uma por linha)"],
  ].filter(([ok]) => !ok).map(([, r]) => r);
}

// Comparação que não depende da ordem das chaves (o banco reordena as chaves do JSON).
const canonico = v => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(c => [c, x[c]])) : x));
const igual = (a, b) => canonico(a) === canonico(b);
// O que define a dívida: depois de criado o contrato, só o administrador mexe.
const FIXOS_CONTRATO = ["clienteId", "valor", "taxa", "modalidade", "dataContrato", "primeiroVenc", "periodicidade", "nParcelas", "multa", "mora", "parcelaFixa"];

// Simulação: o contrato antes de alguém da rota (ou o administrador) aprovar. Quem aprovou e quando, só o servidor preenche.
export function controlaSimulacao(u, antes, novo) {
  const aprova = !!antes?.simulacao && !novo.simulacao;
  const vale = aprova ? { aprovadoEm: new Date().toISOString(), aprovadoPor: u.nome || "" } : { aprovadoEm: antes?.aprovadoEm, aprovadoPor: antes?.aprovadoPor };
  for (const [k, v] of Object.entries(vale)) { if (v == null) delete novo[k]; else novo[k] = v; }
  if (aprova) novo.pendente = true; // aprovar leva para Aguardando Pix, nunca direto para ativo
  if (u.papel !== "admin") { if (antes?.pixDiferente == null) delete novo.pixDiferente; else novo.pixDiferente = antes.pixDiferente; }
}

// O que só o administrador pode fazer. Devolve o motivo da recusa, ou null. O operador cria registros, acrescenta
// pagamentos, renegocia vencimento e marca inadimplência; não apaga nem reescreve o que já foi lançado.
// opc.operadorRecebe: o administrador liberou os operadores para registrar recebimentos (dar baixa).
const temPagamento = c => (c.movimentos || []).length > 0 || (c.parcelas || []).some(p => (p.pagamentos || []).length > 0);
const pagamentos = c => (c.movimentos || []).length + (c.parcelas || []).reduce((a, p) => a + (p.pagamentos || []).length, 0);
export function proibido(u, op, col, antes, novo, opc = {}) {
  if (u.papel === "admin") return null;
  const baixa = "Só o administrador dá baixa em pagamentos.";
  if (col === "config") return "Só o administrador altera as configurações.";
  if (op === "excluir") return (col === "clientes" && antes?.status === "pre") || (col === "contratos" && antes?.simulacao) ? null : "Só o administrador exclui registros.";
  if (col === "transacoes" && !antes) { // o operador só lança no caixa o recebimento de um contrato, e só se estiver liberado
    if (novo.tipo !== "entrada" || !novo.contratoId) return "Só o administrador faz outros lançamentos no caixa.";
    if (!opc.operadorRecebe) return baixa;
  }
  if (col === "contratos" && !antes && temPagamento(novo)) return baixa;
  const perda = "Só o administrador dá baixa como perda ou tira um contrato do arquivo morto.";
  if (col === "contratos" && !antes && novo.perda) return perda;
  if (!antes) return null;
  if (col === "transacoes" || col === "avisos" || col === "contatos") return "Só o administrador altera um lançamento já gravado.";
  if (col === "contratos") {
    if (!!novo.pendente !== !!antes.pendente) return "Só o administrador confirma o Pix de um contrato.";
    if (!opc.operadorRecebe && pagamentos(novo) > pagamentos(antes)) return baixa;
    if (!!novo.cancelado !== !!antes.cancelado) return "Só o administrador cancela ou reativa contratos.";
    if (!igual(antes.perda ?? null, novo.perda ?? null)) return perda;
    if (!igual(antes.baixaAviso ?? null, novo.baixaAviso ?? null)) return "Só o administrador decide sobre a baixa de um contrato.";
    const nn = novo.arquivoNotas || [];
    if ((antes.arquivoNotas || []).some((n, i) => !igual(n, nn[i]))) return "Só o administrador altera ou apaga anotações já gravadas.";
    if (!antes.simulacao && novo.simulacao) return "Um contrato aprovado não volta a ser simulação.";
    if (novo.clienteId === antes.clienteId && antes.simulacao && novo.simulacao && igual(antes.comprovante, novo.comprovante)) return null; // simulação: valor, taxa, parcelas e datas ainda podem mudar
    if (FIXOS_CONTRATO.some(k => !igual(antes[k], novo[k]))) return "Só o administrador altera valor, taxa ou datas de um contrato.";
    if (!igual(antes.comprovante, novo.comprovante)) return "O comprovante do Pix só muda pelo envio do arquivo.";
    const pagos = "Só o administrador estorna ou altera pagamentos já lançados.";
    const am = antes.movimentos || [], nm = novo.movimentos || [];
    if (am.some((m, i) => !igual(m, nm[i]))) return pagos;
    const ap = antes.parcelas || [], np = novo.parcelas || [];
    if (np.length !== ap.length && !(np.length === ap.length + 1 && parcelaNovaOk(ap, np))) return "Só o administrador altera as parcelas de um contrato.";
    for (let i = 0; i < ap.length; i++) {
      const p = ap[i], q = np[i] || {}, pp = p.pagamentos || [], qp = q.pagamentos || [];
      if (p.n !== q.n) return "Só o administrador altera as parcelas de um contrato.";
      // remarcar o vencimento de uma parcela em aberto: só junto com o registro da remarcação (de → para), sem mexer nas anteriores
      const ar = p.remarcacoes || [], nr = q.remarcacoes || [], rm = nr[ar.length];
      if (ar.some((x, j) => !igual(x, nr[j]))) return "Só o administrador altera as parcelas de um contrato.";
      if (p.venc !== q.venc ? (p.quitada || nr.length !== ar.length + 1 || rm.de !== p.venc || rm.para !== q.venc) : nr.length !== ar.length)
        return "Só dá para remarcar o vencimento de uma parcela em aberto, registrando a remarcação.";
      // multa do atraso: o operador escolhe o valor, mas só acrescenta, numa parcela em aberto e vencida
      if (!igual(p.multaFixa, q.multaFixa) && (p.multaFixa || p.quitada || !(p.venc < opc.hoje)))
        return "A multa só entra em parcela vencida e em aberto. Só o administrador tira ou muda.";
      // juros por dia: mesma regra, e só quando o contrato não tem mora própria
      if (!igual(p.moraDia, q.moraDia) && (p.moraDia || p.quitada || +(antes.mora ?? opc.moraPadrao) > 0 || !(p.venc < opc.hoje)))
        return "Os juros por dia só entram em parcela vencida de contrato sem mora. Só o administrador tira ou muda.";
      // pagamento a menor: o valor da parcela só muda pelo que foi repassado junto com um pagamento novo
      const aa = p.acrescimos || [], na = q.acrescimos || [];
      if (aa.some((x, j) => !igual(x, na[j]))) return "Só o administrador altera as parcelas de um contrato.";
      const novosTx = new Set(np.flatMap(x => (x.pagamentos || []).slice((ap.find(y => y.n === x.n)?.pagamentos || []).length).map(g => g.txId)));
      const sobe = na.slice(aa.length).reduce((a, x) => novosTx.has(x.txId) ? a + (+x.valor || 0) + (+x.juros || 0) : NaN, 0);
      const desce = qp.slice(pp.length).reduce((a, g) => a + (+g.repasse?.reduz || 0), 0);
      if (!(Math.abs((q.valor - p.valor) - (sobe - desce)) < 0.005)) return "Só o administrador altera as parcelas de um contrato.";
      if (pp.some((g, j) => !igual(g, qp[j]))) return pagos;
      if (qp.slice(pp.length).some(g => g.desconto != null)) return "Só o administrador quita contrato com desconto nos juros.";
      if (!!q.quitada !== !!p.quitada && (p.quitada || qp.length === pp.length)) return "Uma parcela só é quitada junto com o registro do pagamento.";
    }
  }
  return null;
}

// Última parcela paga a menor com "criar nova parcela": a parcela nova vem no fim, marcada como extra, sem pagamento,
// com o valor exato do que faltou mais os juros, e ligada a um pagamento novo da parcela anterior (repasse.para).
function parcelaNovaOk(ap, np) {
  const q = np[np.length - 1], ac = q?.acrescimos || [];
  if (!q || q.extra !== true || q.quitada || (q.pagamentos || []).length || (q.remarcacoes || []).length || q.multaFixa || q.moraDia) return false;
  if (q.n !== Math.max(0, ...ap.map(p => p.n)) + 1 || ac.length !== 1) return false;
  if (!(Math.abs(q.valor - (+ac[0].valor || 0) - (+ac[0].juros || 0)) < 0.005)) return false;
  const velhas = np.slice(0, ap.length), novos = velhas.flatMap((x, i) => (x.pagamentos || []).slice((ap[i].pagamentos || []).length));
  return velhas.every(x => x.quitada) && novos.some(g => g.txId && g.txId === ac[0].txId && g.repasse?.para === q.n);
}

// Confere o formato do que vai ser gravado: número onde a tela faz conta, data onde a tela compara datas. Um valor
// torto aqui quebraria o painel inteiro (ou entraria como texto na página). Devolve o problema, ou null.
const numero = v => typeof v === "number" && Number.isFinite(v);
// contato: as mensagens que o sistema registra sozinho (lembrete, cobrança, resumo, comprovante) e o registrado à mão (contato)
export const TIPOS_CONTATO = ["lembrete", "cobranca", "resumo", "comprovante", "contato"];
export const RESULTADOS_CONTATO = ["atendeu", "nao_atendeu", "prometeu", "recusou"];
const dataISO = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const pagamentoOk = g => g && typeof g === "object" && dataISO(g.data) && numero(g.valor) && g.valor > 0;
export function invalido(col, id, d) {
  if (col === "clientes" && (typeof d.nome !== "string" || !d.nome.trim())) return "Cliente sem nome.";
  if (col === "transacoes" && (!["entrada", "saida"].includes(d.tipo) || !numero(d.valor) || d.valor <= 0 || !dataISO(d.data))) return "Lançamento inválido: confira tipo, valor e data.";
  if (col === "contatos") {
    if (typeof d.clienteId !== "string" || !d.clienteId) return "Contato sem cliente.";
    if (typeof d.quando !== "string" || Number.isNaN(Date.parse(d.quando))) return "Contato sem data.";
    if (!TIPOS_CONTATO.includes(d.tipo)) return "Tipo de contato inválido.";
    if (d.resultado != null && !RESULTADOS_CONTATO.includes(d.resultado)) return "Resultado do contato inválido.";
    if (d.tipo === "contato" && !d.resultado) return "Escolha o resultado do contato.";
    if (d.resultado === "prometeu" && !dataISO(d.promessa)) return "Informe a data da promessa de pagamento.";
    if (d.valorPrometido != null && (!numero(d.valorPrometido) || d.valorPrometido < 0)) return "Valor prometido inválido.";
    if (d.obs != null && (typeof d.obs !== "string" || d.obs.length > 1000)) return "Observação longa demais (até 1000 letras).";
  }
  if (col === "transacoes" && d.multa != null && (!numero(d.multa) || d.multa < 0 || d.multa > d.valor + 0.01)) return "Multa do lançamento inválida.";
  if (col === "config" && id === "lembretes" && (!Array.isArray(d.dias) || !d.dias.length || d.dias.length > 10 || d.dias.some(n => !Number.isInteger(n) || n < -60 || n > 30))) return "Dias de lembrete inválidos.";
  if (col === "config" && id === "geral") {
    const obj = v => v == null || (typeof v === "object" && !Array.isArray(v));
    if (![d.pixRotas, d.textosRotas, d.encargosRotas].every(obj)) return "Configuração das rotas inválida.";
    if (Object.values(d.encargosRotas || {}).some(e => !obj(e) || Object.values(e || {}).some(v => !numero(v) || v < 0))) return "Multa ou juros da rota inválidos.";
    if (Object.values(d.textosRotas || {}).some(t => !obj(t) || Object.values(t || {}).some(v => typeof v !== "string" || v.length > 4000))) return "Texto da rota inválido ou longo demais (até 4.000 letras).";
  }
  if (col === "contratos") {
    if (typeof d.clienteId !== "string" || !d.clienteId) return "Contrato sem cliente.";
    if (d.simulacao && !d.pendente) return "Aprove a simulação antes de confirmar o Pix.";
    if (d.simulacao && (d.perda || d.cancelado || d.comprovante)) return "Esta simulação ainda não é um contrato: aprove ou descarte.";
    if (d.pendente && temPagamento(d)) return "Contrato aguardando a confirmação do Pix ainda não recebe pagamento.";
    if (d.parcelaFixa != null && (!numero(d.parcelaFixa) || d.parcelaFixa <= 0)) return "Valor da parcela inválido.";
    if (!numero(d.valor) || d.valor <= 0) return "Valor do contrato inválido.";
    if (!numero(d.taxa) || d.taxa < 0 || d.taxa > 1000) return "Taxa de juros inválida.";
    if (!dataISO(d.dataContrato)) return "Data do contrato inválida.";
    for (const k of ["multa", "mora"]) if (d[k] != null && (!numero(d[k]) || d[k] < 0)) return "Multa ou mora inválida.";
    // arquivo morto: anotações e última olhada; aviso de baixa adiado
    const quem = x => x && typeof x === "object" && dataISO(x.em) && (x.por == null || (typeof x.por === "string" && x.por.length <= 120));
    if (d.arquivoNotas != null && (!Array.isArray(d.arquivoNotas) || d.arquivoNotas.length > 500 || d.arquivoNotas.some(n => !quem(n) || typeof n.texto !== "string" || !n.texto.trim() || n.texto.length > 1000))) return "Anotação inválida.";
    if (d.arquivoVisto != null && !quem(d.arquivoVisto)) return "Data da olhada inválida.";
    if (d.baixaAviso != null && (!quem(d.baixaAviso) || !dataISO(d.baixaAviso.ate))) return "Aviso de baixa inválido.";
    if (d.modalidade === "saldo") {
      if (!dataISO(d.vencimento)) return "Vencimento inválido.";
      if (!Array.isArray(d.movimentos ?? []) || (d.movimentos || []).some(m => !pagamentoOk(m) || typeof m.id !== "string")) return "Pagamento inválido: confira valor e data.";
      // baixa com juros e capital escolhidos à mão: as duas partes somam o valor recebido; o perdão de juros não é negativo
      if ((d.movimentos || []).some(m => m.manual && (!numero(m.juros) || !numero(m.capital) || m.juros < 0 || m.capital < 0 || Math.abs(m.juros + m.capital - m.valor) > 0.01 || (m.perdao != null && (!numero(m.perdao) || m.perdao < 0)))))
        return "Pagamento inválido: juros e capital precisam somar o valor recebido.";
      if ((d.movimentos || []).some(m => (m.motivo != null && (typeof m.motivo !== "string" || m.motivo.length > 300)) || (m.descontoBase != null && (!numero(m.descontoBase) || m.descontoBase < 0))))
        return "Motivo ou juros do desconto inválido.";
    } else if (["simples", "price", "juros"].includes(d.modalidade)) {
      if (!Array.isArray(d.parcelas) || !d.parcelas.length || d.parcelas.length > 400) return "Parcelas inválidas.";
      for (const p of d.parcelas) {
        if (!p || !Number.isInteger(p.n) || !dataISO(p.venc) || !numero(p.valor) || p.valor < 0) return "Parcela inválida.";
        // pagamento de R$ 0 só quando é todo desconto (parcela antecipada sem os juros e sem capital nela)
        const soDesconto = g => g && typeof g === "object" && dataISO(g.data) && g.valor === 0 && numero(g.desconto) && g.desconto > 0;
        if (!Array.isArray(p.pagamentos ?? []) || (p.pagamentos || []).some(g => !pagamentoOk(g) && !soDesconto(g))) return "Pagamento inválido: confira valor e data.";
        // pagamento a menor: motivo obrigatório; o que faltou e os juros não são negativos
        if ((p.pagamentos || []).some(g => (g.motivo != null && (typeof g.motivo !== "string" || g.motivo.length > 300)) ||
          (g.repasse != null && (typeof g.repasse !== "object" || !numero(g.repasse.valor) || g.repasse.valor <= 0 || !numero(g.repasse.reduz) || g.repasse.reduz < 0 || !numero(g.repasse.juros) || g.repasse.juros < 0))))
          return "Pagamento a menor inválido.";
        // quitar com desconto: o que foi perdoado nos juros, só em pagamento que quita a parcela
        if ((p.pagamentos || []).some(g => (g.descontoBase != null && (!numero(g.descontoBase) || g.descontoBase < 0)) || (g.desconto != null && (!numero(g.desconto) || g.desconto <= 0 || !p.quitada || (g.descontoPor != null && (typeof g.descontoPor !== "string" || g.descontoPor.length > 120))))))
          return "Desconto do pagamento inválido.";
        if ((p.pagamentos || []).some(g => g.multa != null && (!numero(g.multa) || g.multa < 0 || g.multa > (g.juros ?? 0) + 0.01))) return "Multa do pagamento inválida: ela faz parte dos juros.";
        // divisão do pagamento entre juros e capital: as duas partes somam o valor recebido
        if ((p.pagamentos || []).some(g => (g.juros != null || g.capital != null) && (!numero(g.juros) || !numero(g.capital) || g.juros < 0 || g.capital < 0 || Math.abs(g.juros + g.capital - g.valor) > 0.01)))
          return "Pagamento inválido: juros e capital precisam somar o valor recebido.";
        if (!Array.isArray(p.acrescimos ?? []) || (p.acrescimos || []).some(x => !x || !numero(x.valor) || x.valor < 0 || !numero(x.juros) || x.juros < 0 || !Number.isInteger(x.de) || (x.capital != null && (!numero(x.capital) || x.capital < 0 || x.capital > x.valor + 0.01))))
          return "Acréscimo de parcela inválido.";
        if (p.multaFixa != null && (typeof p.multaFixa !== "object" || !numero(p.multaFixa.valor) || p.multaFixa.valor <= 0)) return "Multa da parcela inválida.";
        if (p.moraDia != null && (typeof p.moraDia !== "object" || !numero(p.moraDia.valor) || p.moraDia.valor <= 0)) return "Juros por dia da parcela inválidos.";
        if (!Array.isArray(p.remarcacoes ?? []) || (p.remarcacoes || []).some(x => !x || !dataISO(x.de) || !dataISO(x.para) || typeof (x.motivo ?? "") !== "string" || (x.motivo || "").length > 300))
          return "Remarcação de vencimento inválida.";
      }
    } else return "Modalidade de contrato inválida.";
  }
  return null;
}
