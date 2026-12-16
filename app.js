// Pressió arterial: tria fotos del mòbil, Claude detecta les del tensiòmetre i
// en llegeix l'alta, la baixa i el pols. La data i l'hora surten de la foto.
// Tot es desa en aquest mòbil (IndexedDB); la clau de l'API, a localStorage.
import Anthropic from './vendor/anthropic-sdk.js';

const MODEL = 'claude-opus-5-5';
const CONCURRENCIA = 3;
const MIDA_MAX = 1280; // px del costat llarg de la imatge que s'envia i es desa

const $ = s => document.querySelector(s);

// ---------- Emmagatzematge (IndexedDB) ----------
let dbPromesa;
function db() {
  dbPromesa ??= new Promise((ok, ko) => {
    const r = indexedDB.open('pressio', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('mesures', { keyPath: 'id' });
      r.result.createObjectStore('vistes'); // claus de fotos ja analitzades
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  return dbPromesa;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, ko) => {
    const t = d.transaction(store, mode);
    const res = fn(t.objectStore(store));
    t.oncomplete = () => ok(res?.result);
    t.onerror = () => ko(t.error);
  });
}
const totesMesures = () => tx('mesures', 'readonly', s => s.getAll());
const desaMesura = m => tx('mesures', 'readwrite', s => s.put(m));
const esborraMesura = id => tx('mesures', 'readwrite', s => s.delete(id));
const jaVista = clau => tx('vistes', 'readonly', s => s.get(clau)).then(v => v !== undefined);
const marcaVista = (clau, que) => tx('vistes', 'readwrite', s => s.put(que, clau));

// ---------- Data de la foto (EXIF) ----------
// Busca DateTimeOriginal (0x9003) o, si no hi és, DateTime (0x0132) a l'EXIF d'un JPEG.
async function dataExif(fitxer) {
  try {
    const buf = await fitxer.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.getUint16(0) !== 0xffd8) return null;
    let p = 2;
    while (p + 4 < v.byteLength) {
      const marca = v.getUint16(p), llarg = v.getUint16(p + 2);
      if (marca === 0xffe1 && v.getUint32(p + 4) === 0x45786966) return llegeixTiff(v, p + 10);
      if ((marca & 0xff00) !== 0xff00) break;
      p += 2 + llarg;
    }
  } catch { /* sense EXIF */ }
  return null;
}
function llegeixTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
  const text = (o, n) => { let s = ''; for (let i = 0; i < n - 1; i++) s += String.fromCharCode(v.getUint8(t + o + i)); return s; };
  const entrades = ifd => {
    const n = u16(ifd), r = {};
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      r[u16(e)] = { n: u32(e + 4), val: u32(e + 8) };
    }
    return r;
  };
  const ifd0 = entrades(u32(4));
  let d = null;
  if (ifd0[0x8769]) {
    const exif = entrades(ifd0[0x8769].val);
    if (exif[0x9003]) d = text(exif[0x9003].val, exif[0x9003].n);
  }
  if (!d && ifd0[0x0132]) d = text(ifd0[0x0132].val, ifd0[0x0132].n);
  const m = d && d.match(/^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}` : null;
}
// Si no hi ha EXIF: data al nom (IMG_20261202_083012.jpg) o data de modificació del fitxer.
function dataAlternativa(fitxer) {
  const m = fitxer.name.match(/(20\d{2})(\d{2})(\d{2})[_-]?(\d{2})(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  return dataLocal(new Date(fitxer.lastModified));
}
function dataLocal(d) {
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}T${z(d.getHours())}:${z(d.getMinutes())}`;
}

// ---------- Imatge reduïda ----------
async function redueix(fitxer) {
  const bmp = await createImageBitmap(fitxer, { imageOrientation: 'from-image' });
  const f = Math.min(1, MIDA_MAX / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * f);
  c.height = Math.round(bmp.height * f);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
}
const aBase64 = blob => new Promise(ok => {
  const r = new FileReader();
  r.onload = () => ok(r.result.split(',')[1]);
  r.readAsDataURL(blob);
});

// ---------- Lectura amb Claude ----------
const INSTRUCCIONS = `Reps una foto feta amb el mòbil. Digues si és la pantalla d'un tensiòmetre (monitor de pressió arterial) que mostra una mesura, i si ho és, llegeix-ne els valors.

En un tensiòmetre de braç típic (p. ex. Omron M3) la pantalla té tres números de dalt a baix: SYS (sistòlica, la pressió alta), DIA (diastòlica, la baixa) i PULSE (pols per minut, dígits més petits). Altres models poden posar-los en un altre ordre: guia't per les etiquetes SYS, DIA, PULSE o el cor.

Són dígits de 7 segments: vigila les confusions 1/7, 3/8/9, 5/6, 0/8 i els reflexos que amaguen un segment. La barra de colors del costat és un indicador, no un número.

- es_tensiometre: true només si la foto mostra la pantalla d'un tensiòmetre amb una mesura (no un error, ni el mode memòria amb mitjanes, ni la pantalla apagada).
- sistolica, diastolica, pols: enters, o null si no es poden llegir o no és un tensiòmetre.
- segur: false si algun dígit no es veu clar, si els valors són poc plausibles (alta 70-250, baixa 40-150, pols 35-180, i l'alta almenys 10 per sobre de la baixa) o si dubtes de res.
- comentari: molt curt, en català. Explica el dubte si n'hi ha, o indicadors de la pantalla com batec irregular, moviment o maneguet mal col·locat. Buit si no hi ha res a dir.

No inventis mai un valor.`;

