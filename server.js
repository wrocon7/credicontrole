// CrediControle em servidor próprio: login por usuário, a mesma tela da versão do claude.ai (ligada à API por
// public/assets/web.js), um formulário público de pré-cadastro, auditoria de tudo o que muda e cópia de segurança.
import express from "express";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as db from "./db.js";
import * as lembretes from "./lembretes.js";
import * as gw from "./whatsgw.js";
import { hojeBR, calculadora } from "./calculo.js";
import { proibido, invalido, faltamNoCliente, termos, controlaSimulacao } from "./regras.js";
import { enviar, emailConfigurado } from "./email.js";
import { fotoEmPdf } from "./pdf.js";
import { hashSenha, confereSenha, hashFraco, HASH_FALSO, SENHA_MAX, criarToken, lerToken, lerCookies, limitador, cpfValido, DURACAO_SESSAO, assinaComprovante, confereComprovante, assinaAceite, confereAceite } from "./auth.js";

const raiz = path.dirname(fileURLToPath(import.meta.url));
const PORTA = +process.env.PORT || 3300;
const PRODUCAO = process.env.NODE_ENV === "production";
const AVISO_PADRAO = "Os dados informados serão usados apenas para analisar o seu pedido de crédito e entrar em contato com você. Você pode pedir a correção ou a exclusão dos seus dados a qualquer momento.";

const ler = nome => readFileSync(path.join(raiz, "public", nome), "utf8");
const PAGINAS = {
  comprovante: ler("comprovante.html"), aceite: ler("aceite.html"),
  index: `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"></head><body><script src="/assets/web.js"></script>\n${readFileSync(path.join(raiz, "app", "credicontrole.html"), "utf8")}\n</body></html>`,
  login: ler("login.html"), cadastro: ler("cadastro.html"), usuarios: ler("usuarios.html"),
  auditoria: ler("auditoria.html"), "trocar-senha": ler("trocar-senha.html"), lembretes: ler("lembretes.html"),
  esqueci: ler("esqueci.html"), redefinir: ler("redefinir.html"),
};

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY || "") ? +process.env.TRUST_PROXY : 1);

// IP de quem acessa, usado nos limites de tentativas e na auditoria. Na Render o pedido passa pela Cloudflare e por
// um proxy interno, e req.ip seria o endereço 10.x desse proxy, igual para todo mundo. Lá o IP verdadeiro vem no
// cabeçalho que a Cloudflare preenche e que o visitante não consegue forjar. Em outro servidor esse cabeçalho não é
// confiável: vale req.ip (ajuste TRUST_PROXY ao número de proxies na frente) ou defina IP_HEADER.
const CABECALHO_IP = (process.env.IP_HEADER ?? (process.env.RENDER ? "cf-connecting-ip" : "")).toLowerCase();
app.use((req, res, next) => {
  const h = CABECALHO_IP ? String(req.headers[CABECALHO_IP] || "").trim() : "";
  req.ipCliente = net.isIP(h) ? h : req.ip;
  next();
});

// Pedidos que alteram algo só são aceitos vindos das páginas deste próprio servidor (proteção contra CSRF, além do
// cookie SameSite). Chamadas sem navegador, como a tarefa agendada, não mandam Origin e passam.
app.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origem = req.headers.origin;
  let outroSite = req.headers["sec-fetch-site"] === "cross-site";
  if (origem) { try { outroSite ||= new URL(origem).host !== req.get("host"); } catch { outroSite = true; } }
  if (outroSite) return res.status(403).json({ erro: "Origem não permitida." });
  next();
});

// Cabeçalhos de segurança. Scripts só do próprio servidor ou com o nonce desta resposta; dados só para cá
// (e para o ViaCEP e a BrasilAPI, que preenchem o endereço pelo CEP no pré-cadastro).
const csp = nonce => [
  "default-src 'self'", `script-src 'self' 'nonce-${nonce}'`, "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src https://fonts.gstatic.com", "img-src 'self' data:", "connect-src 'self' https://viacep.com.br https://brasilapi.com.br",
  "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join("; ");
app.use((req, res, next) => {
  res.locals.nonce = crypto.randomBytes(16).toString("base64");
  res.set({
    "Content-Security-Policy": csp(res.locals.nonce), "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY", "Permissions-Policy": `camera=${req.path === "/cadastro" ? "(self)" : "()"}, microphone=(), geolocation=()`,
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Resource-Policy": "same-origin",
  });
  if (PRODUCAO) res.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.path.startsWith("/api/")) res.set("Cache-Control", "no-store");
  if (req.path !== "/cadastro") res.set("X-Robots-Tag", "noindex"); // só o formulário público pode aparecer em buscadores
  next();
});
app.use(express.json({ limit: "500kb" }));

const assincrono = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
// As páginas levam o nonce desta resposta, então nunca são guardadas pelo navegador.
// Instalar na Tela de Início: abre em tela cheia, sem a barra do navegador. O pré-cadastro público fica de fora.
const APP_HEAD = '<link rel="manifest" href="/assets/manifest.webmanifest"><link rel="apple-touch-icon" href="/assets/icone-180.png">'
  + '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">'
  + '<meta name="apple-mobile-web-app-title" content="CrediControle"><meta name="theme-color" content="#1f7a52">';
const pagina = (res, nome) => res.set("Cache-Control", "no-store").type("html").send((nome === "cadastro" ? PAGINAS[nome] : PAGINAS[nome].replace("</head>", APP_HEAD + "</head>")).replace(/<script(?=[\s>])/g, `<script nonce="${res.locals.nonce}"`));
const cookieSessao = (res, u) => res.cookie("cc_sessao", criarToken(u), { httpOnly: true, sameSite: "lax", secure: PRODUCAO, maxAge: DURACAO_SESSAO, path: "/" });
const audita = (req, dados) => db.auditar({ usuario: req.u, ip: req.ipCliente, ...dados }).catch(e => console.error("auditoria:", e));

async function usuarioDe(req) {
  const t = lerToken(lerCookies(req).cc_sessao);
  if (!t) return null;
  const u = await db.usuarios.porId(t.id);
  return u && u.ativo && u.sessao_versao === t.versao ? u : null;
}
// papel "admin" exige administrador; `livre` deixa passar quem ainda precisa trocar a senha
const exige = (papel, livre = false) => assincrono(async (req, res, next) => {
  const u = await usuarioDe(req);
  if (!u) return res.status(401).json({ erro: "Faça login." });
  if (u.trocar_senha && !livre) return res.status(403).json({ erro: "Troque a sua senha para continuar.", trocarSenha: true });
  if (papel === "admin" && u.papel !== "admin") return res.status(403).json({ erro: "Só administradores." });
  req.u = u;
  next();
});

/* ---------- páginas ---------- */
const paginaLogada = (nome, soAdmin = false) => assincrono(async (req, res) => {
  const u = await usuarioDe(req);
  if (!u) return res.redirect("/login");
  if (u.trocar_senha && nome !== "trocar-senha") return res.redirect("/trocar-senha");
  if (soAdmin && u.papel !== "admin") return res.redirect("/");
  pagina(res, nome);
});
app.get("/", paginaLogada("index"));
app.get("/trocar-senha", paginaLogada("trocar-senha"));
app.get("/usuarios", paginaLogada("usuarios", true));
app.get("/auditoria", paginaLogada("auditoria", true));
app.get("/lembretes", paginaLogada("lembretes", true));
app.get("/login", (req, res) => pagina(res, "login"));
app.get("/cadastro", (req, res) => pagina(res, "cadastro"));
app.get("/esqueci", (req, res) => pagina(res, "esqueci"));
app.get("/redefinir", (req, res) => pagina(res, "redefinir"));
app.use("/assets", express.static(path.join(raiz, "public", "assets"), { maxAge: PRODUCAO ? "1h" : 0 }));
app.get("/saude", (req, res) => res.json({ ok: true }));
app.get("/favicon.ico", (req, res) => res.status(204).end());

