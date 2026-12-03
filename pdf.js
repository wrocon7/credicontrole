// Põe a foto do comprovante (JPG ou PNG) numa página A4 em PDF, sem biblioteca: o PDF aceita os dados do JPG e,
// quando não há transparência, os do PNG do jeito que estão. Devolve null se o formato for incomum.
import zlib from "node:zlib";

const PIXELS_MAX = 25e6;

// Posição da foto no EXIF (1 = normal): o PDF não lê o EXIF, então a página é que gira.
function posicaoExif(b, ini, fim) {
  if (b.toString("latin1", ini, ini + 6) !== "Exif\0\0") return 1;
  const t = ini + 6, le = b.toString("latin1", t, t + 2) === "II", u16 = p => (le ? b.readUInt16LE(p) : b.readUInt16BE(p)), u32 = p => (le ? b.readUInt32LE(p) : b.readUInt32BE(p));
  const d = t + u32(t + 4);
  for (let i = 0, n = u16(d); i < n && d + 14 + i * 12 <= fim; i++) if (u16(d + 2 + i * 12) === 0x112) return u16(d + 10 + i * 12);
  return 1;
}
function jpg(b) {
  let giro = 1;
  for (let p = 2; p + 9 < b.length;) {
    if (b[p] !== 0xff) return null;
    const m = b[p + 1];
    if (m === 0xff) { p++; continue; }
    const n = b.readUInt16BE(p + 2);
    if (m === 0xe1 && giro === 1) try { giro = posicaoExif(b, p + 4, p + 2 + n); } catch { /* EXIF estragado: fica como está */ }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) {
      const cor = { 1: "/DeviceGray", 3: "/DeviceRGB" }[b[p + 9]];
      return cor ? { l: b.readUInt16BE(p + 7), a: b.readUInt16BE(p + 5), bits: b[p + 4], cor, filtro: "/DCTDecode", dados: b, giro } : null;
    }
    if (m === 0xda || n < 2) return null;
    p += 2 + n;
  }
  return null;
}
function png(b) {
  const l = b.readUInt32BE(16), a = b.readUInt32BE(20), bits = b[24], tipo = b[25], idat = [];
  let paleta = null;
  if (b[28] || !l || !a || l * a > PIXELS_MAX) return null; // entrelaçado ou grande demais
  for (let p = 8; p + 12 <= b.length;) {
    const n = b.readUInt32BE(p), nome = b.toString("latin1", p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n);
    if (nome === "IDAT") idat.push(d); else if (nome === "PLTE") paleta = d; else if (nome === "IEND") break;
    p += 12 + n;
  }
  if (!idat.length) return null;
  const base = { l, a, bits, filtro: "/FlateDecode", giro: 1 }, dados = Buffer.concat(idat);
  const direto = (cores, cor) => ({ ...base, cor, dados, extra: `/DecodeParms << /Predictor 15 /Colors ${cores} /BitsPerComponent ${bits} /Columns ${l} >>` });
  if (tipo === 0) return direto(1, "/DeviceGray");
  if (tipo === 2) return direto(3, "/DeviceRGB");
  if (tipo === 3) return paleta ? direto(1, `[/Indexed /DeviceRGB ${paleta.length / 3 - 1} <${paleta.toString("hex")}>]`) : null;
  if (tipo !== 4 && tipo !== 6) return null;
  // com transparência: desfaz os filtros do PNG e aplica sobre fundo branco
  const canais = tipo === 6 ? 4 : 2, cores = canais - 1, by = bits / 8, bpp = canais * by, passo = l * bpp;
  const x = zlib.inflateSync(dados, { maxOutputLength: (passo + 1) * a }), sai = Buffer.alloc(l * a * cores);
  if (x.length < (passo + 1) * a) return null;
  let ant = Buffer.alloc(passo);
  for (let y = 0, o = 0; y < a; y++) {
    const f = x[y * (passo + 1)], r = x.subarray(y * (passo + 1) + 1, (y + 1) * (passo + 1));
    for (let i = 0; f && i < passo; i++) {
      const e = i >= bpp ? r[i - bpp] : 0, c = ant[i], ec = i >= bpp ? ant[i - bpp] : 0;
      let v = f === 1 ? e : f === 2 ? c : (e + c) >> 1;
      if (f === 4) { const pe = Math.abs(c - ec), pc = Math.abs(e - ec), pd = Math.abs(e + c - 2 * ec); v = pe <= pc && pe <= pd ? e : pc <= pd ? c : ec; }
      r[i] += v;
    }
    for (let i = 0; i < passo; i += bpp) { const t = r[i + cores * by]; for (let k = 0; k < cores; k++) sai[o++] = (r[i + k * by] * t + 255 * (255 - t)) / 255; }
    ant = r;
  }
  return { ...base, bits: 8, cor: tipo === 6 ? "/DeviceRGB" : "/DeviceGray", dados: zlib.deflateSync(sai) };
}

export function fotoEmPdf(tipo, arquivo) {
  let f = null;
  try { f = tipo === "image/jpeg" ? jpg(arquivo) : tipo === "image/png" ? png(arquivo) : null; } catch { /* arquivo estragado */ }
  if (!f || !f.l || !f.a) return null;
  const deitada = f.giro === 6 || f.giro === 8, L = deitada ? f.a : f.l, A = deitada ? f.l : f.a;
  const e = Math.min(547 / L, 794 / A), w = L * e, h = A * e, x = (595 - w) / 2, y = (842 - h) / 2;
  const m = { 3: [-w, 0, 0, -h, x + w, y + h], 6: [0, -h, w, 0, x, y + h], 8: [0, h, -w, 0, x + w, y] }[f.giro] || [w, 0, 0, h, x, y];
  const desenho = `q ${m.map(n => n.toFixed(2)).join(" ")} cm /F Do Q`;
  const partes = [Buffer.from("%PDF-1.5\n%\xe2\xe3\xcf\xd3\n", "latin1")], pos = [];
  let tam = partes[0].length;
  const poe = b => { const k = Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"); partes.push(k); tam += k.length; };
  const obj = (dic, dados) => { pos.push(tam); poe(`${pos.length} 0 obj\n${dic}\n`); if (dados) { poe("stream\n"); poe(dados); poe("\nendstream\n"); } poe("endobj\n"); };
  obj("<< /Type /Catalog /Pages 2 0 R >>");
  obj("<< /Type /Pages /Kids [3 0 R] /Count 1 >>");
  obj("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /F 5 0 R >> >> /Contents 4 0 R >>");
  obj(`<< /Length ${desenho.length} >>`, desenho);
  obj(`<< /Type /XObject /Subtype /Image /Width ${f.l} /Height ${f.a} /ColorSpace ${f.cor} /BitsPerComponent ${f.bits} /Filter ${f.filtro} ${f.extra || ""} /Length ${f.dados.length} >>`, f.dados);
  const xref = tam;
  poe(`xref\n0 6\n0000000000 65535 f \n${pos.map(p => String(p).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(partes);
}