const ESQUEMA = {
  type: 'object',
  properties: {
    es_tensiometre: { type: 'boolean' },
    sistolica: { type: ['integer', 'null'] },
    diastolica: { type: ['integer', 'null'] },
    pols: { type: ['integer', 'null'] },
    segur: { type: 'boolean' },
    comentari: { type: 'string' },
  },
  required: ['es_tensiometre', 'sistolica', 'diastolica', 'pols', 'segur', 'comentari'],
  additionalProperties: false,
};

let client = null;
function clientClaude() {
  const clau = localStorage.getItem('clau_api');
  if (!clau) return null;
  if (!client || client.apiKey !== clau) client = new Anthropic({ apiKey: clau, dangerouslyAllowBrowser: true });
  return client;
}

async function llegeixFoto(blob) {
  const msg = await clientClaude().beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: ESQUEMA } },
    system: INSTRUCCIONS,
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await aBase64(blob) } },
        { type: 'text', text: 'Llegeix aquesta foto.' },
      ],
    }],
  });
  if (msg.stop_reason === 'refusal') throw new Error('Claude no ha volgut llegir la foto');
  const text = msg.content.find(b => b.type === 'text')?.text;
  if (!text) throw new Error('Resposta buida');
  return JSON.parse(text);
}

// ---------- Processar les fotos triades ----------
let cancelat = false;
async function processa(fitxers) {
  if (!clientClaude()) { mostraClau(true); return; }
  cancelat = false;
  const cua = [...fitxers];
  const total = cua.length;
  const compte = { fetes: 0, noves: 0, revisar: 0, saltades: 0, altres: 0, errors: 0 };
  $('#progres').hidden = false;
  $('#resum').textContent = '';
  const pinta = () => {
    $('#barraOmple').style.width = `${(100 * compte.fetes) / total}%`;
    $('#progresText').textContent = `Llegint fotos: ${compte.fetes} de ${total}…`;
  };
  pinta();

  async function treballador() {
    while (cua.length && !cancelat) {
      const f = cua.shift();
      const clau = `${f.name}|${f.size}|${f.lastModified}`;
      try {
        if (await jaVista(clau)) { compte.saltades++; continue; }
        const blob = await redueix(f);
        const r = await llegeixFoto(blob);
        if (!r.es_tensiometre) {
          compte.altres++;
          await marcaVista(clau, 'no');
          continue;
        }
        const dataHora = (await dataExif(f)) ?? dataAlternativa(f);
        const revisar = !r.segur || [r.sistolica, r.diastolica, r.pols].some(x => x == null);
        await desaMesura({
          id: crypto.randomUUID(), data_hora: dataHora,
          sistolica: r.sistolica, diastolica: r.diastolica, pols: r.pols,
          revisar, comentari: r.comentari || '', foto: blob, nom_foto: f.name,
        });
        await marcaVista(clau, 'mesura');
        compte.noves++;
        if (revisar) compte.revisar++;
        pintaTaula();
      } catch (e) {
        compte.errors++;
        console.error(f.name, e);
        if (e instanceof Anthropic.AuthenticationError) {
          cancelat = true;
          alert('La clau de Claude no és vàlida. Revisa-la a Ajustos.');
        }
      } finally {
        compte.fetes++;
        pinta();
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCIA }, treballador));

  $('#progres').hidden = true;
  const parts = [`${compte.noves} mesures noves`];
  if (compte.revisar) parts.push(`${compte.revisar} per revisar`);
  if (compte.altres) parts.push(`${compte.altres} fotos no eren del tensiòmetre`);
  if (compte.saltades) parts.push(`${compte.saltades} ja llegides abans`);
  if (compte.errors) parts.push(`${compte.errors} amb error (torna-les a triar per reintentar)`);
  $('#resum').textContent = parts.join(' · ') + '.';
  pintaTaula();
}

// ---------- Taula ----------
const fmtData = dh => { const [d] = dh.split('T'); const [a, m, g] = d.split('-'); return `${g}/${m}/${a}`; };
const fmtHora = dh => dh.split('T')[1] ?? '';
const v = x => (x == null ? '–' : x);