/* ---------- login e senha ---------- */
// Dois limites a cada 15 minutos: 10 tentativas por aparelho + e-mail e 40 por aparelho (contra quem troca de e-mail
// a cada tentativa, o que também encheria a auditoria).
const tentativas = limitador(10, 15 * 60e3), tentativasIp = limitador(40, 15 * 60e3);
const senhaValida = s => s.length >= 8 && s.length <= SENHA_MAX;
const ERRO_SENHA = `A senha precisa ter de 8 a ${SENHA_MAX} caracteres.`;
app.post("/api/login", assincrono(async (req, res) => {
  const email = String(req.body?.email || "").trim().slice(0, 200), senha = String(req.body?.senha || "");
  if (!tentativasIp(req.ipCliente) || !tentativas(req.ipCliente + "|" + email.toLowerCase())) return res.status(429).json({ erro: "Muitas tentativas. Espere 15 minutos." });
  const u = email ? await db.usuarios.porEmail(email) : null;
  // confere sempre, mesmo sem usuário: a resposta leva o mesmo tempo e não revela quais e-mails existem
  const confere = await confereSenha(senha, u ? u.senha : HASH_FALSO);
  if (!u || !u.ativo || !confere) {
    audita(req, { acao: "login_falhou", depois: { email: email.slice(0, 120) } });
    return res.status(401).json({ erro: "E-mail ou senha incorretos." });
  }
  if (hashFraco(u.senha)) await db.usuarios.alterar(u.id, { senha: await hashSenha(senha) }); // regrava com o custo atual
  cookieSessao(res, u);
  req.u = u; audita(req, { acao: "login" });
  res.json({ ok: true, trocarSenha: u.trocar_senha });
}));
app.post("/api/logout", (req, res) => { res.clearCookie("cc_sessao", { path: "/" }); res.json({ ok: true }); });

// Recuperação de senha. A resposta é sempre a mesma, exista o e-mail ou não. Com e-mail configurado (SMTP_* e APP_URL),
// a pessoa recebe um link que vale 30 minutos; sem isso, o pedido aparece para o administrador em Usuários.
const pedidosSenha = limitador(5, 15 * 60e3), redefinicoes = limitador(10, 15 * 60e3);
const hashToken = t => crypto.createHash("sha256").update(String(t)).digest("hex");
const linkPorEmail = () => emailConfigurado() && !!process.env.APP_URL;
app.post("/api/esqueci", assincrono(async (req, res) => {
  const email = String(req.body?.email || "").trim().slice(0, 200);
  if (!pedidosSenha(req.ipCliente)) return res.status(429).json({ erro: "Muitos pedidos. Espere 15 minutos." });
  const u = email ? await db.usuarios.porEmail(email) : null;
  if (u && u.ativo) {
    const token = crypto.randomBytes(32).toString("base64url");
    await db.usuarios.alterar(u.id, { reset_hash: hashToken(token), reset_expira: new Date(Date.now() + 30 * 60e3).toISOString(), pedido_senha: new Date().toISOString() });
    if (linkPorEmail()) {
      const link = `${process.env.APP_URL.replace(/\/+$/, "")}/redefinir?t=${token}`;
      enviar({ para: u.email, assunto: "Nova senha do CrediControle",
        texto: `Olá, ${u.nome}.\n\nPara criar uma nova senha, abra o link abaixo em até 30 minutos:\n${link}\n\nSe não foi você que pediu, ignore este e-mail: a senha atual continua valendo.` })
        .catch(e => console.error("e-mail de recuperação:", e.message)); // não espera: o tempo de resposta não pode revelar se o e-mail existe
    }
    req.u = u;
  }
  audita(req, { acao: "pediu_nova_senha", depois: { email: email.slice(0, 120), existe: !!(u && u.ativo) } });
  res.json({ ok: true, mensagem: linkPorEmail()
    ? "Se o e-mail estiver cadastrado, enviamos um link para criar uma nova senha. Ele vale por 30 minutos. Confira também a caixa de spam."
    : "Se o e-mail estiver cadastrado, o administrador foi avisado e vai definir uma senha provisória para você." });
}));
app.post("/api/redefinir", assincrono(async (req, res) => {
  const token = String(req.body?.token || ""), nova = String(req.body?.nova || "");
  if (!redefinicoes(req.ipCliente)) return res.status(429).json({ erro: "Muitas tentativas. Espere 15 minutos." });
  const u = token.length >= 20 ? await db.usuarios.porResetHash(hashToken(token)) : null;
  if (!u || !u.ativo) return res.status(400).json({ erro: "Este link não vale mais. Peça um novo em “Esqueci minha senha”." });
  if (!senhaValida(nova)) return res.status(400).json({ erro: ERRO_SENHA });
  await db.usuarios.alterar(u.id, { senha: await hashSenha(nova), trocar_senha: false, reset_hash: null, reset_expira: null, pedido_senha: null }, true);
  req.u = u; audita(req, { acao: "redefiniu_senha" });
  res.json({ ok: true });
}));
app.get("/api/eu", exige(null, true), (req, res) => res.json({ id: req.u.id, nome: req.u.nome, email: req.u.email, papel: req.u.papel, rota: req.u.rota || "", trocarSenha: req.u.trocar_senha }));
const trocas = limitador(10, 15 * 60e3);
app.post("/api/minha-senha", exige(null, true), assincrono(async (req, res) => {
  const atual = String(req.body?.atual || ""), nova = String(req.body?.nova || "");
  if (!trocas(String(req.u.id))) return res.status(429).json({ erro: "Muitas tentativas. Espere 15 minutos." });
  if (!(await confereSenha(atual, req.u.senha))) return res.status(400).json({ erro: "A senha atual está errada." });
  if (!senhaValida(nova)) return res.status(400).json({ erro: ERRO_SENHA });
  if (nova === atual) return res.status(400).json({ erro: "A nova senha precisa ser diferente da atual." });
  await db.usuarios.alterar(req.u.id, { senha: await hashSenha(nova), trocar_senha: false }, true);
  cookieSessao(res, await db.usuarios.porId(req.u.id)); // este aparelho continua logado; os outros caem
  audita(req, { acao: "trocou_senha" });
  res.json({ ok: true });
}));

