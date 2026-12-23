// Testa a API de ponta a ponta: sobe o servidor com banco embutido em memória, faz as chamadas e derruba.
// Uso: npm test
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assinaComprovante, confereComprovante } from "../auth.js";
import { fotoEmPdf } from "../pdf.js";

const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTA = 3399, BASE = `http://127.0.0.1:${PORTA}`;
const senhaNova = () => crypto.randomBytes(9).toString("base64url");
const ADMIN = { email: "admin@teste.local", senha: senhaNova() };
const EMAILS = path.join(os.tmpdir(), `cc-emails-${process.pid}.jsonl`);
const FICHA = { cpf: "529.982.247-25", rg: "1234567 SPTC/ES", telefone: "(27) 99999-0000", endereco: "RUA A, 1 · CENTRO · SERRA/ES", profissao: "CAIXA",
  empresa: "LOJA X", enderecoTrabalho: "RUA B, 2, CENTRO, SERRA", tempoRegistro: "1 ANO", renda: 2000, referencias: "ANA (MÃE) — (27) 98888-0000\nRUI (PAI) — (27) 97777-0000" };
const cpfDe = b => { const d = String(b).padStart(9, "0").split("").map(Number); for (const n of [9, 10]) { let t = 0; for (let i = 0; i < n; i++) t += d[i] * (n + 1 - i); const r = t * 10 % 11; d.push(r === 10 ? 0 : r); } const s = d.join(""); return `${s.slice(0, 3)}.${s.slice(3, 6)}.${s.slice(6, 9)}-${s.slice(9)}`; };
let nCpf = 200000000; const ficha = () => ({ ...FICHA, cpf: cpfDe(nCpf++) }); // cada ficha com um CPF diferente: o servidor não aceita CPF repetido
const srv = spawn(process.execPath, ["server.js"], {
  cwd: raiz,
  env: { ...process.env, DATABASE_URL: "", PGLITE_DIR: ":memory:", PORT: String(PORTA), SESSION_SECRET: crypto.randomBytes(16).toString("hex"), ADMIN_EMAIL: ADMIN.email, ADMIN_SENHA: ADMIN.senha, EMAIL_ARQUIVO: EMAILS, APP_URL: BASE, IP_HEADER: "x-teste-ip" },
});
let saida = "";
srv.stdout.on("data", d => (saida += d)); srv.stderr.on("data", d => (saida += d));

let falhas = 0;
const confere = (nome, ok, extra = "") => { if (!ok) falhas++; console.log(`${ok ? "ok    " : "FALHOU"} ${nome}${ok ? "" : " " + extra}`); };

