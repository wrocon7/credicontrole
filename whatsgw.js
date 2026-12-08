// WhatsGW (https://app.whatsgw.com.br/api/docs/whatsgw): uma chave da conta (WHATSGW_APIKEY) e vários números
// conectados; cada envio diz de qual número sai. Cada rota tem o seu número de trabalho (Configurações →
// WhatsApp das rotas), e há um número padrão para quem não tem rota ou para rota sem número.
const BASE = () => (process.env.WHATSGW_URL || "https://app.whatsgw.com.br/api").replace(/\/+$/, "");
export const ativo = () => !!process.env.WHATSGW_APIKEY;

// "(27) 99999-0000" → "5527999990000"; o que não for celular/fixo brasileiro com DDD vira null
export function numero(t) {
  let d = String(t || "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return /^55\d{10,11}$/.test(d) ? d : null;
}

// Número que manda pela rota: o da rota em Configurações; sem ele, o padrão. null = nenhum cadastrado.
export function numeroDaRota(geral, rota) {
  const m = geral?.zapRotas || {};
  return numero(rota && m[rota]) || numero(geral?.zapPadrao) || null;
}

async function chama(metodo, corpo, ms = 20000) {
  const r = await fetch(`${BASE()}/WhatsGw/${metodo}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ apikey: process.env.WHATSGW_APIKEY, ...corpo }), signal: AbortSignal.timeout(ms),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || String(j.result).toLowerCase() !== "success") throw new Error(j.result_message || j.message || `WhatsGW respondeu ${r.status}`);
  return j;
}

// Texto. id = identificador nosso (volta nos eventos do WhatsGW).
export const enviaTexto = ({ de, para, texto, id }) => chama("Send", {
  phone_number: de, contact_phone_number: para, message_custom_id: id || "", message_type: "text", message_body: texto,
  check_status: "1", simule_typing: "1",
});

// Arquivo (PDF ou foto) em base64, com legenda opcional.
export const enviaArquivo = ({ de, para, tipo, nome, dados, legenda, id }) => chama("Send", {
  phone_number: de, contact_phone_number: para, message_custom_id: id || "", check_status: "1", simule_typing: "1",
  message_type: tipo === "application/pdf" ? "document" : "image", message_body_mimetype: tipo, message_body_filename: nome,
  message_caption: legenda || "", message_body: Buffer.from(dados).toString("base64"),
}, 60000);

// Situação de um número (conectado ou não), como o WhatsGW devolve.
export async function estado(de) {
  try { const j = await chama("PhoneState", { phone_number: de }, 10000); return { ok: true, info: j.result_message ?? j.state ?? j.status ?? null, bruto: j }; }
  catch (e) { return { ok: false, erro: String(e.message).slice(0, 200) }; }
}