/* ---------- dados da carteira ---------- */
// O operador recebe o que é da própria rota. Das outras rotas, só a ficha dos clientes (para consulta, sem poder
// alterar); pré-cadastros, contratos, pagamentos e caixa das outras rotas não saem do servidor.
// Situação de um cliente pelos contratos dele (para a lista Clientes geral): sumido, ativo (contrato em aberto,
// inclusive aguardando Pix; simulação não conta), inativo (nenhum em aberto) ou bloqueado (no cadastro).
function situacaoCliente(cliente, contratos, k, hoje) {
  if (cliente.status === "bloqueado") return "bloqueado";
  const aberto = c => !c.cancelado && !c.simulacao && !(c.modalidade === "saldo" ? (c.movimentos || []).length && k.extrato(c, hoje).quitado : (c.parcelas || []).length && c.parcelas.every(k.quitadaP));
  const abertos = contratos.filter(aberto);
  return abertos.some(c => c.perda) ? "sumido" : abertos.length ? "ativo" : "inativo";
}
// O operador recebe tudo da própria rota. Das outras, só o resumo de cada cliente aprovado (nome, CPF, rota e
// situação), para a lista Clientes geral e o aviso de CPF; nada de contratos, caixa, ficha ou foto.
async function visaoDoOperador(u, lista, completa) {
  const rotas = await db.rotasDosClientes(), minha = id => !!u.rota && rotas.get(id) === u.rota;
  const some = d => (completa ? null : { colecao: d.colecao, id: d.id, dados: {}, excluido: true, versao: d.versao });
  const out = lista.map(d => {
    if (d.excluido || d.colecao === "config") return d;
    if (d.colecao === "clientes") return minha(d.id) ? d : d.dados.status !== "pre" ? { ...d, resumir: true } : some(d);
    return d.dados.clienteId && minha(d.dados.clienteId) ? d : some(d);
  }).filter(Boolean);
  // contrato de outra rota que mudou: manda de novo o resumo do cliente dele (a situação pode ter mudado)
  const jaVem = new Set(out.filter(d => d.resumir).map(d => d.id));
  const outros = [...new Set(lista.filter(d => d.colecao === "contratos" && !minha(d.dados?.clienteId) && d.dados?.clienteId && !jaVem.has(d.dados.clienteId)).map(d => d.dados.clienteId))];
  for (const id of outros) { const dc = await db.lerDoc("clientes", id); if (dc && !dc.excluido && dc.dados.status !== "pre") out.push({ colecao: "clientes", id, dados: dc.dados, versao: dc.versao, excluido: false, resumir: true }); }
  const ids = out.filter(d => d.resumir).map(d => d.id);
  if (!ids.length) return out;
  const g = (await db.ler("config", "geral")) || {}, hoje = hojeBR(), k = calculadora(g, hoje), porCli = new Map();
  for (const c of await db.contratosDosClientes(ids)) porCli.set(c.clienteId, [...(porCli.get(c.clienteId) || []), c]);
  return out.map(d => {
    if (!d.resumir) return d;
    const x = d.dados;
    return { colecao: d.colecao, id: d.id, versao: d.versao, excluido: false,
      dados: { nome: x.nome || "", cpf: x.cpf || "", rota: x.rota || "", status: x.status === "bloqueado" ? "bloqueado" : "ativo", resumo: true, situacao: situacaoCliente(x, porCli.get(d.id) || [], k, hoje) } };
  });
}
app.get("/api/dados", exige(), assincrono(async (req, res) => {
  const desde = Math.max(0, +req.query.desde || 0), r = await db.listar(desde);
  if (req.u.papel !== "admin") r.docs = await visaoDoOperador(req.u, r.docs, desde === 0);
  res.json(r);
}));
const opcoesDe = async u => {
  if (u.papel === "admin") return {};
  const g = (await db.ler("config", "geral")) || {};
  return { operadorRecebe: !!g.operadorRecebe, moraPadrao: +(g.mora ?? 0.33), hoje: hojeBR() }; // 0,33: o mesmo padrão da tela
};

// Limites do operador que dependem de outros registros: só mexe em cliente da própria rota, e o contrato que ele
// lança nasce como simulação: aprovada, fica pendente até o administrador confirmar o Pix. Devolve o motivo da recusa, ou null.
async function limitesDoOperador(q, u, op, col, antes, novo) {
  if (u.papel === "admin" || col === "config") return null;
  if (!u.rota) return "Seu usuário ainda não tem rota. Peça ao administrador.";
  if (col === "clientes") {
    if (antes && (antes.rota || "") !== u.rota) return "Este cliente é de outra rota.";
    if (antes && novo && (novo.rota || "") !== u.rota) return "Só o administrador muda a rota de um cliente.";
    if (!antes && novo) novo.rota = u.rota;
    return null;
  }
  const cliente = (novo || antes)?.clienteId;
  if (!cliente) return "Só o administrador faz lançamentos sem cliente.";
  if (((await db.lerDoc("clientes", cliente, q))?.dados.rota || "") !== u.rota) return "Este cliente é de outra rota.";
  if (col === "contratos" && !antes && novo) { novo.simulacao = novo.pendente = true; novo.lancadoPor = u.nome; }
  return null;
}

// Guarda só os campos que mudaram.
function diferenca(antes, depois) {
  const a = {}, d = {};
  for (const k of new Set([...Object.keys(antes || {}), ...Object.keys(depois || {})])) {
    if (JSON.stringify(antes?.[k]) !== JSON.stringify(depois?.[k])) { a[k] = antes?.[k] ?? null; d[k] = depois?.[k] ?? null; }
  }
  return Object.keys(d).length ? { antes: a, depois: d } : null;
}
// Duas pessoas no mesmo registro: a tela manda no cabeçalho If-Match a versão em que se baseou, e o servidor só grava
// se o registro ainda estiver na versão que acabou de ler. Quem chega depois recebe 409 e refaz com os dados novos,
// em vez de apagar sem saber o que a outra pessoa lançou (um pagamento, por exemplo).
const CONFLITO = "Outra pessoa alterou este registro agora há pouco. Atualizei a tela: confira e tente de novo.";
const recusa = (status, erro) => Object.assign(new Error(erro), { status, erro });
const OPERACOES = ["gravar", "mesclar", "excluir"];

// Uma gravação, dentro da transação `q`: confere versão, permissão e formato, e grava. Lança `recusa` se não puder.
async function aplica(q, u, { op, col, id, dados, base }, opc = {}) {
  if (!OPERACOES.includes(op) || !db.COLECOES.has(col) || !/^[A-Za-z0-9_.-]{1,120}$/.test(id)) throw recusa(400, "Documento inválido.");
  if (op !== "excluir" && (!dados || typeof dados !== "object" || Array.isArray(dados))) throw recusa(400, "Dados inválidos.");
  const atual = await db.lerDoc(col, id, q), antes = atual?.dados ?? null;
  if (base && atual?.versao !== base) throw recusa(409, CONFLITO);
  if (op === "mesclar" && !antes) throw recusa(404, "Documento não encontrado.");
  const novo = op === "excluir" ? null : op === "mesclar" ? { ...antes, ...dados } : dados;
  const limite = await limitesDoOperador(q, u, op, col, antes, novo);
  if (!limite && novo && col === "contratos") controlaSimulacao(u, antes, novo);
  const motivo = limite || proibido(u, op, col, antes, novo, opc);
  if (motivo) throw recusa(403, motivo);
  if (novo && (col === "contratos" || col === "transacoes")) {
    if (!antes) Object.assign(novo, { criadoPor: u.id, criadoPorNome: u.nome });
    else if (antes.criadoPor !== undefined) Object.assign(novo, { criadoPor: antes.criadoPor, criadoPorNome: antes.criadoPorNome });
    else { delete novo.criadoPor; delete novo.criadoPorNome; }
  }
  const problema = novo && invalido(col, id, novo);
  if (problema) throw recusa(400, problema);
  if (col === "clientes" && !antes && novo) { const f = faltamNoCliente(novo); if (f.length) throw recusa(400, `Preencha: ${f.join(", ")}.`); }
  // o mesmo CPF não entra duas vezes: diz de quem é e em que rota está (fichas antigas sem mudança no CPF passam)
  // aprovar um pré-cadastro também confere: o formulário público aceita CPF repetido (só avisa), para não revelar quem é cliente
  const aprovando = col === "clientes" && antes?.status === "pre" && novo && novo.status !== "pre";
  if (col === "clientes" && novo && (!antes || (novo.cpf || "") !== (antes.cpf || "") || aprovando)) {
    const ja = await db.clientePorCpf(String(novo.cpf || "").replace(/\D/g, ""), { q, exceto: id, semPre: aprovando });
    if (ja) throw recusa(409, `Este CPF já está cadastrado: ${ja.nome} (${ja.rota || "sem rota"}${ja.status === "pre" ? ", pré-cadastro" : ""}).`);
  }
  // CPF trocado numa ficha que já existe também precisa ter os dígitos certos (fichas antigas sem mudança no CPF passam)
  if (col === "clientes" && antes && novo && (novo.cpf || "") !== (antes.cpf || "") && !cpfValido(String(novo.cpf || "").replace(/\D/g, "")))
    throw recusa(400, "CPF inválido: confira os números.");
  let versao = null;
  try {
    if (op === "excluir") { await db.excluir(col, id, q); if (col === "clientes") await db.fotos.apagar(id, q); if (col === "contratos") await db.comprovantes.apagar(id, q); }
    else versao = await db.gravar(col, id, novo, atual?.versao ?? null, q);
  } catch (e) {
    if (e.conflito) throw recusa(409, CONFLITO);
    throw e;
  }
  return { op, col, id, antes, novo, versao };
}
function registra(req, { op, col, id, antes, novo }) {
  if (op === "excluir") { if (antes) audita(req, { acao: "excluir", colecao: col, id, antes }); }
  else if (!antes) audita(req, { acao: "criar", colecao: col, id, depois: novo });
  else { const d = diferenca(antes, novo); if (d) audita(req, { acao: "alterar", colecao: col, id, ...d }); }
}
// no contrato o servidor também preenche e apaga campos (ok do cliente, quem aprovou): a tela recebe de volta como ficou
const comoFicou = f => (f.col === "contratos" && f.novo ? f.novo : undefined);
const respondeRecusa = (e, res) => { if (!e.status) throw e; res.status(e.status).json({ erro: e.erro }); };