async function chama(metodo, url, corpo, cookie, extras = {}) {
  const r = await fetch(BASE + url, { method: metodo, redirect: "manual", headers: { ...(corpo ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...extras }, body: corpo ? JSON.stringify(corpo) : undefined });
  const texto = await r.text();
  let json = null; try { json = JSON.parse(texto); } catch (_) {}
  return { status: r.status, json, texto, h: r.headers, cookie: (r.headers.get("set-cookie") || "").split(";")[0], local: r.headers.get("location") };
}
const entra = async (email, senha) => (await chama("POST", "/api/login", { email, senha })).cookie;
const trocaSenha = async (cookie, atual, nova) => chama("POST", "/api/minha-senha", { atual, nova }, cookie);

try {
  for (let i = 0; i < 100 && !saida.includes("CrediControle em"); i++) await new Promise(r => setTimeout(r, 100));
  if (!saida.includes("CrediControle em")) throw new Error("servidor não subiu:\n" + saida);

  // acesso sem login
  confere("página principal sem login vai para /login", (await chama("GET", "/")).local === "/login");
  confere("dados sem login dão 401", (await chama("GET", "/api/dados")).status === 401);
  confere("senha errada dá 401", (await chama("POST", "/api/login", { email: ADMIN.email, senha: "errada123" })).status === 401);

  // primeiro acesso do administrador: troca obrigatória
  let adm = await entra(ADMIN.email, ADMIN.senha);
  confere("login do administrador criado pelas variáveis", !!adm);
  confere("/api/eu avisa que precisa trocar a senha", (await chama("GET", "/api/eu", null, adm)).json?.trocarSenha === true);
  const bloq = await chama("GET", "/api/dados", null, adm);
  confere("dados bloqueados até trocar a senha", bloq.status === 403 && bloq.json?.trocarSenha === true);
  confere("página principal manda para /trocar-senha", (await chama("GET", "/", null, adm)).local === "/trocar-senha");
  confere("senha atual errada não troca", (await trocaSenha(adm, "errada123", senhaNova())).status === 400);
  confere("nova senha curta não troca", (await trocaSenha(adm, ADMIN.senha, "curta")).status === 400);
  const novaAdm = senhaNova(), troca = await trocaSenha(adm, ADMIN.senha, novaAdm);
  confere("troca de senha funciona e devolve login novo", troca.status === 200 && !!troca.cookie);
  confere("login de antes da troca deixa de valer", (await chama("GET", "/api/eu", null, adm)).status === 401);
  adm = troca.cookie;
  confere("senha antiga não entra mais", !(await entra(ADMIN.email, ADMIN.senha)));
  confere("login com a senha nova funciona", !!(await entra(ADMIN.email, novaAdm)));

  // cabeçalhos de segurança
  const home = await chama("GET", "/", null, adm), cspHome = home.h.get("content-security-policy") || "";
  const nonce = (cspHome.match(/'nonce-([^']+)'/) || [])[1];
  confere("página principal traz a tela e o web.js", home.status === 200 && home.texto.includes("/assets/web.js") && home.texto.includes("CrediControle"));
  confere("CSP com nonce e todos os scripts da página com o mesmo nonce", !!nonce && home.texto.split("<script").length - 1 === home.texto.split(`<script nonce="${nonce}"`).length - 1);
  confere("CSP bloqueia scripts de fora e moldura", cspHome.includes("script-src 'self' 'nonce-") && cspHome.includes("frame-ancestors 'none'"));
  confere("API não fica em cache", (await chama("GET", "/api/dados", null, adm)).h.get("cache-control") === "no-store");

  // documentos
  confere("grava documento", (await chama("PUT", "/api/doc/clientes/c1", { ...ficha(), nome: "Fulano de Tal", status: "ativo" }, adm)).status === 200);
  const incompleto = await chama("PUT", "/api/doc/clientes/c0", { nome: "Hugo Demuner", cpf: "529.982.247-25", telefone: "(27) 99999-0000", status: "ativo" }, adm);
  confere("cliente novo sem os campos obrigatórios é recusado e diz o que falta", incompleto.status === 400 && ["RG", "profissão", "renda mensal", "duas referências (uma por linha)"].every(c => incompleto.json?.erro.includes(c)), JSON.stringify(incompleto.json));
  const tudo = await chama("GET", "/api/dados", null, adm), v1 = tudo.json.versao;
  confere("lista traz o documento", tudo.json.docs.some(d => d.id === "c1" && d.dados.nome === "Fulano de Tal"));
  await chama("PATCH", "/api/doc/clientes/c1", { cpf: "529.982.247-25" }, adm);
  const inc = await chama("GET", `/api/dados?desde=${v1}`, null, adm);
  confere("busca incremental traz só o que mudou, já mesclado", inc.json.docs.length === 1 && inc.json.docs[0].dados.nome === "Fulano de Tal" && inc.json.docs[0].dados.cpf === "529.982.247-25");
  await chama("DELETE", "/api/doc/clientes/c1", null, adm);
  const inc2 = await chama("GET", `/api/dados?desde=${inc.json.versao}`, null, adm);
  confere("exclusão chega na busca incremental", inc2.json.docs.some(d => d.id === "c1" && d.excluido));
  confere("exclusão some da lista completa", !(await chama("GET", "/api/dados", null, adm)).json.docs.some(d => d.id === "c1"));
  confere("CPF com dígito errado é recusado no cadastro", (await chama("PUT", "/api/doc/clientes/c9", { ...ficha(), nome: "Teste Cpf Errado", cpf: "529.982.247-26", status: "ativo" }, adm)).status === 400);
  await chama("PUT", "/api/doc/clientes/c8", { ...ficha(), nome: "Teste Cpf Certo", status: "ativo" }, adm);
  confere("trocar o CPF de uma ficha por um inválido é recusado", (await chama("PATCH", "/api/doc/clientes/c8", { cpf: "111.111.111-11" }, adm)).status === 400);
  confere("trocar o CPF por um válido passa", (await chama("PATCH", "/api/doc/clientes/c8", { cpf: "390.533.447-05" }, adm)).status === 200);
  confere("coleção desconhecida dá 400", (await chama("PUT", "/api/doc/senhas/x", { a: 1 }, adm)).status === 400);
  confere("mesclar documento inexistente dá 404", (await chama("PATCH", "/api/doc/clientes/nao-existe", { a: 1 }, adm)).status === 404);

  // pré-cadastro público
  const JPEG = "data:image/jpeg;base64," + Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 7), Buffer.from([0xff, 0xd9])]).toString("base64");
  confere("info pública tem aviso", !!(await chama("GET", "/api/publico/info")).json?.aviso);
  const pre = { nome: "Maria  da silva", cpf: "529.982.247-25", rg: "1234567 sptc/es", telefone: "27999990000", aceite: true,
    cep: "29160-161", logradouro: "Av. João Palácio", numero: "10", bairro: "Eurico Salles", cidade: "Serra", uf: "es",
    profissao: "caixa", empresa: "Mercado Bom Preço", enderecoTrabalho: "Rua das Flores, 20, Centro, Serra", ref1Nome: "José", ref1Parentesco: "pai", ref1Telefone: "(27) 98888-0000", ref2Nome: "Ana", ref2Parentesco: "irmã", ref2Telefone: "27977770000", tempoRegistro: "8 meses", renda: "2.500,00", franquia: "GC12", foto: JPEG };
  confere("CPF inválido é recusado", (await chama("POST", "/api/publico/precadastro", { ...pre, cpf: "111.111.111-11" })).status === 400);
  const so3 = await chama("POST", "/api/publico/precadastro", { nome: "Hugo Demuner", cpf: pre.cpf, telefone: pre.telefone, aceite: true });
  confere("só nome, CPF e telefone não passa: lista o que falta", so3.status === 400 && ["RG", "CEP", "profissão", "nome da empresa", "endereço do local de trabalho", "telefone do contato"].every(c => so3.json?.faltam?.includes(c)), JSON.stringify(so3.json));
  confere("sem aceite é recusado", (await chama("POST", "/api/publico/precadastro", { ...pre, aceite: false })).status === 400);
  const semFoto = await chama("POST", "/api/publico/precadastro", { ...pre, foto: "" });
  confere("sem foto não passa", semFoto.status === 400 && semFoto.json?.faltam?.includes("foto do rosto"), JSON.stringify(semFoto.json));
  confere("foto que não é JPEG é recusada", (await chama("POST", "/api/publico/precadastro", { ...pre, foto: "data:image/png;base64,iVBORw0KGgo=" })).status === 400);
  confere("pré-cadastro válido é aceito", (await chama("POST", "/api/publico/precadastro", { ...pre, fotoEm: "2026-11-24T10:00:00Z" })).status === 200);
  confere("câmera liberada só no formulário público", /camera=\(self\)/.test((await chama("GET", "/cadastro")).h.get("permissions-policy")) && /camera=\(\)/.test((await chama("GET", "/login")).h.get("permissions-policy")));
  confere("robô (campo escondido) recebe ok mas não grava", (await chama("POST", "/api/publico/precadastro", { ...pre, site: "x" })).status === 200);
  await chama("POST", "/api/publico/precadastro", pre);
  const pres = (await chama("GET", "/api/dados", null, adm)).json.docs.filter(d => d.colecao === "clientes" && d.dados.origem === "link");
  const p0 = pres.find(d => !d.dados.obs)?.dados || {}, p0id = pres.find(d => !d.dados.obs)?.id;
  confere("foto fica marcada no pré-cadastro", p0.foto === true && p0.fotoEm === "2026-11-24T10:00:00.000Z");
  const ft = await chama("GET", "/api/foto/" + p0id, null, adm);
  confere("administrador vê a foto", ft.status === 200 && ft.h.get("content-type") === "image/jpeg");
  confere("foto sem login não abre", (await chama("GET", "/api/foto/" + p0id)).status === 401);
  confere("pré-cadastro gravado com status, origem, franquia, UF e renda", pres.length === 2 && p0.status === "pre" && p0.franquia === "GC12" && p0.uf === "ES" && p0.renda === 2500);
  confere("nome, RG, empresa e endereços em maiúsculas", p0.nome === "MARIA DA SILVA" && p0.rg === "1234567 SPTC/ES" && p0.empresa === "MERCADO BOM PREÇO"
    && p0.enderecoTrabalho === "RUA DAS FLORES, 20, CENTRO, SERRA" && p0.endereco === "AV. JOÃO PALÁCIO, 10 · EURICO SALLES · SERRA/ES · 29160-161", JSON.stringify(p0));
  confere("telefone formatado e e-mail/valor pretendido fora", p0.telefone === "(27) 99999-0000" && !("email" in p0) && !("valorPretendido" in p0));
  confere("as duas referências formatadas", p0.referencias === "JOSÉ (PAI) — (27) 98888-0000\nANA (IRMÃ) — (27) 97777-0000", p0.referencias);
  const sem2 = await chama("POST", "/api/publico/precadastro", { ...pre, ref2Nome: "", renda: "", tempoRegistro: "" });
  confere("sem 2º contato, renda e tempo de carteira não passa", sem2.status === 400 && ["nome do 2º contato", "renda mensal", "tempo de carteira"].every(c => sem2.json?.faltam?.includes(c)), JSON.stringify(sem2.json));
  confere("CPF repetido fica com aviso", pres.some(d => /^Atenção/.test(d.dados.obs)));
  const [pA, pB] = pres.map(d => d.id);
  confere("aprovar pré-cadastro com CPF repetido só em outro pré-cadastro passa", (await chama("PATCH", "/api/doc/clientes/" + pA, { status: "ativo" }, adm)).status === 200);
  const dup = await chama("PATCH", "/api/doc/clientes/" + pB, { status: "ativo" }, adm);
  confere("aprovar pré-cadastro com CPF de cliente já aprovado é recusado", dup.status === 409 && /já está cadastrado/.test(dup.json?.erro), JSON.stringify(dup.json));
  await chama("DELETE", "/api/doc/clientes/" + pA, null, adm);
  for (let i = 0; i < 3; i++) await chama("POST", "/api/publico/precadastro", pre);
  confere("limite de 5 envios por hora por aparelho", (await chama("POST", "/api/publico/precadastro", pre)).status === 429);

  // usuários e permissões
  const op = { nome: "Operador Teste", email: "op@teste.local", senha: senhaNova(), papel: "operador", rota: "Rota 1" };
  const novo = await chama("POST", "/api/usuarios", op, adm);
  confere("administrador cadastra operador", novo.status === 200);
  confere("e-mail repetido dá 409", (await chama("POST", "/api/usuarios", op, adm)).status === 409);
  let opc = await entra(op.email, op.senha);
  confere("operador novo também precisa trocar a senha", (await chama("GET", "/api/dados", null, opc)).status === 403);
  const novaOp = senhaNova();
  opc = (await trocaSenha(opc, op.senha, novaOp)).cookie;
  confere("depois de trocar, operador lê os dados", (await chama("GET", "/api/dados", null, opc)).status === 200);
  confere("operador não lista usuários", (await chama("GET", "/api/usuarios", null, opc)).status === 403);
  confere("operador é mandado da página de usuários para a principal", (await chama("GET", "/usuarios", null, opc)).local === "/");
  confere("operador não altera configurações", (await chama("PUT", "/api/doc/config/geral", { nome: "X" }, opc)).status === 403);
  const k1 = "/api/doc/contratos/k1", k2 = "/api/doc/contratos/k2", docs = async () => (await chama("GET", "/api/dados", null, adm)).json.docs;
  const saldo = { clienteId: "cx", valor: 500, taxa: 25, modalidade: "saldo", dataContrato: "2026-01-10", vencimento: "2026-02-10", movimentos: [{ id: "m1", data: "2026-01-20", valor: 100 }] };
  const m2 = { id: "m2", data: "2026-01-25", valor: 50 }, m3 = { id: "m3", data: "2026-02-01", valor: 20 };
  // rotas e liberação de baixa: o administrador configura, cria um cliente em cada rota
  await chama("PUT", "/api/doc/config/geral", { nome: "Teste", rotas: "Rota 1, Rota 2", operadorRecebe: true }, adm);
  await chama("PUT", "/api/doc/clientes/cx", { ...ficha(), nome: "CLIENTE DA ROTA 1", cpf: "111.444.777-35", rg: "RG1 SPTC", status: "ativo", rota: "Rota 1" }, adm);
  await chama("PUT", "/api/doc/clientes/cy", { ...ficha(), nome: "CLIENTE DA ROTA 2", cpf: "123.456.789-09", rg: "RG2 SPTC", telefone: "(27) 91111-2222", status: "ativo", rota: "Rota 2" }, adm);
  const ctOp = { clienteId: "cx", quando: new Date().toISOString(), tipo: "contato", canal: "ligacao", resultado: "nao_atendeu" };
  const ctNovo = await chama("PUT", "/api/doc/contatos/cto1", ctOp, opc);
  confere("operador registra contato de cliente da rota dele", ctNovo.status === 200);
  confere("contato fica com quem registrou", (await docs()).find(d => d.id === "cto1")?.dados.criadoPorNome === op.nome);
  confere("operador não registra contato de cliente de outra rota", (await chama("PUT", "/api/doc/contatos/cto2", { ...ctOp, clienteId: "cy" }, opc)).status === 403);
  confere("operador não altera contato já registrado", (await chama("PATCH", "/api/doc/contatos/cto1", { obs: "mudou" }, opc)).status === 403);
  confere("/api/eu informa a rota do operador", (await chama("GET", "/api/eu", null, opc)).json?.rota === "Rota 1");
  const semMov = { ...saldo, movimentos: [] };
  confere("operador não lança contrato já com pagamento", (await chama("PUT", k1, saldo, opc)).status === 403);
  const criou = await chama("PUT", k1, semMov, opc);
  const dk1 = async () => (await docs()).find(d => d.id === "k1")?.dados || {};
  confere("contrato lançado pelo operador nasce como simulação", criou.status === 200 && criou.json.versao > 0 && (await dk1()).simulacao === true && (await dk1()).pendente === true);
  // simulação: condições ainda mudam, e a rota (ou o administrador) aprova
  confere("administrador não confirma o Pix de uma simulação", (await chama("PATCH", k1, { pendente: false }, adm)).status === 400);
  confere("simulação não recebe comprovante", (await fetch(BASE + "/api/comprovante/k1", { method: "POST", headers: { "Content-Type": "application/pdf", Cookie: adm }, body: Buffer.concat([Buffer.from("%PDF-1.4"), Buffer.alloc(300, 32)]) })).status === 400);
  confere("operador muda o valor da simulação", (await chama("PATCH", k1, { valor: 600 }, opc)).status === 200 && (await dk1()).valor === 600);
  confere("ninguém inventa quem aprovou", (await chama("PATCH", k1, { aprovadoPor: "Outro", aprovadoEm: "2026-01-01" }, opc)).status === 200 && !(await dk1()).aprovadoPor);
  confere("não existe link público da simulação", (await chama("GET", "/api/simulacao/k1/link", null, opc)).status === 404 && (await fetch(BASE + "/aceite/k1/1/x")).status === 404);
  confere("operador não passa a simulação para outro cliente", (await chama("PATCH", k1, { clienteId: "cy" }, opc)).status === 403);
  await chama("PATCH", k1, { valor: 500 }, opc);
  const g0 = (await docs()).filter(d => d.id === "cx")[0];
  confere("operador não aprova já confirmando o Pix", (await chama("PATCH", k1, { simulacao: false, pendente: false }, opc)).status === 200 && (await dk1()).pendente === true && !(await dk1()).simulacao && !!g0);
  const ap1 = await dk1();
  confere("aprovação guarda quem e quando", ap1.aprovadoPor === "Operador Teste" && !!ap1.aprovadoEm);
  confere("contrato aprovado não volta a simulação nem muda de valor pelo operador", (await chama("PATCH", k1, { simulacao: true }, opc)).status === 403 && (await chama("PATCH", k1, { valor: 900 }, opc)).status === 403);

  await chama("PUT", "/api/doc/contratos/ks", { ...semMov, simulacao: false }, opc);
  confere("operador não pula a simulação ao criar", (await docs()).find(d => d.id === "ks")?.dados.simulacao === true);
  confere("operador descarta uma simulação", (await chama("DELETE", "/api/doc/contratos/ks", null, opc)).status === 200 && !(await docs()).some(d => d.id === "ks"));
  confere("configuração de rota torta é recusada", (await chama("PATCH", "/api/doc/config/geral", { encargosRotas: { "Rota 1": { mora: "x" } } }, adm)).status === 400 && (await chama("PATCH", "/api/doc/config/geral", { textosRotas: { "Rota 1": { resumo: 5 } } }, adm)).status === 400);
  // chave Pix trocada numa mensagem
  await chama("PATCH", "/api/doc/config/geral", { pixRotas: { "Rota 1": "pix-da-rota-1" } }, adm);
  const abre = (texto, c, tipo = "resumo") => chama("POST", "/api/mensagem-aberta", { contratoId: "k1", tipo, texto }, c);
  confere("mensagem com a chave da rota não gera aviso", (await abre("pague em pix-da-rota-1", opc)).json?.pixDiferente === false && !(await dk1()).pixDiferente);
  confere("cobrança sem chave no modelo não gera aviso", (await abre("oi", opc, "cobranca")).json?.pixDiferente === false);
  confere("mensagem com outra chave avisa o administrador", (await abre("pague em 99999", opc)).json?.pixDiferente === true && (await dk1()).pixDiferente?.por === "Operador Teste");
  await chama("PATCH", k1, { pixDiferente: null }, opc);
  confere("operador não apaga o aviso da chave Pix", !!(await dk1()).pixDiferente);
  confere("administrador retira o aviso", (await chama("PATCH", k1, { pixDiferente: null }, adm)).status === 200 && !(await dk1()).pixDiferente);
  const audSim = JSON.stringify((await chama("GET", "/api/auditoria", null, adm)).json);
  confere("auditoria guarda a chave trocada", audSim.includes("pix_diferente_na_mensagem"), audSim.slice(0, 300));
  confere("operador não confirma o Pix", (await chama("PATCH", k1, { pendente: false }, opc)).status === 403);
  confere("contrato aguardando o Pix não recebe pagamento", (await chama("PATCH", k1, { movimentos: saldo.movimentos }, opc)).status === 400);
  confere("administrador confirma o Pix", (await chama("PATCH", k1, { pendente: false }, adm)).status === 200);
  confere("operador registra o primeiro pagamento", (await chama("PATCH", k1, { movimentos: saldo.movimentos }, opc)).status === 200);
  confere("operador registra pagamento novo", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2] }, opc)).status === 200);
  // baixa com juros e capital escolhidos: as partes precisam somar o valor
  const mm = { id: "mm", data: "2026-01-28", valor: 350, manual: true, juros: 200, capital: 150 };
  confere("baixa com juros e capital que não somam o valor é recusada", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, { ...mm, capital: 100 }] }, adm)).status === 400);
  confere("baixa com perdão negativo é recusada", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, { ...mm, perdao: -5 }] }, adm)).status === 400);
  const mmOk = await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, { ...mm, perdao: 10 }] }, adm);
  confere("baixa com juros e capital escolhidos é gravada", mmOk.status === 200);
  if (mmOk.status === 200) await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2] }, adm); // volta ao estado do resto do teste
  const k1d = (await docs()).find(d => d.id === "k1").dados;
  confere("contrato guarda quem lançou e ninguém troca depois", k1d.criadoPorNome === "Operador Teste" && typeof k1d.criadoPor === "number", JSON.stringify({ p: k1d.criadoPor, n: k1d.criadoPorNome }));
  await chama("PATCH", k1, { criadoPor: 999, criadoPorNome: "Outro" }, adm);
  confere("autor do contrato não muda por gravação", (await docs()).find(d => d.id === "k1").dados.criadoPorNome === "Operador Teste");
  confere("operador não estorna pagamento", (await chama("PATCH", k1, { movimentos: saldo.movimentos }, opc)).status === 403);
  confere("operador não muda o valor de um pagamento já lançado", (await chama("PATCH", k1, { movimentos: [{ ...saldo.movimentos[0], valor: 1 }, m2] }, opc)).status === 403);
  confere("operador não muda valor nem taxa do contrato", (await chama("PATCH", k1, { valor: 50 }, opc)).status === 403 && (await chama("PATCH", k1, { taxa: 1 }, opc)).status === 403);
  confere("operador renegocia vencimento e marca inadimplente", (await chama("PATCH", k1, { vencimento: "2026-03-10", inad: { motivo: "teste", em: "2026-02-11" } }, opc)).status === 200);
  const p1 = { n: 1, venc: "2026-02-10", valor: 330, pagamentos: [{ data: "2026-02-10", valor: 10, txId: "t1" }] };
  const parc = { clienteId: "cx", valor: 300, taxa: 10, modalidade: "simples", dataContrato: "2026-01-10", multa: 2, mora: 0.33, parcelas: [p1] };
  await chama("PUT", k2, parc, adm);
  confere("operador não estorna parcela", (await chama("PATCH", k2, { parcelas: [{ ...p1, pagamentos: [] }] }, opc)).status === 403);
  confere("operador não quita parcela sem lançar o pagamento", (await chama("PATCH", k2, { parcelas: [{ ...p1, quitada: true }] }, opc)).status === 403);
  const comDesc = (q, op) => chama("PATCH", k2, { parcelas: [{ ...p1, pagamentos: [...p1.pagamentos, { data: "2026-02-11", valor: 300, juros: 0, capital: 300, txId: "t2d", desconto: 20 }], quitada: q }] }, op);
  confere("operador não quita com desconto nos juros", (await comDesc(true, opc)).status === 403);
  confere("desconto em parcela que não fica quitada é recusado", (await comDesc(false, adm)).status === 400);
  await chama("PUT", "/api/doc/contratos/k2b", parc, adm);
  confere("administrador quita com desconto nos juros", (await chama("PATCH", "/api/doc/contratos/k2b", { parcelas: [{ ...p1, pagamentos: [...p1.pagamentos, { data: "2026-02-11", valor: 300, juros: 0, capital: 300, txId: "t2e", desconto: 20, descontoPor: "Adm" }], quitada: true }] }, adm)).status === 200);
  confere("operador quita parcela lançando o pagamento", (await chama("PATCH", k2, { parcelas: [{ ...p1, pagamentos: [...p1.pagamentos, { data: "2026-02-11", valor: 320, txId: "t2" }], quitada: true }] }, opc)).status === 200);
  // remarcar o vencimento de uma parcela: o operador muda só a parcela em aberto, registrando de quando para quando
  const k5 = "/api/doc/contratos/k5", r1 = { n: 1, venc: "2026-02-25", valor: 200, pagamentos: [] }, r2 = { n: 2, venc: "2026-03-25", valor: 200, pagamentos: [] };
  await chama("PUT", k5, { clienteId: "cx", valor: 300, taxa: 10, modalidade: "simples", dataContrato: "2026-01-25", multa: 2, mora: 0.33, parcelas: [r1, r2] }, adm);
  const rem = { de: "2026-02-25", para: "2026-03-02", em: "2026-02-25T12:00:00Z", por: "Operador Teste", motivo: "pediu para pagar dia 2" };
  confere("operador não muda o vencimento sem registrar a remarcação", (await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-02" }, r2] }, opc)).status === 403);
  confere("operador não registra remarcação com datas que não batem", (await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-05", remarcacoes: [rem] }, r2] }, opc)).status === 403);
  confere("remarcação com motivo grande demais é recusada", (await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-02", remarcacoes: [{ ...rem, motivo: "x".repeat(301) }] }, r2] }, opc)).status === 400);
  const remOk = await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-02", remarcacoes: [rem] }, r2] }, opc);
  confere("operador remarca o vencimento de uma parcela em aberto", remOk.status === 200 && (await docs()).find(d => d.id === "k5").dados.parcelas[1].venc === "2026-03-25", JSON.stringify(remOk.json));
  confere("operador não apaga uma remarcação já feita", (await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-02-25" }, r2] }, opc)).status === 403);
  await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-02", remarcacoes: [rem], quitada: true, pagamentos: [{ data: "2026-03-02", valor: 200, txId: "tr" }] }, r2] }, adm);
  confere("parcela paga não é remarcada", (await chama("PATCH", k5, { parcelas: [{ ...r1, venc: "2026-03-09", remarcacoes: [rem, { ...rem, de: "2026-03-02", para: "2026-03-09" }], quitada: true, pagamentos: [{ data: "2026-03-02", valor: 200, txId: "tr" }] }, r2] }, opc)).status === 403);
  const JPEG_BIN = Buffer.from(JPEG.split(",")[1], "base64");
  // multa fixa do atraso: o operador só acrescenta, no valor de Configurações (50 por padrão), em parcela vencida
  const k6 = "/api/doc/contratos/k6", m1 = { n: 1, venc: "2026-01-25", valor: 200, pagamentos: [] }, m2f = { n: 2, venc: "2099-01-25", valor: 200, pagamentos: [] };
  await chama("PUT", k6, { clienteId: "cx", valor: 300, taxa: 10, modalidade: "simples", dataContrato: "2026-01-01", multa: 0, mora: 0, parcelas: [m1, m2f] }, adm);
  const mf = v => ({ multaFixa: { valor: v, em: "2026-02-01T12:00:00Z", por: "Operador Teste" } });
  confere("operador não põe multa em parcela a vencer", (await chama("PATCH", k6, { parcelas: [m1, { ...m2f, ...mf(50) }] }, opc)).status === 403);
  confere("operador adiciona a multa, no valor que escolher, na parcela vencida", (await chama("PATCH", k6, { parcelas: [{ ...m1, ...mf(50) }, m2f] }, opc)).status === 200);
  confere("operador não tira a multa", (await chama("PATCH", k6, { parcelas: [m1, m2f] }, opc)).status === 403);
  confere("operador não muda a multa já atrelada", (await chama("PATCH", k6, { parcelas: [{ ...m1, ...mf(80) }, m2f] }, opc)).status === 403);
  confere("multa inválida é recusada", (await chama("PATCH", k6, { parcelas: [{ ...m1, multaFixa: { valor: "50" } }, m2f] }, adm)).status === 400);
  const md = v => ({ moraDia: { valor: v, em: "2026-02-01T12:00:00Z", por: "Operador Teste" } }), k7 = "/api/doc/contratos/k7";
  const taxaCfg = 0.4;
  confere("operador não põe juros por dia em parcela a vencer", (await chama("PATCH", k6, { parcelas: [{ ...m1, ...mf(50) }, { ...m2f, ...md(taxaCfg) }] }, opc)).status === 403);
  confere("operador adiciona os juros por dia na parcela vencida", (await chama("PATCH", k6, { parcelas: [{ ...m1, ...mf(50), ...md(taxaCfg) }, m2f] }, opc)).status === 200);
  confere("operador não tira os juros por dia", (await chama("PATCH", k6, { parcelas: [{ ...m1, ...mf(50) }, m2f] }, opc)).status === 403);
  confere("juros por dia inválidos são recusados", (await chama("PATCH", k6, { parcelas: [{ ...m1, moraDia: { valor: -1 } }, m2f] }, adm)).status === 400);
  await chama("PUT", k7, { clienteId: "cx", valor: 300, taxa: 10, modalidade: "simples", dataContrato: "2026-01-01", multa: 0, mora: 0.5, parcelas: [m1, m2f] }, adm);
  confere("contrato com mora própria não aceita outros juros por dia", (await chama("PATCH", k7, { parcelas: [{ ...m1, ...md(taxaCfg) }, m2f] }, opc)).status === 403);
  const pgM = multa => ({ ...m1, quitada: true, pagamentos: [{ data: "2026-02-01", valor: 250, juros: 100, capital: 150, multa, txId: "t1" }] });
  confere("multa do pagamento maior que os juros é recusada", (await chama("PATCH", k7, { parcelas: [pgM(120), m2f] }, adm)).status === 400);
  confere("multa do pagamento dentro dos juros é aceita", (await chama("PATCH", k7, { parcelas: [pgM(50), m2f] }, adm)).status === 200);
  confere("administrador tira a multa", (await chama("PATCH", k6, { parcelas: [m1, m2f] }, adm)).status === 200);
  // comprovante do Pix: foto ou PDF de verdade, de quem vê o contrato; trocar, só o administrador
  const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(500, 32), Buffer.from("\n%%EOF")]);
  const sobe = async (id, tipo, corpo, cookie) => { const r = await fetch(BASE + "/api/comprovante/" + id, { method: "POST", headers: { "Content-Type": tipo, ...(cookie ? { Cookie: cookie } : {}) }, body: corpo }); return { status: r.status, json: await r.json().catch(() => null) }; };
  confere("comprovante sem login é recusado", (await sobe("k5", "application/pdf", PDF)).status === 401);
  confere("arquivo que não é foto nem PDF é recusado", (await sobe("k5", "text/plain", "oi, sou um texto qualquer".repeat(10), opc)).status === 400);
  confere("arquivo que diz ser PDF mas não é é recusado", (await sobe("k5", "application/pdf", Buffer.alloc(600, 65), opc)).status === 400);
  const cp = await sobe("k5", "application/pdf", PDF, opc);
  confere("operador anexa o comprovante do contrato da rota dele", cp.status === 200 && (await docs()).find(d => d.id === "k5").dados.comprovante?.tipo === "application/pdf", JSON.stringify(cp.json));
  const vc = await fetch(BASE + "/api/comprovante/k5", { headers: { Cookie: opc } });
  confere("comprovante abre com o tipo certo", vc.status === 200 && vc.headers.get("content-type") === "application/pdf" && Buffer.from(await vc.arrayBuffer()).equals(PDF));
  confere("operador não troca um comprovante que já existe", (await sobe("k5", "image/jpeg", JPEG_BIN, opc)).status === 403);
  const pega = u => fetch(BASE + u, { redirect: "manual" }), lk = (await chama("GET", "/api/comprovante/k5/link", null, opc)).json?.caminho;
  const pagLk = await pega(lk), htmlLk = await pagLk.text();
  confere("link abre a página com o botão de baixar, sem login", pagLk.status === 200 && pagLk.headers.get("cache-control").includes("no-store") && htmlLk.includes('href="?baixar=1"') && !htmlLk.includes("<img"));
  const baixado = await pega(lk + "?baixar=1");
  confere("PDF é baixado como está", /^attachment/.test(baixado.headers.get("content-disposition")) && Buffer.from(await baixado.arrayBuffer()).equals(PDF));
  const aberto = await pega(lk + "?ver=1");
  confere("arquivo do link abre sem login", aberto.status === 200 && aberto.headers.get("cache-control").includes("no-store") && Buffer.from(await aberto.arrayBuffer()).equals(PDF));
  confere("gerar o link exige login", (await chama("GET", "/api/comprovante/k5/link")).status === 401);
  const [, , idL, venceL, assL] = lk.split("/");
  confere("link com assinatura errada é recusado", (await pega(`/comprovante/${idL}/${venceL}/${assL.slice(0, -1)}${assL.endsWith("A") ? "B" : "A"}`)).status === 404 && (await pega(`/comprovante/${idL}/${venceL}/x`)).status === 404 && (await pega(`/comprovante/${idL}/${venceL}/x?baixar=1`)).status === 404);
  confere("link com a validade mudada é recusado", (await pega(`/comprovante/${idL}/${+venceL + 1}/${assL}`)).status === 404);
  confere("link não serve para outro contrato", (await pega(`/comprovante/k6/${venceL}/${assL}`)).status === 404);
  const futuro = String(Date.now() + 1e6);
  confere("link vencido é recusado", confereComprovante("k5", futuro, "x", assinaComprovante("k5", futuro, "x")) && !confereComprovante("k5", "1000", "x", assinaComprovante("k5", "1000", "x")));
  confere("operador não mexe no comprovante pela ficha do contrato", (await chama("PATCH", k5, { comprovante: null }, opc)).status === 403);
  confere("link continua valendo antes da troca", (await pega(lk)).status === 200);
  confere("administrador troca o comprovante", (await sobe("k5", "image/jpeg", JPEG_BIN, adm)).status === 200 && (await docs()).find(d => d.id === "k5").dados.comprovante?.tipo === "image/jpeg");
  confere("trocar o comprovante derruba o link antigo", (await pega(lk)).status === 404 && (await pega(lk + "?baixar=1")).status === 404);
  const semConv = await pega((await chama("GET", "/api/comprovante/k5/link", null, opc)).json.caminho + "?baixar=1");
  confere("foto que não dá para converter baixa no original", semConv.headers.get("content-type") === "image/jpeg" && /^attachment/.test(semConv.headers.get("content-disposition")));
  const FOTO = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDACgcHiMeGSgjISMtKygwPGRBPDc3PHtYXUlkkYCZlo+AjIqgtObDoKrarYqMyP/L2u71////m8H////6/+b9//j/wAALCAAIAAgBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AL1f/9k=", "base64"); // JPG de verdade, 8x8
  await sobe("k5", "image/jpeg", FOTO, adm);
  const lkFoto = (await chama("GET", "/api/comprovante/k5/link", null, opc)).json.caminho, emPdf = await pega(lkFoto + "?baixar=1"), bytesPdf = Buffer.from(await emPdf.arrayBuffer());
  confere("foto aparece na página e baixa em PDF", (await (await pega(lkFoto)).text()).includes('<img src="?ver=1"') && emPdf.headers.get("content-type") === "application/pdf" && /attachment.*\.pdf"/.test(emPdf.headers.get("content-disposition")) && bytesPdf.subarray(0, 5).toString() === "%PDF-" && bytesPdf.includes(FOTO), emPdf.headers.get("content-type"));
  confere("foto estragada não derruba a conversão", fotoEmPdf("image/jpeg", JPEG_BIN.subarray(0, 30)) === null && fotoEmPdf("image/png", Buffer.alloc(10)) === null);
  // pagamento a menor: o que faltou vai para a próxima parcela, com motivo e juros
  const q1 = { n: 1, venc: "2026-02-10", valor: 200, pagamentos: [] }, q2 = { n: 2, venc: "2026-03-10", valor: 200, pagamentos: [] };
  const k4 = "/api/doc/contratos/k4";
  await chama("PUT", k4, { clienteId: "cx", valor: 300, taxa: 10, modalidade: "simples", dataContrato: "2026-01-10", multa: 2, mora: 0.33, parcelas: [q1, q2] }, adm);
  const pagMenor = (motivo, sobe) => ({ parcelas: [
    { ...q1, valor: 150, valorOriginal: 200, quitada: true, pagamentos: [{ data: "2026-02-10", valor: 150, txId: "tm", ...(motivo ? { motivo } : {}), repasse: { valor: 50, juros: 5, reduz: 50, para: 2 } }] },
    { ...q2, valor: 200 + sobe, valorOriginal: 200, acrescimos: [{ de: 1, valor: 50, juros: 5, txId: "tm", motivo }] }] });
  const semMotivo = pagMenor("", 55); semMotivo.parcelas[0].pagamentos[0].juros = 100; semMotivo.parcelas[0].pagamentos[0].capital = 10;
  confere("juros e capital que não somam o pagamento são recusados", (await chama("PATCH", k4, semMotivo, opc)).status === 400);
  confere("operador não aumenta a próxima parcela além do que faltou", (await chama("PATCH", k4, pagMenor("pediu prazo", 80), opc)).status === 403);
  confere("operador não muda o valor da parcela sem pagamento", (await chama("PATCH", k4, { parcelas: [{ ...q1, valor: 100 }, q2] }, opc)).status === 403);
  const capDemais = pagMenor("", 55); Object.assign(capDemais.parcelas[0].pagamentos[0], { juros: 50, capital: 100 }); capDemais.parcelas[1].acrescimos[0].capital = 80;
  confere("capital levado para a próxima parcela não passa do que faltou", (await chama("PATCH", k4, capDemais, opc)).status === 400);
  const comDiv = pagMenor("", 55); Object.assign(comDiv.parcelas[0].pagamentos[0], { juros: 50, capital: 100 }); comDiv.parcelas[1].acrescimos[0].capital = 50;
  const pm = await chama("PATCH", k4, comDiv, opc);
  confere("pagamento a menor sem motivo, com juros e capital escolhidos, leva o que faltou para a próxima parcela", pm.status === 200, JSON.stringify(pm.body));
  confere("operador não estorna o repasse", (await chama("PATCH", k4, { parcelas: [q1, q2] }, opc)).status === 403);
  confere("administrador estorna o repasse", (await chama("PATCH", k4, { parcelas: [q1, q2] }, adm)).status === 200);
  // última parcela paga a menor: o resto vira uma parcela nova, um mês depois, com os juros de mais um mês
  const u1 = { n: 1, venc: "2026-02-10", valor: 1300, pagamentos: [] }, kResto = "/api/doc/contratos/kResto";
  await chama("PUT", kResto, { clienteId: "cx", valor: 1000, taxa: 30, modalidade: "juros", periodicidade: "mensal", dataContrato: "2026-01-10", parcelas: [u1] }, adm);
  const novaP = (valor, extra = {}) => ({ parcelas: [
    { ...u1, valor: 500, valorOriginal: 1300, quitada: true, pagamentos: [{ data: "2026-02-10", valor: 500, juros: 300, capital: 200, txId: "tn", repasse: { valor: 800, juros: 240, reduz: 800, para: 2 } }] },
    { n: 2, venc: "2026-03-10", valor, pagamentos: [], extra: true, acrescimos: [{ de: 1, valor: 800, juros: 240, txId: "tn", capital: 800 }], ...extra }] });
  confere("operador não cria parcela nova com valor a mais", (await chama("PATCH", kResto, novaP(1100), opc)).status === 403);
  confere("operador não cria parcela nova já quitada", (await chama("PATCH", kResto, novaP(1040, { quitada: true }), opc)).status === 403);
  confere("operador não acrescenta parcela solta", (await chama("PATCH", kResto, { parcelas: [u1, { n: 2, venc: "2026-03-10", valor: 50, pagamentos: [], extra: true }] }, opc)).status === 403);
  const nv = await chama("PATCH", kResto, novaP(1040), opc);
  confere("operador cria a parcela nova com o capital que faltou e os juros de mais um mês", nv.status === 200, JSON.stringify(nv.json));
  // quitar antes: a parcela futura sem capital e sem os juros fica paga com R$ 0 e todo o valor em desconto
  const a1 = { n: 1, venc: "2026-02-10", valor: 300, pagamentos: [] }, a2 = { n: 2, venc: "2026-03-10", valor: 1300, pagamentos: [] }, kAnt = "/api/doc/contratos/kAnt";
  await chama("PUT", kAnt, { clienteId: "cx", valor: 1000, taxa: 30, modalidade: "juros", dataContrato: "2026-01-10", parcelas: [a1, a2] }, adm);
  const antes = (g2) => ({ parcelas: [{ ...a1, quitada: true, pagamentos: [{ data: "2026-02-10", valor: 300, juros: 300, capital: 0, txId: "ta1", antecipado: true }] }, { ...a2, quitada: true, pagamentos: [g2] }] });
  confere("pagamento de R$ 0 sem desconto é recusado", (await chama("PATCH", kAnt, antes({ data: "2026-02-10", valor: 0, juros: 0, capital: 0 }), adm)).status === 400);
  confere("operador não quita antes com desconto", (await chama("PATCH", kAnt, antes({ data: "2026-02-10", valor: 1000, juros: 0, capital: 1000, txId: "ta2", desconto: 300 }), opc)).status === 403);
  const qa = await chama("PATCH", kAnt, antes({ data: "2026-02-10", valor: 1000, juros: 0, capital: 1000, txId: "ta2", antecipado: true, desconto: 300, descontoPor: "Adm" }), adm);
  confere("administrador quita antes sem os juros das parcelas futuras", qa.status === 200, JSON.stringify(qa.json));
  const a3 = { n: 3, venc: "2026-04-10", valor: 300, pagamentos: [] };
  await chama("PUT", kAnt, { clienteId: "cx", valor: 1000, taxa: 30, modalidade: "juros", dataContrato: "2026-01-10", parcelas: [a1, a3, a2] }, adm);
  const zero = await chama("PATCH", kAnt, { parcelas: [a1, { ...a3, quitada: true, pagamentos: [{ data: "2026-02-10", valor: 0, juros: 0, capital: 0, antecipado: true, desconto: 300, descontoPor: "Adm" }] }, a2] }, adm);
  confere("juros cheio do desconto negativo é recusado", (await chama("PATCH", kAnt, { parcelas: [a1, { ...a3, quitada: true, pagamentos: [{ data: "2026-02-10", valor: 0, juros: 0, capital: 0, desconto: 300, descontoBase: -1 }] }, a2] }, adm)).status === 400);
  // histórico de contatos
  const ct = { clienteId: "cli1", contratoId: "x", quando: new Date().toISOString(), tipo: "contato", canal: "ligacao", resultado: "atendeu" };
  confere("contato sem resultado é recusado", (await chama("PUT", "/api/doc/contatos/ct0", { ...ct, resultado: undefined }, adm)).status === 400);
  confere("promessa sem data é recusada", (await chama("PUT", "/api/doc/contatos/ct0", { ...ct, resultado: "prometeu" }, adm)).status === 400);
  confere("tipo de contato estranho é recusado", (await chama("PUT", "/api/doc/contatos/ct0", { ...ct, tipo: "xyz" }, adm)).status === 400);
  confere("parcela antecipada só com desconto (R$ 0) é aceita", zero.status === 200, JSON.stringify(zero.json));
  confere("operador não cancela contrato", (await chama("PATCH", k1, { cancelado: true }, opc)).status === 403);
  const baixa = { perda: { em: "2026-02-11", motivo: "sumiu", por: "Adm", capital: 100, criadoEm: "2026-02-11T12:00:00.000Z" } };
  confere("operador não dá baixa como perda", (await chama("PATCH", k1, baixa, opc)).status === 403);
  confere("administrador dá baixa como perda", (await chama("PATCH", k1, baixa, adm)).status === 200);
  confere("operador não tira da lista de sumidos", (await chama("PATCH", k1, { perda: null }, opc)).status === 403);
  confere("operador ainda mexe no resto do contrato sumido", (await chama("PATCH", k1, { obs: "ligar de novo" }, opc)).status === 200);
  const nota = { texto: "achamos um endereço novo", em: "2026-02-20", por: "Op" };
  confere("operador anota e registra a olhada no arquivo morto", (await chama("PATCH", k1, { arquivoNotas: [nota], arquivoVisto: { em: "2026-02-20", por: "Op" } }, opc)).status === 200);
  confere("operador não apaga nem muda anotação", (await chama("PATCH", k1, { arquivoNotas: [] }, opc)).status === 403 && (await chama("PATCH", k1, { arquivoNotas: [{ ...nota, texto: "x" }] }, opc)).status === 403);
  confere("anotação vazia ou sem data é recusada", (await chama("PATCH", k1, { arquivoNotas: [nota, { ...nota, texto: " " }] }, opc)).status === 400 && (await chama("PATCH", k1, { arquivoNotas: [nota, { texto: "a" }] }, adm)).status === 400);
  const adiar = { baixaAviso: { ate: "2026-03-20", em: "2026-02-20", por: "Adm" } };
  confere("só o administrador adia o aviso de baixa", (await chama("PATCH", k1, adiar, opc)).status === 403 && (await chama("PATCH", k1, adiar, adm)).status === 200);
  confere("administrador volta o sumido para inadimplentes", (await chama("PATCH", k1, { perda: null }, adm)).status === 200);
  confere("operador não exclui contrato", (await chama("DELETE", k1, null, opc)).status === 403);
  confere("operador lança no caixa", (await chama("PUT", "/api/doc/transacoes/t9", { tipo: "entrada", valor: 10, data: "2026-02-10", contratoId: "k1", clienteId: "cx" }, opc)).status === 200);
  confere("operador não altera lançamento já gravado", (await chama("PUT", "/api/doc/transacoes/t9", { tipo: "entrada", valor: 9999, data: "2026-02-10", contratoId: "k1", clienteId: "cx" }, opc)).status === 403);

  // formato do que é gravado
  confere("contrato com valor em texto é recusado", (await chama("PUT", "/api/doc/contratos/k3", { ...saldo, valor: "500" }, adm)).status === 400);
  confere("pagamento com data torta é recusado", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, { id: "mx", data: "<img src=x>", valor: 5 }] }, adm)).status === 400);
  confere("lançamento sem valor é recusado", (await chama("PUT", "/api/doc/transacoes/t8", { tipo: "entrada", data: "2026-02-10" }, adm)).status === 400);
  confere("dias de lembrete tortos são recusados", (await chama("PUT", "/api/doc/config/lembretes", { ativo: true, dias: "1,0" }, adm)).status === 400);

  // duas pessoas no mesmo registro
  const v0 = (await docs()).find(d => d.id === "k1").versao;
  const g1 = await chama("PATCH", k1, { obs: "primeira" }, adm, { "If-Match": String(v0) });
  const g2 = await chama("PATCH", k1, { obs: "segunda, baseada na versão antiga" }, adm, { "If-Match": String(v0) });
  confere("quem grava com a versão em dia entra; quem ficou para trás recebe 409", g1.status === 200 && g1.json.versao > v0 && g2.status === 409 && (await docs()).find(d => d.id === "k1").dados.obs === "primeira");

  // lote: tudo ou nada
  const pagamento = valorCaixa => ({ ops: [{ op: "mesclar", col: "contratos", id: "k1", dados: { movimentos: [...saldo.movimentos, m2, m3] } }, { op: "gravar", col: "transacoes", id: "t10", dados: { tipo: "entrada", valor: valorCaixa, data: "2026-02-01", contratoId: "k1", clienteId: "cx" } }] });
  const ruim = await chama("POST", "/api/lote", pagamento(-5), opc), d1 = await docs();
  confere("lote com um item inválido não grava nada", ruim.status === 400 && d1.find(d => d.id === "k1").dados.movimentos.length === 2 && !d1.some(d => d.id === "t10"));
  const bom = await chama("POST", "/api/lote", pagamento(20), opc), d2 = await docs();
  confere("lote válido grava pagamento e caixa juntos", bom.status === 200 && bom.json.versoes.length === 2 && d2.find(d => d.id === "k1").dados.movimentos.length === 3 && d2.find(d => d.id === "t10")?.dados.valor === 20);
  const est = await chama("POST", "/api/lote", { ops: [{ op: "mesclar", col: "contratos", id: "k1", dados: { movimentos: [...saldo.movimentos, m2] } }, { op: "excluir", col: "transacoes", id: "t10" }] }, opc), d3 = await docs();
  confere("operador não estorna por lote", est.status === 403 && d3.find(d => d.id === "k1").dados.movimentos.length === 3 && d3.some(d => d.id === "t10"));
  confere("lote vazio ou torto é recusado", (await chama("POST", "/api/lote", { ops: [] }, adm)).status === 400 && (await chama("POST", "/api/lote", { ops: [{ op: "apagar-tudo", col: "contratos", id: "k1" }] }, adm)).status === 400);

  // pedidos vindos de outro site
  confere("gravação pedida por outro site é recusada", (await chama("PATCH", k1, { obs: "x" }, adm, { Origin: "https://site-malicioso.example" })).status === 403);
  confere("gravação pedida pela própria página passa", (await chama("PATCH", k1, { obs: "ok" }, adm, { Origin: BASE })).status === 200);
  // rotas: o que o operador vê e altera
  await chama("PUT", "/api/doc/contratos/ky", { ...semMov, clienteId: "cy" }, adm);
  const visto = (await chama("GET", "/api/dados", null, opc)).json.docs, cyOp = visto.find(d => d.id === "cy")?.dados || {};
  confere("operador recebe de cliente de outra rota só nome, CPF, rota e situação", cyOp.nome === "CLIENTE DA ROTA 2" && cyOp.rota === "Rota 2" && cyOp.resumo === true && cyOp.situacao === "ativo"
    && Object.keys(cyOp).sort().join() === "cpf,nome,resumo,rota,situacao,status", JSON.stringify(cyOp));
  const antesV = (await chama("GET", "/api/dados", null, adm)).json.versao;
  await chama("PATCH", "/api/doc/contratos/ky", { cancelado: true }, adm);
  const mud = (await chama("GET", "/api/dados?desde=" + antesV, null, opc)).json.docs;
  confere("contrato de outra rota mudou: vem só o resumo novo do cliente", mud.find(d => d.id === "cy")?.dados.situacao === "inativo" && !mud.some(d => d.id === "ky" && !d.excluido), JSON.stringify(mud.map(d => [d.id, d.dados?.situacao, d.excluido])));
  await chama("PATCH", "/api/doc/contratos/ky", { cancelado: false }, adm);
  confere("operador não abre a foto de cliente de outra rota", (await fetch(BASE + "/api/foto/cy", { headers: { Cookie: opc } })).status === 404);
  await chama("PUT", "/api/doc/clientes/py", { ...ficha(), nome: "PRE DA ROTA 2", status: "pre", rota: "Rota 2" }, adm);
  confere("operador não recebe pré-cadastro de outra rota", !(await chama("GET", "/api/dados", null, opc)).json.docs.some(d => d.id === "py"));
  confere("CPF repetido é recusado e diz o cliente e a rota", await (async () => { const r = await chama("PUT", "/api/doc/clientes/cdup", { ...ficha(), cpf: "123.456.789-09", nome: "OUTRO NOME TESTE" }, opc); return r.status === 409 && String(r.json?.erro).includes("CLIENTE DA ROTA 2 (Rota 2)"); })());
  confere("CPF repetido também é recusado para o administrador e ao trocar o CPF", (await chama("PUT", "/api/doc/clientes/cdup", { ...ficha(), cpf: "111.444.777-35", nome: "OUTRO NOME TESTE" }, adm)).status === 409
    && (await chama("PATCH", "/api/doc/clientes/cx", { cpf: "123.456.789-09" }, adm)).status === 409);
  confere("salvar a própria ficha sem mudar o CPF passa", (await chama("PATCH", "/api/doc/clientes/cx", { telefone: "(27) 92222-3333" }, adm)).status === 200);
  confere("operador não recebe contratos de outra rota e recebe os da sua", !visto.some(d => d.id === "ky") && visto.some(d => d.id === "k1") && visto.find(d => d.id === "cx")?.dados.cpf === "111.444.777-35");
  const parcial = (await chama("GET", "/api/dados?desde=1", null, opc)).json.docs;
  confere("na busca por mudanças, o que é de outra rota também não vem", !parcial.some(d => d.id === "ky" && !d.excluido));
  confere("operador não altera cliente nem contrato de outra rota", (await chama("PATCH", "/api/doc/clientes/cy", { telefone: "x" }, opc)).status === 403
    && (await chama("PATCH", "/api/doc/contratos/ky", { obs: "x" }, opc)).status === 403 && (await chama("PUT", "/api/doc/contratos/kz", { ...semMov, clienteId: "cy" }, opc)).status === 403);
  await sobe("ky", "application/pdf", PDF, adm);
  confere("operador não gera link de contrato de outra rota", (await chama("GET", "/api/comprovante/ky/link", null, opc)).status === 404);
  confere("operador não abre comprovante de contrato de outra rota", (await fetch(BASE + "/api/comprovante/ky", { headers: { Cookie: opc } })).status === 404 && (await sobe("ky", "application/pdf", PDF, opc)).status === 404);
  confere("operador não muda a rota de um cliente", (await chama("PATCH", "/api/doc/clientes/cx", { rota: "Rota 2" }, opc)).status === 403);
  await chama("PUT", "/api/doc/clientes/cn", { ...ficha(), nome: "NOVO DO OPERADOR", status: "ativo", rota: "Rota 2" }, opc);
  confere("cliente criado pelo operador cai na rota dele", (await docs()).find(d => d.id === "cn")?.dados.rota === "Rota 1");
  // link de pré-cadastro copiado pelo operador (?f=rota dele): o pré-cadastro já cai na rota
  const op2 = await chama("POST", "/api/usuarios", { nome: "Operador Norte", email: "norte@teste.local", senha: senhaNova(), papel: "operador", rota: "Rota Norte" }, adm);
  const viaLink = async (nome, franquia, ip) => { await chama("POST", "/api/publico/precadastro", { ...pre, nome, franquia }, null, { "x-teste-ip": ip }); return (await docs()).find(d => d.dados.nome === nome)?.dados; };
  confere("link com a rota (maiúsculas à parte) cai na rota", (await viaLink("PELO LINK UM", "rota 1", "10.0.0.1"))?.rota === "Rota 1");
  confere("link com a rota de um operador, fora da lista de Configurações, cai na rota", op2.status === 200 && (await viaLink("PELO LINK NORTE", "Rota Norte", "10.0.0.2"))?.rota === "Rota Norte", JSON.stringify(op2.json));
  confere("link com rota desconhecida fica sem rota", (await viaLink("PELO LINK X", "Rota X", "10.0.0.3"))?.rota === "");
  await chama("PUT", "/api/doc/config/geral", { nome: "Teste", rotas: "Rota 1, Rota 2", operadorRecebe: false }, adm);
  confere("sem liberação, operador não dá baixa", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, m3, { id: "m4", data: "2026-02-05", valor: 5 }] }, opc)).status === 403
    && (await chama("PUT", "/api/doc/transacoes/t11", { tipo: "entrada", valor: 5, data: "2026-02-05", contratoId: "k1", clienteId: "cx" }, opc)).status === 403);
  confere("operador não lança saída no caixa", (await chama("PUT", "/api/doc/transacoes/t12", { tipo: "saida", valor: 5, data: "2026-02-05", contratoId: "k1", clienteId: "cx" }, opc)).status === 403);
  confere("administrador continua dando baixa", (await chama("PATCH", k1, { movimentos: [...saldo.movimentos, m2, m3, { id: "m4", data: "2026-02-05", valor: 5 }] }, adm)).status === 200);
  await chama("PUT", "/api/doc/clientes/p1", { ...ficha(), nome: "Pré Teste", status: "pre" }, opc);
  confere("operador marca cliente como avisado (lembrete manual)", (await chama("PUT", "/api/doc/avisos/k1_saldo_2026-11-03_1", { quando: new Date().toISOString(), por: "Operador Teste", contratoId: "k1", clienteId: "cx" }, opc)).status === 200);
  confere("operador recusa (exclui) pré-cadastro", (await chama("DELETE", "/api/doc/clientes/p1", null, opc)).status === 200);
  confere("administrador exclui contrato", (await chama("DELETE", "/api/doc/contratos/k1", null, adm)).status === 200);

  // auditoria
  const aud = (await chama("GET", "/api/auditoria", null, adm)).json || [];
  const alt = aud.find(x => x.acao === "alterar" && x.doc_id === "k1" && /Operador Teste/.test(x.usuario) && x.antes?.movimentos?.length === 1);
  confere("auditoria registra alteração com quem fez", !!alt);
  confere("auditoria guarda só o que mudou", !!alt && Object.keys(alt.depois).join() === "movimentos");
  confere("auditoria registra exclusão com o documento antigo", aud.some(x => x.acao === "excluir" && x.doc_id === "k1" && x.antes?.valor === 500));
  confere("auditoria registra login recusado e troca de senha", aud.some(x => x.acao === "login_falhou") && aud.some(x => x.acao === "trocou_senha"));
  confere("auditoria registra pré-cadastro público", aud.some(x => x.acao === "precadastro_publico"));
  confere("auditoria não guarda senha", !JSON.stringify(aud).includes(novaOp) && !JSON.stringify(aud).includes(op.senha));
  confere("filtro da auditoria por registro", ((await chama("GET", "/api/auditoria?colecao=contratos", null, adm)).json || []).every(x => x.colecao === "contratos"));
  confere("operador não vê a auditoria", (await chama("GET", "/api/auditoria", null, opc)).status === 403);

  // cópia de segurança
  const bk = await chama("GET", "/api/backup", null, adm);
  confere("cópia de segurança baixa como arquivo com os dados", bk.status === 200 && /attachment/.test(bk.h.get("content-disposition") || "") && !!bk.json?.colecoes?.clientes);
  confere("operador não baixa cópia", (await chama("GET", "/api/backup", null, opc)).status === 403);

  // senha redefinida pelo administrador
  await chama("PATCH", `/api/usuarios/${novo.json.id}`, { senha: "provisoria123" }, adm);
  confere("senha redefinida derruba o login aberto do operador", (await chama("GET", "/api/eu", null, opc)).status === 401);
  const opc2 = await entra(op.email, "provisoria123");
  confere("senha provisória obriga nova troca", (await chama("GET", "/api/eu", null, opc2)).json?.trocarSenha === true);
  const eu = (await chama("GET", "/api/eu", null, adm)).json;
  confere("administrador não desativa a si mesmo", (await chama("PATCH", `/api/usuarios/${eu.id}`, { ativo: false }, adm)).status === 400);
  await chama("PATCH", `/api/usuarios/${novo.json.id}`, { ativo: false }, adm);
  confere("operador desativado perde o acesso na hora", (await chama("GET", "/api/eu", null, opc2)).status === 401);
  confere("cookie adulterado não entra", (await chama("GET", "/api/eu", null, adm.replace(/.$/, c => (c === "A" ? "B" : "A")))).status === 401);

  let ultimo;
  for (let i = 0; i < 11; i++) ultimo = await chama("POST", "/api/login", { email: "ninguem@teste.local", senha: "x" });
  confere("limite de tentativas de login", ultimo.status === 429);

  // administrador edita outro usuário: nome, e-mail, papel e rota
  const ed = await chama("PATCH", `/api/usuarios/${novo.json.id}`, { nome: "Operador Renomeado", email: "op2@teste.local", rota: "Rota 2" }, adm);
  const lista = (await chama("GET", "/api/usuarios", null, adm)).json || [], opEd = lista.find(u => u.id === novo.json.id) || {};
  confere("administrador muda nome, e-mail e rota de outro usuário", ed.status === 200 && opEd.nome === "Operador Renomeado" && opEd.email === "op2@teste.local" && opEd.rota === "Rota 2", JSON.stringify(opEd));
  const euAdm = (await chama("GET", "/api/eu", null, adm)).json;
  const rAdm = await chama("PATCH", `/api/usuarios/${euAdm.id}`, { rota: "Rota 1" }, adm);
  confere("administrador também pode ter rota", rAdm.status === 200 && (await chama("GET", "/api/eu", null, adm)).json.rota === "Rota 1");
  confere("administrador com rota continua vendo as outras rotas", (await docs()).some(d => d.id === "cy" && d.dados.cpf));
  await chama("PATCH", `/api/usuarios/${euAdm.id}`, { rota: "" }, adm);
  // metas do operador no cadastro (em branco = sem meta)
  const mt = await chama("PATCH", `/api/usuarios/${novo.json.id}`, { metaVendas: "5000", metaReceb: "" }, adm);
  const opMt = ((await chama("GET", "/api/usuarios", null, adm)).json || []).find(u => u.id === novo.json.id) || {};
  confere("administrador define a meta do operador e deixa outra em branco", mt.status === 200 && opMt.meta_vendas === 5000 && opMt.meta_receb === null, JSON.stringify(opMt));
  confere("meta inválida é recusada", (await chama("PATCH", `/api/usuarios/${novo.json.id}`, { metaVendas: "-3" }, adm)).status === 400);
  confere("e-mail de outro usuário não pode ser repetido", (await chama("PATCH", `/api/usuarios/${novo.json.id}`, { email: ADMIN.email }, adm)).status === 409);
  confere("lista de rotas para o administrador", JSON.stringify((await chama("GET", "/api/rotas", null, adm)).json) === JSON.stringify(["Rota 1", "Rota 2"]));
  confere("operador não lista rotas nem edita usuários", (await chama("GET", "/api/rotas", null, opc)).status !== 200);

  // recuperação de senha
  await chama("PATCH", `/api/usuarios/${novo.json.id}`, { ativo: true }, adm);
  const pNada = await chama("POST", "/api/esqueci", { email: "nao-existe@teste.local" }), pOp = await chama("POST", "/api/esqueci", { email: "op2@teste.local" });
  confere("pedido de nova senha responde igual para e-mail que existe e que não existe", pNada.status === 200 && pOp.status === 200 && pNada.json.mensagem === pOp.json.mensagem);
  await new Promise(r => setTimeout(r, 300));
  const emails = fs.existsSync(EMAILS) ? fs.readFileSync(EMAILS, "utf8").trim().split("\n").map(l => JSON.parse(l)) : [];
  const msg = emails.find(m => (m.to?.[0]?.address || m.envelope?.to?.[0]) === "op2@teste.local");
  const token = (msg?.text || "").match(/\/redefinir\?t=([A-Za-z0-9_-]+)/)?.[1];
  confere("o e-mail sai só para quem existe e leva o link", emails.length === 1 && !!token, JSON.stringify(emails.map(m => m.to)));
  confere("administrador vê que a pessoa pediu nova senha", !!((await chama("GET", "/api/usuarios", null, adm)).json.find(u => u.id === novo.json.id)?.pedido_senha));
  confere("link falso não troca a senha", (await chama("POST", "/api/redefinir", { token: "x".repeat(43), nova: "qualquer-1234" })).status === 400);
  const nova3 = senhaNova(), red = await chama("POST", "/api/redefinir", { token, nova: nova3 });
  confere("link do e-mail troca a senha", red.status === 200 && !!(await entra("op2@teste.local", nova3)));
  confere("o mesmo link não serve duas vezes", (await chama("POST", "/api/redefinir", { token, nova: senhaNova() })).status === 400);
  confere("depois de trocar, o pedido sai da lista do administrador", !(await chama("GET", "/api/usuarios", null, adm)).json.find(u => u.id === novo.json.id)?.pedido_senha);
  fs.rmSync(EMAILS, { force: true });
  let n = 0;
  while (n < 45 && (ultimo = await chama("POST", "/api/login", { email: `mais${n}@teste.local`, senha: "x" })).status === 401) n++;
  confere("limite por aparelho, mesmo trocando de e-mail a cada tentativa", ultimo.status === 429 && n < 40, `parou em ${n} com ${ultimo.status}`);

  // senhas: o formato antigo continua valendo e é marcado para regravar
  process.env.SESSION_SECRET ||= "segredo-so-para-o-teste";
  const { hashSenha, confereSenha, hashFraco } = await import("../auth.js");
  const sal = crypto.randomBytes(16), antigo = `scrypt$${sal.toString("hex")}$${crypto.scryptSync("senha-antiga-1", sal, 32).toString("hex")}`, atual = await hashSenha("senha-nova-1");
  confere("hash no formato antigo ainda confere e pede regravação", (await confereSenha("senha-antiga-1", antigo)) && !(await confereSenha("errada", antigo)) && hashFraco(antigo));
  confere("hash novo confere, recusa senha errada e não pede regravação", (await confereSenha("senha-nova-1", atual)) && !(await confereSenha("senha-nova-2", atual)) && !hashFraco(atual));
  confere("hash corrompido não derruba o servidor", (await confereSenha("x", "scrypt$32768$zz$abcd")) === false && (await confereSenha("x", "lixo")) === false);
} catch (e) {
  falhas++; console.log("ERRO", e.message);
} finally {
  srv.kill();
}
console.log(falhas ? `\n${falhas} teste(s) falharam` : "\nTodos os testes passaram");
process.exit(falhas ? 1 : 0);
