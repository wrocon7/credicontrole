// Testa o envio pelo WhatsApp das rotas com um WhatsGW de mentira: lembretes automáticos saem do número da rota do
// cliente (ou do padrão), e os botões da tela mandam texto e comprovante pelo /api/whats/enviar.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { calculadora, hojeBR } from "../calculo.js";

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTA = 3398, BASE = `http://127.0.0.1:${PORTA}`, PORTA_GW = 3399;
const ADMIN = { email: "admin@teste.local", senha: crypto.randomBytes(9).toString("base64url") }, CRON = crypto.randomBytes(12).toString("hex");

// WhatsGW falso: guarda os pedidos; destino terminado em 0000 dá erro
const pedidos = [];
const gwFalso = http.createServer((req, res) => {
  let corpo = "";
  req.on("data", d => (corpo += d)).on("end", () => {
    const j = JSON.parse(corpo || "{}");
    pedidos.push({ url: req.url, corpo: j });
    const erro = String(j.contact_phone_number || "").endsWith("0000");
    res.writeHead(erro ? 400 : 200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(erro ? { result: "fail", result_message: "contato sem WhatsApp" } : req.url.endsWith("PhoneState") ? { result: "success", result_message: "connected" } : { result: "success", result_message: "message queued" }));
  });
}).listen(PORTA_GW);

const srv = spawn(process.execPath, ["server.js"], {
  cwd: raiz,
  env: {
    ...process.env, DATABASE_URL: "", PGLITE_DIR: ":memory:", PORT: String(PORTA), SESSION_SECRET: "x".repeat(32),
    ADMIN_EMAIL: ADMIN.email, ADMIN_SENHA: ADMIN.senha, CRON_TOKEN: CRON, WHATSGW_APIKEY: "chave-teste", WHATSGW_URL: `http://127.0.0.1:${PORTA_GW}/api`, WHATSGW_PAUSA_MS: "0",
    WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_TOKEN: "", WHATSAPP_TEMPLATE: "",
  },
});
let saida = "";
srv.stdout.on("data", d => (saida += d)); srv.stderr.on("data", d => (saida += d));