const escrita = op => assincrono(async (req, res) => {
  try {
    const opc = await opcoesDe(req.u);
    const f = await db.emTransacao(q => aplica(q, req.u, { op, col: req.params.col, id: req.params.id, dados: req.body, base: +req.headers["if-match"] || null }, opc));
    registra(req, f);
    res.json({ ok: true, versao: f.versao, dados: comoFicou(f) });
  } catch (e) { respondeRecusa(e, res); }
});
app.put("/api/doc/:col/:id", exige(), escrita("gravar"));
app.patch("/api/doc/:col/:id", exige(), escrita("mesclar"));
app.delete("/api/doc/:col/:id", exige(), escrita("excluir"));
app.get("/api/foto/:id", exige(), assincrono(async (req, res) => {
  const c = await db.ler("clientes", req.params.id);
  if (!c || (req.u.papel !== "admin" && (c.rota || "") !== req.u.rota)) return res.status(404).json({ erro: "Não encontrado." });
  const f = await db.fotos.ler(req.params.id);
  if (!f) return res.status(404).json({ erro: "Não encontrado." });
  res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, no-store" }).send(Buffer.from(f.jpeg));
}));
// Comprovante do Pix do contrato: foto (JPEG/PNG) ou PDF, até 3 MB, mandado como o próprio arquivo. Vê e anexa quem vê
// o contrato (administrador ou operador da rota do cliente); trocar um que já existe, só o administrador.
const TIPOS_COMPROVANTE = { "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47], "application/pdf": [0x25, 0x50, 0x44, 0x46] };
async function contratoVisivel(req, id) {
  const c = await db.ler("contratos", id);
  if (!c || c.excluido) return null;
  if (req.u.papel === "admin") return c;
  const cl = await db.ler("clientes", c.clienteId);
  return req.u.rota && (cl?.rota || "") === req.u.rota ? c : null;
}
app.post("/api/comprovante/:id", exige(), express.raw({ type: Object.keys(TIPOS_COMPROVANTE), limit: "3mb" }), assincrono(async (req, res) => {
  const c = await contratoVisivel(req, req.params.id);
  if (!c) return res.status(404).json({ erro: "Contrato não encontrado." });
  if (c.simulacao) return res.status(400).json({ erro: "Aprove a simulação antes de anexar o comprovante." });
  const tipo = String(req.headers["content-type"] || "").split(";")[0].trim(), magico = TIPOS_COMPROVANTE[tipo], arq = req.body;
  if (!magico || !Buffer.isBuffer(arq) || arq.length < 100 || !magico.every((b, i) => arq[i] === b))
    return res.status(400).json({ erro: "Envie uma foto (JPG ou PNG) ou um PDF do comprovante, de até 3 MB." });
  if (c.comprovante && req.u.papel !== "admin") return res.status(403).json({ erro: "Este contrato já tem comprovante. Só o administrador troca." });
  const info = { tipo, tamanho: arq.length, em: new Date().toISOString(), por: req.u.nome || "" };
  try {
    await db.emTransacao(async q => {
      const atual = await db.lerDoc("contratos", req.params.id, q);
      if (!atual) throw recusa(404, "Contrato não encontrado.");
      await db.comprovantes.gravar(req.params.id, tipo, arq, q);
      await db.gravar("contratos", req.params.id, { ...atual.dados, comprovante: info }, atual.versao, q);
    });
  } catch (e) { if (e.conflito) return res.status(409).json({ erro: CONFLITO }); return respondeRecusa(e, res); }
  audita(req, { acao: c.comprovante ? "trocou_comprovante" : "anexou_comprovante", colecao: "contratos", id: req.params.id, antes: c.comprovante ? { comprovante: c.comprovante } : null, depois: { comprovante: info } });
  res.json({ ok: true, comprovante: info });
}));
// Link para mandar ao cliente no WhatsApp: abre sem login, por 30 dias.
const DIAS_LINK = 30;
app.get("/api/comprovante/:id/link", exige(), assincrono(async (req, res) => {
  const c = await contratoVisivel(req, req.params.id);
  if (!c?.comprovante) return res.status(404).json({ erro: "Não encontrado." });
  const dia = 86400e3, vence = (Math.floor(Date.now() / dia) + DIAS_LINK + 1) * dia; // o mesmo dia gera o mesmo link
  res.json({ caminho: `/comprovante/${encodeURIComponent(req.params.id)}/${vence}/${assinaComprovante(req.params.id, String(vence), c.comprovante.em)}`, dias: DIAS_LINK });
}));
// O link abre uma página com a foto e o botão Baixar em PDF; ?ver=1 é o arquivo original e ?baixar=1 é o PDF.
const aberturas = limitador(150, 15 * 60e3);
app.get("/comprovante/:id/:vence/:assinatura", assincrono(async (req, res) => {
  const { id, vence, assinatura } = req.params, nao = (st, t) => res.status(st).set("Cache-Control", "no-store").type("text/plain").send(t);
  if (!aberturas(req.ipCliente)) return nao(429, "Muitas tentativas. Espere 15 minutos.");
  const c = await db.ler("contratos", id);
  if (!c?.comprovante || !confereComprovante(id, vence, c.comprovante.em, assinatura)) return nao(404, "Este link venceu ou não existe mais. Peça um novo a quem enviou.");
  const foto = c.comprovante.tipo !== "application/pdf";
  if (!req.query.ver && !req.query.baixar) return res.set("Cache-Control", "no-store").type("html").send(PAGINAS.comprovante.replace("<!--VER-->", foto
    ? '<a class="bt" href="?ver=1">Abrir a foto</a><img src="?ver=1" alt="Comprovante do Pix">' : '<a class="bt" href="?ver=1">Abrir o comprovante</a>'));
  const f = await db.comprovantes.ler(id);
  if (!f) return nao(404, "Este link venceu ou não existe mais. Peça um novo a quem enviou.");
  const pdf = req.query.baixar && foto ? fotoEmPdf(f.tipo, Buffer.from(f.dados)) : null; // sem conversão, vai a foto original
  return mandaComprovante(req, res, pdf ? { tipo: "application/pdf", dados: pdf } : f);
}));
app.get("/api/comprovante/:id", exige(), assincrono(async (req, res) => {
  const c = await contratoVisivel(req, req.params.id), f = c && await db.comprovantes.ler(req.params.id);
  if (!f) return res.status(404).json({ erro: "Não encontrado." });
  mandaComprovante(req, res, f);
}));
function mandaComprovante(req, res, f) {
  const ext = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" }[f.tipo] || "bin";
  // o visualizador de PDF do navegador não abre com object-src 'none' (a política das páginas): o arquivo tem a sua
  if (f.tipo === "application/pdf") res.set("Content-Security-Policy", "default-src 'none'; object-src 'self'; frame-ancestors 'none'");
  res.set({ "Content-Type": f.tipo, "Cache-Control": "private, no-store", "Content-Disposition": `${req.query.baixar ? "attachment" : "inline"}; filename="comprovante-pix-${req.params.id}.${ext}"` }).send(Buffer.from(f.dados));
}
/* ---------- simulação: o cliente responde pelo link ---------- */
// O ok do cliente só fica registrado na simulação: quem leva para Aguardando Pix é a pessoa da rota (ou o administrador).
const DIAS_ACEITE = 7;
app.get("/api/simulacao/:id/link", exige(), assincrono(async (req, res) => {
  const c = await contratoVisivel(req, req.params.id);
  if (!c?.simulacao) return res.status(404).json({ erro: "Simulação não encontrada." });
  const dia = 86400e3, vence = (Math.floor(Date.now() / dia) + DIAS_ACEITE + 1) * dia;
  res.json({ caminho: `/aceite/${encodeURIComponent(req.params.id)}/${vence}/${assinaAceite(req.params.id, String(vence), termos(c))}`, dias: DIAS_ACEITE });
}));
const escH = s => String(s ?? "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m]);
const reaisH = v => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v), dataH = s => String(s).split("-").reverse().join("/");
function corpoAceite(c, cl, empresa, caminho) {
  const nome = escH(String(cl.nome || "").split(" ")[0]), linha = (a, b) => `<div class="ln"><span>${a}</span><b>${b}</b></div>`;
  const ps = c.modalidade === "saldo" ? [{ venc: c.vencimento, valor: Math.round(c.valor * (1 + c.taxa / 3000 * Math.max(0, (Date.parse(c.vencimento) - Date.parse(c.dataContrato)) / 86400e3)) * 100) / 100 }] : c.parcelas || [];
  const total = ps.reduce((a, p) => a + p.valor, 0);
  const resumo = linha("Valor que você recebe", reaisH(c.valor)) + ps.map((p, i) => linha(ps.length > 1 ? `${i + 1}ª parcela · ${dataH(p.venc)}` : `Pagamento em ${dataH(p.venc)}`, reaisH(p.valor))).join("") + linha("Total a pagar", reaisH(total));
  const acao = !c.simulacao ? '<p class="ok">Este empréstimo já foi aprovado. Não precisa responder de novo.</p>'
    : c.aceite ? '<p class="ok" id="resposta">Resposta registrada: você está de acordo. Aguarde o contato da empresa.</p>'
    : `${c.recusa ? '<p class="erro" id="resposta">Resposta registrada: você não concordou. Fale com quem enviou o link. Se mudar de ideia, é só tocar em Estou de acordo.</p>' : ""}
      <form method="post" action="${escH(caminho)}"><button class="bt pri" name="resposta" value="sim">Estou de acordo</button>${c.recusa ? "" : '<button class="bt" name="resposta" value="nao">Não concordo</button>'}</form>`;
  return `<p>Olá, ${nome}. Confira as condições${empresa ? ` da ${escH(empresa)}` : ""} antes de responder.</p><div class="lista">${resumo}</div>
    <p class="muted">As regras para atraso estão na mensagem que você recebeu no WhatsApp. Tocar em Estou de acordo não libera o dinheiro na hora: a empresa ainda vai aprovar o pedido.</p>${acao}`;
}
async function simulacaoDoLink(req, res) {
  const { id, vence, assinatura } = req.params, nao = (st, t) => { res.status(st).set("Cache-Control", "no-store").type("html").send(PAGINAS.aceite.replace("<!--CORPO-->", () => `<p class="erro">${t}</p>`)); return null; };
  if (!aberturas(req.ipCliente)) return nao(429, "Muitas tentativas. Espere 15 minutos.");
  const c = await db.ler("contratos", id);
  if (!c || !confereAceite(id, vence, termos(c), assinatura)) return nao(404, "Este link venceu ou as condições mudaram. Peça um novo a quem enviou.");
  return c;
}
app.get("/aceite/:id/:vence/:assinatura", assincrono(async (req, res) => {
  const c = await simulacaoDoLink(req, res);
  if (!c) return;
  const cl = (await db.ler("clientes", c.clienteId)) || {}, g = (await db.ler("config", "geral")) || {};
  res.set("Cache-Control", "no-store").type("html").send(PAGINAS.aceite.replace("<!--CORPO-->", () => corpoAceite(c, cl, g.empresaPublica || g.nome || "", req.path)));
}));
app.post("/aceite/:id/:vence/:assinatura", express.urlencoded({ extended: false, limit: "2kb" }), assincrono(async (req, res) => {
  if (!(await simulacaoDoLink(req, res))) return;
  const sim = req.body?.resposta === "sim", { id, vence, assinatura } = req.params, em = new Date().toISOString();
  if (!sim && req.body?.resposta !== "nao") return res.redirect(303, req.path);
  const grava = () => db.emTransacao(async q => {
    const d = await db.lerDoc("contratos", id, q);
    if (!d?.dados.simulacao || d.dados.aceite || !confereAceite(id, vence, termos(d.dados), assinatura)) return false; // já respondeu, já aprovaram ou mudou
    const { recusa, ...resto } = d.dados;
    await db.gravar("contratos", id, { ...resto, ...(sim ? { aceite: { em } } : { recusa: { em } }) }, d.versao, q);
    return true;
  });
  let gravou = false;
  for (let i = 0; i < 3; i++) { try { gravou = await grava(); break; } catch (e) { if (!e.conflito || i === 2) throw e; } } // alguém mexeu ao mesmo tempo: lê de novo
  if (gravou) audita(req, { acao: sim ? "cliente_aceitou_simulacao" : "cliente_nao_concordou", colecao: "contratos", id, depois: { em } });
  res.redirect(303, req.path);
}));

/* ---------- chave Pix trocada numa mensagem ---------- */
// O texto pode ser mudado antes de mandar. Se o modelo da rota leva a chave Pix dela e o texto que saiu não leva, fica na
// auditoria; quando foi um operador, o contrato também ganha um aviso que o administrador vê no painel.
async function conferePix(req, id, c, tipo, texto) {
  if (!["resumo", "cobranca"].includes(tipo) || !texto) return false;
  const g = (await db.ler("config", "geral")) || {}, cl = (await db.ler("clientes", c.clienteId)) || {}, rota = c.rota ?? cl.rota ?? "";
  const k = calculadora(g), certo = k.pixRota(rota), modelo = k.modeloRota(rota, tipo);
  if (!certo || texto.includes(certo) || !(modelo.includes("{pixempresa}") || modelo.includes(certo))) return false;
  audita(req, { acao: "pix_diferente_na_mensagem", colecao: "contratos", id, depois: { rota, chaveDaRota: certo, texto: texto.slice(0, 1500) } });
  if (req.u.papel !== "admin") for (let i = 0; i < 3; i++) {
    try {
      const d = await db.lerDoc("contratos", id);
      if (d) await db.gravar("contratos", id, { ...d.dados, pixDiferente: { em: new Date().toISOString(), por: req.u.nome || "", chave: certo, texto: texto.slice(0, 1500) } }, d.versao);
      break;
    } catch (e) { if (!e.conflito) throw e; }
  }
  return true;
}
app.post("/api/mensagem-aberta", exige(), assincrono(async (req, res) => {
  const { contratoId, tipo, texto } = req.body || {}, id = String(contratoId || ""), c = await contratoVisivel(req, id);
  if (!c) return res.status(404).json({ erro: "Contrato não encontrado." });
  res.json({ ok: true, pixDiferente: await conferePix(req, id, c, tipo, String(texto || "").slice(0, 5000)) });
}));
// Várias gravações que só fazem sentido juntas (pagamento no contrato + lançamento no caixa, por exemplo): entram
// todas ou nenhuma. Cada uma passa pelas mesmas conferências de uma gravação sozinha.
app.post("/api/lote", exige(), assincrono(async (req, res) => {
  const ops = req.body?.ops;
  if (!Array.isArray(ops) || !ops.length || ops.length > 400 || ops.some(o => !o || typeof o !== "object")) return res.status(400).json({ erro: "Lote inválido." });
  try {
    const opc = await opcoesDe(req.u);
    const feitos = await db.emTransacao(async q => {
      const lista = [];
      for (const o of ops) lista.push(await aplica(q, req.u, { op: o.op, col: String(o.col), id: String(o.id), dados: o.dados, base: +o.base || null }, opc));
      return lista;
    });
    feitos.forEach(f => registra(req, f));
    res.json({ ok: true, versoes: feitos.map(f => f.versao), dados: feitos.map(f => comoFicou(f) ?? null) });
  } catch (e) { respondeRecusa(e, res); }
}));

/* ---------- administração ---------- */
const PAPEIS = ["admin", "operador"];
const resumoUsuario = u => ({ nome: u.nome, email: u.email, papel: u.papel, ativo: u.ativo, rota: u.rota || "", metaVendas: u.meta_vendas ?? null, metaReceb: u.meta_receb ?? null });
const rotaDe = v => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, 30);
// meta em reais: vazio ou zero = sem meta; número inválido = undefined (recusado)
const metaDe = v => { if (v === null || v === undefined || v === "") return null; const n = Math.round(Number(v) * 100) / 100; return Number.isFinite(n) && n >= 0 && n < 1e9 ? (n || null) : undefined; };
app.get("/api/usuarios", exige("admin"), assincrono(async (req, res) => res.json(await db.usuarios.listar())));
app.get("/api/rotas", exige("admin"), assincrono(async (req, res) =>
  res.json(String(((await db.ler("config", "geral")) || {}).rotas || "").split(",").map(x => x.trim()).filter(Boolean))));