async function pintaTaula() {
  const ms = (await totesMesures()).sort((a, b) => b.data_hora.localeCompare(a.data_hora));
  const tb = $('#taula tbody');
  tb.replaceChildren(...ms.map(m => {
    const tr = document.createElement('tr');
    if (m.revisar) tr.className = 'revisa';
    tr.innerHTML = `<td>${fmtData(m.data_hora)}</td><td>${fmtHora(m.data_hora)}</td>`
      + `<td class="${m.sistolica >= 140 ? 'alta' : ''}">${v(m.sistolica)}</td>`
      + `<td class="${m.diastolica >= 90 ? 'alta' : ''}">${v(m.diastolica)}</td>`
      + `<td>${v(m.pols)}</td><td>${m.revisar ? '⚠︎' : ''}</td>`;
    tr.onclick = () => edita(m);
    return tr;
  }));
  $('#buit').hidden = ms.length > 0;
}

let urlFoto = null;
function edita(m) {
  const dlg = $('#dlgEdita');
  if (urlFoto) URL.revokeObjectURL(urlFoto);
  urlFoto = m.foto ? URL.createObjectURL(m.foto) : '';
  $('#edFoto').src = urlFoto;
  $('#edComentari').textContent = m.comentari || '';
  $('#edData').value = m.data_hora;
  $('#edSis').value = m.sistolica ?? '';
  $('#edDia').value = m.diastolica ?? '';
  $('#edPols').value = m.pols ?? '';
  dlg.onclose = async () => {
    const num = el => (el.value === '' ? null : Number(el.value));
    if (dlg.returnValue === 'desa') {
      await desaMesura({
        ...m, data_hora: $('#edData').value || m.data_hora,
        sistolica: num($('#edSis')), diastolica: num($('#edDia')), pols: num($('#edPols')),
        revisar: false,
      });
    } else if (dlg.returnValue === 'esborra' && confirm('Esborrar aquesta mesura?')) {
      await esborraMesura(m.id);
    }
    pintaTaula();
  };
  dlg.showModal();
}

// ---------- CSV ----------
async function exportaCsv() {
  const ms = (await totesMesures()).sort((a, b) => a.data_hora.localeCompare(b.data_hora));
  const net = s => (s ?? '').toString().replace(/[;\n\r]/g, ' ');
  const files = ['data;hora;alta;baixa;pols;revisar;comentari;foto',
    ...ms.map(m => [fmtData(m.data_hora), fmtHora(m.data_hora), m.sistolica ?? '', m.diastolica ?? '',
      m.pols ?? '', m.revisar ? 'si' : '', net(m.comentari), net(m.nom_foto)].join(';'))];
  const blob = new Blob(['﻿' + files.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `pressio_${dataLocal(new Date()).slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importaCsv(fitxer) {
  const linies = (await fitxer.text()).replace(/^﻿/, '').split(/\r?\n/).filter(Boolean);
  const existents = new Set((await totesMesures()).map(m => `${m.data_hora}|${m.sistolica}|${m.diastolica}`));
  let n = 0;
  for (const l of linies.slice(1)) {
    const [d, h, s, di, p, rev, com, foto] = l.split(';');
    const [g, m, a] = (d || '').split('/');
    if (!a || !h) continue;
    const num = x => (x === '' || x == null ? null : Number(x));
    const mes = { id: crypto.randomUUID(), data_hora: `${a}-${m}-${g}T${h}`, sistolica: num(s), diastolica: num(di),
      pols: num(p), revisar: rev === 'si', comentari: com || '', foto: null, nom_foto: foto || '' };
    const k = `${mes.data_hora}|${mes.sistolica}|${mes.diastolica}`;
    if (existents.has(k)) continue;
    existents.add(k);
    await desaMesura(mes);
    n++;
  }
  alert(`${n} mesures importades.`);
  pintaTaula();
}

// ---------- Clau i ajustos ----------
function mostraClau(forca) {
  $('#cardClau').hidden = !forca && !!localStorage.getItem('clau_api');
}
function desaClau(valor) {
  const c = valor.trim();
  if (c) localStorage.setItem('clau_api', c); else localStorage.removeItem('clau_api');
  mostraClau(false);
}

$('#bDesaClauInicial').onclick = () => desaClau($('#clauInicial').value);
$('#bFotos').onclick = () => {
  if (!clientClaude()) { mostraClau(true); $('#clauInicial').focus(); return; }
  $('#fitxers').click();
};
$('#fitxers').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) processa(fs); };
$('#bCsv').onclick = exportaCsv;
$('#bAjustos').onclick = () => {
  $('#ajClau').value = localStorage.getItem('clau_api') || '';
  $('#ajImporta').value = '';
  $('#dlgAjustos').showModal();
};
$('#dlgAjustos').onclose = () => {
  if ($('#dlgAjustos').returnValue !== 'desa') return;
  desaClau($('#ajClau').value);
  const f = $('#ajImporta').files[0];
  if (f) importaCsv(f);
};
$('#bEsborraTot').onclick = async () => {
  if (!confirm('Segur que vols esborrar TOT el registre? Abans pots exportar-lo en CSV.')) return;
  await tx('mesures', 'readwrite', s => s.clear());
  await tx('vistes', 'readwrite', s => s.clear());
  $('#dlgAjustos').close();
  pintaTaula();
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
navigator.storage?.persist?.();
mostraClau(false);
pintaTaula();