let falhas = 0;
const confere = (nome, ok, extra = "") => { if (!ok) falhas++; console.log(`${ok ? "ok    " : "FALHOU"} ${nome}${ok ? "" : " " + extra}`); };
async function chama(metodo, url, corpo, extras = {}) {
  const bin = Buffer.isBuffer(corpo);
  const r = await fetch(BASE + url, { method: metodo, headers: { ...(corpo && !bin ? { "Content-Type": "application/json" } : {}), ...extras }, body: corpo ? (bin ? corpo : JSON.stringify(corpo)) : undefined });
  const texto = await r.text();
  let json = null; try { json = JSON.parse(texto); } catch (_) {}
  return { status: r.status, json, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}

try {
  for (let i = 0; i < 100 && !saida.includes("CrediControle em"); i++) await new Promise(r => setTimeout(r, 100));
  if (!saida.includes("CrediControle em")) throw new Error("servidor não subiu:\n" + saida);
  const c0 = (await chama("POST", "/api/login", ADMIN)).cookie, nova = crypto.randomBytes(9).toString("base64url");
  const adm = { Cookie: (await chama("POST", "/api/minha-senha", { atual: ADMIN.senha, nova }, { Cookie: c0 })).cookie };
  const hoje = hojeBR(), k = calculadora({}, hoje), amanha = k.addDays(hoje, 1);
  const grava = (col, id, dados) => chama("PUT", `/api/doc/${col}/${id}`, dados, adm);
  const FICHA = { rg: "1234567 SPTC/ES", endereco: "RUA A, 1 · CENTRO · SERRA/ES", profissao: "CAIXA", empresa: "LOJA X",
    enderecoTrabalho: "RUA B, 2, CENTRO, SERRA", tempoRegistro: "1 ANO", renda: 2000, referencias: "ANA (MÃE) — (27) 98888-0000\nRUI (PAI) — (27) 97777-0000" };
  const cpfDe = b => { const d = String(b).padStart(9, "0").split("").map(Number); for (const n of [9, 10]) { let t = 0; for (let i = 0; i < n; i++) t += d[i] * (n + 1 - i); const r = t * 10 % 11; d.push(r === 10 ? 0 : r); } return d.join(""); };
  let n = 300000000; const ficha = (x) => ({ ...FICHA, cpf: cpfDe(n++), status: "ativo", ...x });

  confere("sem login não manda", (await chama("POST", "/api/whats/enviar", { contratoId: "k1", texto: "oi" })).status === 401);
  confere("tela sabe que o WhatsGW está ligado", (await chama("GET", "/api/whats", null, adm)).json?.ativo === true);

  await grava("config", "geral", { rotas: "Rota 1, Rota 2, Rota 3", zapRotas: { "Rota 1": "(27) 99999-0001", "Rota 3": "27 3333-4444" }, zapPadrao: "(27) 99999-0009",
    msg: "Oi {nome}, parcela {parcela} de {valor} vence {vencimento}." });
  await grava("clientes", "c1", ficha({ nome: "Ana Souza", telefone: "(27) 98111-1111", rota: "Rota 1" }));
  await grava("clientes", "c2", ficha({ nome: "Bia Lima", telefone: "(27) 98222-2222", rota: "Rota 2" }));   // rota sem número: vai pelo padrão
  await grava("clientes", "c3", ficha({ nome: "Caio Reis", telefone: "(27) 98333-0000", rota: "Rota 1" }));  // o WhatsGW recusa
  await grava("clientes", "c4", ficha({ nome: "Davi Melo", telefone: "(27) 98444-4444", rota: "Rota 3" }));  // fixo na rota 3
  const parc = (cli, rota) => ({ clienteId: cli, rota, valor: 500, taxa: 10, modalidade: "simples", dataContrato: k.addDays(hoje, -30), parcelas: [{ n: 1, venc: amanha, valor: 550, pagamentos: [] }, { n: 2, venc: k.addDays(amanha, 30), valor: 550, pagamentos: [] }] });
  for (const [id, cli, rota] of [["k1", "c1", "Rota 1"], ["k2", "c2", "Rota 2"], ["k3", "c3", "Rota 1"], ["k4", "c4", "Rota 3"]]) await grava("contratos", id, parc(cli, rota));
  await grava("config", "lembretes", { ativo: true, dias: [1] });

  const r1 = (await chama("POST", "/api/tarefas/lembretes", null, { Authorization: `Bearer ${CRON}` })).json || {};
  confere("lembretes: 3 enviados e 1 recusado pelo WhatsGW", r1.enviados === 3 && r1.falhas === 1, JSON.stringify(r1));
  const de = para => pedidos.find(p => p.corpo.contact_phone_number === para)?.corpo;
  confere("cliente da Rota 1 recebe do número da Rota 1", de("5527981111111")?.phone_number === "5527999990001");
  confere("rota sem número usa o padrão", de("5527982222222")?.phone_number === "5527999990009");
  confere("número fixo da rota também vale", de("5527984444444")?.phone_number === "552733334444");
  const t1 = de("5527981111111");
  confere("texto é a Mensagem de cobrança com as variáveis", t1?.message_body?.replace(/ /g, " ") === `Oi Ana, parcela 1/2 de R$ 550,00 vence ${amanha.split("-").reverse().join("/")}.`, t1?.message_body);
  confere("manda a chave e o tipo texto", t1?.apikey === "chave-teste" && t1?.message_type === "text" && pedidos[0].url === "/api/WhatsGw/Send");
  const tela = (await chama("GET", "/api/lembretes", null, adm)).json || {};
  confere("histórico mostra de qual número saiu", tela.historico?.some(h => h.de === "5527999990001") && tela.whatsapp?.provedor === "whatsgw");
  confere("histórico guarda o erro do WhatsGW", tela.historico?.some(h => h.status === "erro" && /sem WhatsApp/.test(h.erro)));

  // texto, chave Pix, multa e juros próprios de uma rota; a outra segue o geral
  await grava("config", "geral", { rotas: "Rota 1, Rota 2", msg: "Geral {nome} {multa}", zapPadrao: "(27) 99999-0009", multaFixa: 50, multa: 0, mora: 0.5, pixEmpresa: "pix-empresa",
    pixRotas: { "Rota 1": "pix-um" }, encargosRotas: { "Rota 1": { multaFixa: 80, mora: 1.5 } }, textosRotas: { "Rota 1": { cobranca: "Rota um: {nome}, pague em {pixempresa}. Atraso: {multa} + {juros} ao dia." } } });
  const pv = (await chama("GET", "/api/lembretes", null, adm)).json?.previa || [], txt = id => pv.find(i => i.contratoId === id)?.texto;
  confere("lembrete usa texto, Pix, multa e juros da rota", txt("k1") === "Rota um: Ana, pague em pix-um. Atraso: R$ 80,00 + 1,5% ao dia.", txt("k1"));
  confere("rota sem texto próprio usa o geral", txt("k2") === "Geral Bia R$ 50,00", txt("k2"));
  await grava("contratos", "ksim", { ...parc("c1", "Rota 1"), simulacao: true, pendente: true });
  confere("simulação não recebe lembrete", !((await chama("GET", "/api/lembretes", null, adm)).json?.previa || []).some(i => i.contratoId === "ksim"));
  await chama("DELETE", "/api/doc/contratos/ksim", null, adm);
  await grava("config", "geral", { rotas: "Rota 1, Rota 2", zapRotas: { "Rota 1": "(27) 99999-0001" }, msg: "x" });
  await grava("config", "lembretes", { ativo: true, dias: [1, 31] });
  const prev = (await chama("GET", "/api/lembretes", null, adm)).json?.previa || [];
  confere("sem número na rota nem padrão, o lembrete não vai e diz por quê", prev.some(i => i.contratoId === "k2" && /Rota 2 não tem WhatsApp/.test(i.erro || "")), JSON.stringify(prev.map(i => i.erro)));

  pedidos.length = 0;
  const e1 = await chama("POST", "/api/whats/enviar", { contratoId: "k1", texto: "Olá Ana, segue o resumo." }, adm);
  confere("botão da tela manda pelo número da rota", e1.status === 200 && e1.json?.de === "5527999990001" && pedidos[0]?.corpo.message_body === "Olá Ana, segue o resumo.", JSON.stringify(e1.json));
  await chama("PATCH", "/api/doc/config/geral", { pixRotas: { "Rota 1": "pix-um" } }, adm);
  const pixAud = async () => JSON.stringify((await chama("GET", "/api/auditoria", null, adm)).json).split("pix_diferente_na_mensagem").length - 1;
  await chama("POST", "/api/whats/enviar", { contratoId: "k1", tipo: "resumo", texto: "pague em pix-um" }, adm); const antesPix = await pixAud();
  await chama("POST", "/api/whats/enviar", { contratoId: "k1", tipo: "resumo", texto: "pague em outra-chave" }, adm);
  const cts = ((await chama("GET", "/api/dados", null, adm)).json?.docs || []).filter(d => d.colecao === "contatos" && d.dados.canal === "rota").map(d => d.dados);
  confere("lembrete automático pela rota entra no histórico", ((await chama("GET", "/api/dados", null, adm)).json?.docs || []).some(d => d.colecao === "contatos" && d.dados.canal === "automatico" && d.dados.contratoId === "k1"));
  confere("resumo enviado pela rota entra no histórico; texto sem tipo não", cts.length === 2 && cts.every(x => x.tipo === "resumo" && x.canal === "rota" && x.contratoId === "k1" && x.de === "5527999990001"), JSON.stringify(cts));
  confere("envio pela rota com outra chave Pix fica na auditoria", antesPix === 0 && (await pixAud()) === 1, String(antesPix));
  confere("rota sem número e sem padrão: recusa com motivo", /Rota 2/.test((await chama("POST", "/api/whats/enviar", { contratoId: "k2", texto: "oi" }, adm)).json?.erro || ""));
  confere("erro do WhatsGW volta para a tela", (await chama("POST", "/api/whats/enviar", { contratoId: "k3", texto: "oi" }, adm)).status === 502);
  confere("comprovante que não existe: 404", (await chama("POST", "/api/whats/enviar", { contratoId: "k1", texto: "", comprovante: true }, adm)).status === 404);
  const pdf = Buffer.from("%PDF-1.4\n" + " ".repeat(300));
  confere("anexa comprovante", (await chama("POST", "/api/comprovante/k1", pdf, { ...adm, "Content-Type": "application/pdf" })).status === 200);
  pedidos.length = 0;
  const e2 = await chama("POST", "/api/whats/enviar", { contratoId: "k1", texto: "Segue o comprovante.", comprovante: true }, adm);
  const arq = pedidos[1]?.corpo;
  confere("texto e depois o comprovante como documento", e2.status === 200 && pedidos.length === 2 && arq?.message_type === "document" && arq?.message_body_mimetype === "application/pdf" && Buffer.from(arq.message_body, "base64").equals(pdf), JSON.stringify(e2.json));
  confere("contrato que não existe: 404", (await chama("POST", "/api/whats/enviar", { contratoId: "nada", texto: "oi" }, adm)).status === 404);
  const est = (await chama("GET", "/api/whats/estado", null, adm)).json || {};
  confere("situação dos números para o administrador", est.numeros?.length === 1 && est.numeros[0].ok && est.numeros[0].rotas[0] === "Rota 1", JSON.stringify(est));
  const aud = (await chama("GET", "/api/auditoria?acao=whatsapp_enviado", null, adm)).json;
  confere("envio fica na auditoria", JSON.stringify(aud || "").includes("whatsapp_enviado"));
} catch (e) { falhas++; console.error(e); }
srv.kill(); gwFalso.close();
console.log(falhas ? `\n${falhas} teste(s) falharam` : "\nTodos os testes do WhatsGW passaram");
process.exit(falhas ? 1 : 0);