app.post("/api/usuarios", exige("admin"), assincrono(async (req, res) => {
  const nome = String(req.body?.nome || "").trim(), email = String(req.body?.email || "").trim().toLowerCase();
  const senha = String(req.body?.senha || ""), papel = PAPEIS.includes(req.body?.papel) ? req.body.papel : "operador";
  if (!nome || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ erro: "Informe nome e e-mail válidos." });
  if (!senhaValida(senha)) return res.status(400).json({ erro: ERRO_SENHA });
  try {
    const rota = rotaDe(req.body?.rota); // administrador também pode ter rota (continua vendo tudo)
    const metaVendas = metaDe(req.body?.metaVendas), metaReceb = metaDe(req.body?.metaReceb);
    if (metaVendas === undefined || metaReceb === undefined) return res.status(400).json({ erro: "Meta inválida: use um valor em reais ou deixe em branco." });
    const id = await db.usuarios.criar({ email, nome: nome.slice(0, 120), senha: await hashSenha(senha), papel, rota, metaVendas, metaReceb });
    audita(req, { acao: "usuario_criado", colecao: "usuarios", id: String(id), depois: { nome, email, papel, rota, metaVendas, metaReceb } });
    res.json({ id });
  } catch (e) {
    if (e.code === "23505") return res.status(409).json({ erro: "Já existe um usuário com esse e-mail." });
    throw e;
  }
}));
app.patch("/api/usuarios/:id", exige("admin"), assincrono(async (req, res) => {
  const id = +req.params.id, b = req.body || {}, campos = {}, alvo = await db.usuarios.porId(id);
  if (!alvo) return res.status(404).json({ erro: "Usuário não encontrado." });
  if (id === req.u.id && (b.ativo === false || (b.papel && b.papel !== "admin"))) return res.status(400).json({ erro: "Você não pode desativar nem rebaixar o seu próprio usuário." });
  if (typeof b.ativo === "boolean") campos.ativo = b.ativo;
  if (PAPEIS.includes(b.papel)) campos.papel = b.papel;
  if (typeof b.nome === "string" && b.nome.trim()) campos.nome = b.nome.trim().slice(0, 120);
  if (typeof b.rota === "string") campos.rota = rotaDe(b.rota);
  for (const [k, col] of [["metaVendas", "meta_vendas"], ["metaReceb", "meta_receb"]]) if (k in b) {
    const m = metaDe(b[k]); if (m === undefined) return res.status(400).json({ erro: "Meta inválida: use um valor em reais ou deixe em branco." });
    campos[col] = m;
  }
  if (typeof b.email === "string" && b.email.trim().toLowerCase() !== alvo.email) {
    const email = b.email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ erro: "E-mail inválido." });
    const outro = await db.usuarios.porEmail(email);
    if (outro && outro.id !== id) return res.status(409).json({ erro: "Já existe um usuário com esse e-mail." });
    campos.email = email;
  }
  if (b.senha !== undefined) {
    if (!senhaValida(String(b.senha))) return res.status(400).json({ erro: ERRO_SENHA });
    campos.senha = await hashSenha(String(b.senha));
    campos.trocar_senha = true; // senha definida pelo administrador: a pessoa troca no próximo acesso
    Object.assign(campos, { pedido_senha: null, reset_hash: null, reset_expira: null }); // atende o pedido de nova senha
  }
  // senha nova, desativação ou mudança de papel derrubam os logins abertos dessa pessoa
  await db.usuarios.alterar(id, campos, campos.senha !== undefined || campos.ativo === false || (campos.papel !== undefined && campos.papel !== alvo.papel));
  const { senha, reset_hash, reset_expira, pedido_senha, ...semSenha } = campos;
  audita(req, { acao: "usuario_alterado", colecao: "usuarios", id: String(id), antes: resumoUsuario(alvo), depois: { ...semSenha, ...(senha ? { senhaRedefinida: true } : {}) } });
  res.json({ ok: true });
}));
app.get("/api/auditoria", exige("admin"), assincrono(async (req, res) => {
  const q = req.query;
  res.json(await db.listarAuditoria({ antesDe: +q.antes || null, usuarioId: +q.usuario || null, colecao: q.colecao ? String(q.colecao) : null, busca: q.busca ? String(q.busca).slice(0, 80) : null }));
}));
app.get("/api/backup", exige("admin"), assincrono(async (req, res) => {
  const docs = await db.todosDocs(), porColecao = {};
  for (const d of docs) (porColecao[d.colecao] ||= {})[d.id] = d.dados;
  audita(req, { acao: "backup", depois: { documentos: docs.length } });
  res.set("Content-Disposition", `attachment; filename="credicontrole-backup-${hojeBR()}.json"`);
  res.json({ geradoEm: new Date().toISOString(), documentos: docs.length, colecoes: porColecao });
}));

/* ---------- lembretes de vencimento pelo WhatsApp ---------- */
app.get("/api/lembretes", exige("admin"), assincrono(async (req, res) => {
  const hoje = hojeBR(), { conf, itens } = await lembretes.pendentes(hoje), sit = await db.lembretes.situacao(itens.map(i => i.chave));
  res.json({
    hoje, conf, whatsapp: lembretes.whatsapp(), agendamento: !!process.env.CRON_TOKEN,
    previa: itens.map(i => ({ ...i, status: sit[i.chave]?.status || (i.motivo ? "vai pular" : "vai enviar"), erro: sit[i.chave]?.erro || i.motivo })),
    historico: await db.lembretes.recentes(),
  });
}));
app.post("/api/lembretes/enviar", exige("admin"), assincrono(async (req, res) => {
  const r = await lembretes.executar({ forcar: true });
  audita(req, { acao: "lembretes_manual", depois: r });
  res.json(r);
}));
// Chamada pela tarefa agendada (GitHub Actions ou outro cron), com o CRON_TOKEN no cabeçalho Authorization.
app.post("/api/tarefas/lembretes", assincrono(async (req, res) => {
  const esperado = process.env.CRON_TOKEN, veio = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!esperado) return res.status(503).json({ erro: "CRON_TOKEN não configurado no servidor." });
  const a = crypto.createHash("sha256").update(veio).digest(), b = crypto.createHash("sha256").update(esperado).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ erro: "Token inválido." });
  const r = await lembretes.executar();
  db.auditar({ acao: "lembretes_automaticos", depois: r, ip: req.ipCliente }).catch(() => {});
  res.json(r);
}));

/* ---------- WhatsApp das rotas (WhatsGW) ---------- */
// A tela pergunta se dá para mandar pelo sistema; o número de cada rota fica em Configurações (config/geral).
app.get("/api/whats", exige(), (req, res) => res.json({ ativo: gw.ativo() }));
// Situação de cada número cadastrado (só administrador)
app.get("/api/whats/estado", exige("admin"), assincrono(async (req, res) => {
  if (!gw.ativo()) return res.json({ ativo: false, numeros: [] });
  const g = (await db.ler("config", "geral")) || {}, lista = new Map();
  for (const [rota, t] of Object.entries(g.zapRotas || {})) { const n = gw.numero(t); if (n) lista.set(n, [...(lista.get(n) || []), rota]); }
  const p = gw.numero(g.zapPadrao); if (p) lista.set(p, [...(lista.get(p) || []), "(padrão)"]);
  res.json({ ativo: true, numeros: await Promise.all([...lista].map(async ([numero, rotas]) => ({ numero, rotas, ...(await gw.estado(numero)) }))) });
}));
// Manda pelo WhatsApp da rota do cliente: o texto e, se pedir, o comprovante do Pix como arquivo.
const enviosWhats = limitador(80, 3600e3);
app.post("/api/whats/enviar", exige(), assincrono(async (req, res) => {
  if (!gw.ativo()) return res.status(503).json({ erro: "O envio pelo WhatsApp da rota não está configurado no servidor." });
  if (!enviosWhats(String(req.u.id))) return res.status(429).json({ erro: "Muitos envios em pouco tempo. Espere um pouco." });
  const { contratoId, texto, comprovante, tipo } = req.body || {};
  const c = await contratoVisivel(req, String(contratoId || ""));
  if (!c) return res.status(404).json({ erro: "Contrato não encontrado." });
  const t = String(texto || "").trim();
  if (!t && !comprovante) return res.status(400).json({ erro: "Mensagem vazia." });
  if (t.length > 4000) return res.status(400).json({ erro: "Mensagem longa demais." });
  const cl = (await db.ler("clientes", c.clienteId)) || {}, g = (await db.ler("config", "geral")) || {};
  const para = gw.numero(cl.telefone), rota = c.rota || cl.rota || "", de = gw.numeroDaRota(g, rota);
  if (!para) return res.status(400).json({ erro: "O cliente não tem celular válido no cadastro." });
  if (!de) return res.status(400).json({ erro: `A rota ${rota || "(sem rota)"} não tem WhatsApp cadastrado em Configurações.` });
  const f = comprovante ? await db.comprovantes.ler(String(contratoId)) : null;
  if (comprovante && !f) return res.status(404).json({ erro: "Este contrato não tem comprovante." });
  try {
    if (t) await gw.enviaTexto({ de, para, texto: t, id: "ct-" + contratoId });
    if (f) await gw.enviaArquivo({ de, para, tipo: f.tipo, dados: f.dados, nome: `comprovante-pix.${f.tipo === "application/pdf" ? "pdf" : f.tipo === "image/png" ? "png" : "jpg"}`, id: "comp-" + contratoId });
  } catch (e) {
    audita(req, { acao: "whatsapp_erro", colecao: "contratos", id: String(contratoId), depois: { de, para, erro: String(e.message).slice(0, 200) } });
    return res.status(502).json({ erro: "O WhatsGW recusou: " + String(e.message).slice(0, 200) });
  }
  audita(req, { acao: "whatsapp_enviado", colecao: "contratos", id: String(contratoId), depois: { de, para, comprovante: !!f, texto: t.slice(0, 300) } });
  await conferePix(req, String(contratoId), c, tipo, t).catch(e => console.error("conferePix:", e));
  res.json({ ok: true, de });
}));

/* ---------- pré-cadastro público ---------- */
app.get("/api/publico/info", assincrono(async (req, res) => {
  const c = (await db.ler("config", "geral")) || {};
  res.json({ nome: c.empresaPublica || c.nome || "", aviso: c.avisoPrivacidade || AVISO_PADRAO });
}));
const envios = limitador(5, 3600e3);
const maiusculas = s => String(s ?? "").toLocaleUpperCase("pt-BR");
// "27981732823" → "(27) 98173-2823"; o que não for celular/fixo com DDD fica como veio
const telefoneBR = v => {
  const d = String(v || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : String(v || "").trim();
};
app.post("/api/publico/precadastro", assincrono(async (req, res) => {
  const b = req.body || {};
  if (b.site) return res.json({ ok: true }); // campo escondido: só robô preenche
  const t = (v, n = 120) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, n);
  const M = (v, n) => maiusculas(t(v, n)); // nomes e endereços ficam em maiúsculas, como vão para o contrato
  const num = v => { const x = parseFloat(String(v ?? "").replace(/\./g, "").replace(",", ".")); return x > 0 ? Math.round(x * 100) / 100 : null; };
  const d = { nome: M(b.nome), cpf: t(b.cpf, 20).replace(/\D/g, ""), rg: M(b.rg, 30), telefone: t(b.telefone, 30),
    cep: t(b.cep, 9).replace(/\D/g, ""), logradouro: M(b.logradouro), numero: M(b.numero, 20), bairro: M(b.bairro, 80), cidade: M(b.cidade, 80), uf: M(b.uf, 2),
    profissao: M(b.profissao, 80), empresa: M(b.empresa), enderecoTrabalho: M(b.enderecoTrabalho, 200), ref1Nome: M(b.ref1Nome, 80), ref1Parentesco: M(b.ref1Parentesco, 40), ref1Telefone: t(b.ref1Telefone, 30),
    ref2Nome: M(b.ref2Nome, 80), ref2Parentesco: M(b.ref2Parentesco, 40), ref2Telefone: t(b.ref2Telefone, 30), tempoRegistro: t(b.tempoRegistro, 40), renda: num(b.renda) };
  const digitos = v => v.replace(/\D/g, "").length;
  const faltam = [
    [d.nome.length >= 5 && d.nome.includes(" "), "nome completo"], [cpfValido(d.cpf), "CPF válido"], [d.rg.replace(/[^0-9A-Z]/g, "").length >= 5, "RG"],
    [digitos(d.telefone) >= 10, "telefone com DDD"], [d.cep.length === 8, "CEP"], [d.logradouro, "rua"], [d.numero, "número"], [d.bairro, "bairro"],
    [d.cidade, "cidade"], [/^[A-Z]{2}$/.test(d.uf), "UF"], [d.profissao, "profissão"], [d.empresa, "nome da empresa"], [d.enderecoTrabalho.length >= 8, "endereço do local de trabalho"],
    [d.ref1Nome, "nome do contato de referência"], [d.ref1Parentesco, "parentesco do contato"], [digitos(d.ref1Telefone) >= 10, "telefone do contato"],
    [d.ref2Nome, "nome do 2º contato"], [d.ref2Parentesco, "parentesco do 2º contato"], [digitos(d.ref2Telefone) >= 10, "telefone do 2º contato"],
    [d.tempoRegistro, "tempo de carteira"], [d.renda > 0, "renda mensal"], [b.foto, "foto do rosto"],
  ].filter(([ok]) => !ok).map(([, rotulo]) => rotulo);
  if (faltam.length) return res.status(400).json({ erro: `Preencha: ${faltam.join(", ")}.`, faltam });
  // foto (obrigatória): só JPEG vindo da câmera da página, até 400 KB
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(String(b.foto));
  const foto = m ? Buffer.from(m[1], "base64") : null;
  if (!foto || foto.length < 1000 || foto.length > 400e3 || foto[0] !== 0xff || foto[1] !== 0xd8 || foto[2] !== 0xff)
    return res.status(400).json({ erro: "Não foi possível ler a foto. Tire outra." });
  const fotoEm = !Number.isNaN(Date.parse(b.fotoEm)) ? new Date(b.fotoEm).toISOString() : null;
  if (b.aceite !== true) return res.status(400).json({ erro: "É preciso concordar com o uso dos dados." });
  if (!envios(req.ipCliente)) return res.status(429).json({ erro: "Muitos envios deste aparelho. Tente de novo mais tarde." });

  const cep = d.cep.replace(/(\d{5})(\d{3})/, "$1-$2"), nome = d.nome, cpf = d.cpf;
  const endereco = [`${d.logradouro}, ${d.numero}`, d.bairro, `${d.cidade}/${d.uf}`, cep].join(" · ");
  const referencias = [[d.ref1Nome, d.ref1Parentesco, d.ref1Telefone], [d.ref2Nome, d.ref2Parentesco, d.ref2Telefone]]
    .filter(([n, , f]) => n || f).map(([n, p, f]) => `${n}${p ? ` (${p})` : ""}${f ? ` — ${telefoneBR(f)}` : ""}`).join("\n");
  // o link copiado por um operador traz a rota dele (?f=Rota 1): o pré-cadastro já cai nela, se for uma das rotas de
  // Configurações ou a rota de um usuário ativo (assim não se perde se a rota do usuário não estiver escrita igual na lista)
  const rotasCfg = [...String(((await db.ler("config", "geral")) || {}).rotas || "").split(","),
    ...(await db.usuarios.listar()).filter(u => u.ativo && u.rota).map(u => u.rota)].map(x => String(x).trim()).filter(Boolean);
  const rota = rotasCfg.find(x => x.toLowerCase() === t(b.franquia, 30).toLowerCase()) || "";
  const ja = await db.clientePorCpf(cpf), agora = new Date().toISOString(), id = "cl" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
  await db.gravar("clientes", id, {
    nome, cpf: cpf.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, "$1.$2.$3-$4"), rg: d.rg, telefone: telefoneBR(d.telefone),
    endereco, cep, logradouro: d.logradouro, numero: d.numero, bairro: d.bairro, cidade: d.cidade, uf: d.uf,
    profissao: d.profissao, empresa: d.empresa, enderecoTrabalho: d.enderecoTrabalho, tempoRegistro: d.tempoRegistro, renda: d.renda,
    referencias, ...(t(b.chavePix, 140) ? { chavePix: t(b.chavePix, 140) } : {}), franquia: t(b.franquia, 30), rota, origem: "link", semLembrete: b.aceitaWhatsapp !== true,
    obs: ja ? `Atenção: este CPF já está cadastrado (${ja.nome}, ${ja.rota || "sem rota"}).` : "",
    status: "pre", criadoEm: agora, aceitePrivacidadeEm: agora, foto: true, fotoEm: fotoEm || agora,
  });
  await db.fotos.gravar(id, foto, fotoEm || agora);
  audita(req, { acao: "precadastro_publico", colecao: "clientes", id, depois: { nome, franquia: t(b.franquia, 30) } });
  res.json({ ok: true });
}));

app.use((req, res) => res.status(404).json({ erro: "Não encontrado." }));
app.use((e, req, res, next) => {
  console.error(e);
  if (res.headersSent) return next(e);
  res.status(e.type === "entity.parse.failed" ? 400 : 500).json({ erro: e.type === "entity.parse.failed" ? "Dados inválidos." : "Erro no servidor." });
});

await db.migrar();
// Cadastros antigos com nome ou endereço em minúsculas (ex.: "HUGO demuner") passam para maiúsculas, igual aos novos.
for (const { id, dados } of (await db.todosDocs()).filter(d => d.colecao === "clientes")) {
  const novo = { ...dados };
  for (const k of ["nome", "rg", "empresa", "enderecoTrabalho", "endereco", "logradouro", "numero", "bairro", "cidade", "uf", "indicacao", "referencias", "profissao"]) if (typeof novo[k] === "string") novo[k] = maiusculas(novo[k]);
  if (JSON.stringify(novo) === JSON.stringify(dados)) continue;
  await db.gravar("clientes", id, novo);
  await db.auditar({ acao: "padronizar_maiusculas", colecao: "clientes", id, antes: { nome: dados.nome }, depois: { nome: novo.nome } });
  console.log("Cadastro padronizado em maiúsculas:", id);
}
if ((await db.usuarios.contar()) === 0) {
  const email = process.env.ADMIN_EMAIL, senha = process.env.ADMIN_SENHA;
  if (email && senha && senha.length >= 8) {
    // a senha inicial fica nas variáveis do servidor, então o administrador troca no primeiro acesso
    await db.usuarios.criar({ email: email.toLowerCase(), nome: "Administrador", senha: await hashSenha(senha), papel: "admin" });
    console.log("Administrador criado:", email);
  } else console.warn("Nenhum usuário cadastrado. Defina ADMIN_EMAIL e ADMIN_SENHA (8+ caracteres) para criar o primeiro administrador.");
}
app.listen(PORTA, () => console.log(`CrediControle em http://localhost:${PORTA}`));
