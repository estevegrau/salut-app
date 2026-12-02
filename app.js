/* Salut · pressió arterial i medicació
 * PWA sense servidor. Les dades viuen a la carpeta d'aplicació de Dropbox (Apps/SalutApp):
 *   /mesures.csv          històric de mesures (separador ;)
 *   /ajustos.json         medicaments, horaris, marges, llindars
 *   /fotos/               fotos del tensiòmetre (les llegeix la skill de Claude)
 *   /entrades/*.csv       lectures noves escrites per la skill; la web les incorpora a mesures.csv
 *   /preses/AAAA-MM-DD/   un fitxer per resposta de medicació (web o Home Assistant)
 */
'use strict';

const VERSIO = '1.0.0';
const RUTES = {
  mesures: '/mesures.csv',
  ajustos: '/ajustos.json',
  fotos: '/fotos',
  entrades: '/entrades',
  processades: '/entrades/processades',
  preses: '/preses',
};
const COLS_MESURES = ['id', 'data_hora', 'sistolica', 'diastolica', 'pols', 'foto', 'estat', 'comentari'];
const ESTATS_PRESA = { presa: 'Presa', no_presa: 'No presa', oblidada: 'Oblidada' };
// Nom de fitxer d'una presa: <data>_<hhmm>_<medId>__<estat>__<hhmm resposta>__<origen>.json
const RE_PRESA = /^(\d{4}-\d{2}-\d{2})_(\d{4})_([a-z0-9-]+)__(presa|no_presa|oblidada)__(\d{4})__([a-z]+)(?:\s*\(\d+\))?\.json$/;

const AJUSTOS_DEFECTE = {
  versio: 1,
  medicaments: [],
  marge_minuts: 30,
  interval_recordatori_min: 10,
  max_recordatoris: 3,
  avisos_web: true,
  home_assistant: false,
  llindars: {
    sis_alta: 135, dia_alta: 85,
    sis_molt_alta: 180, dia_molt_alta: 110,
    sis_baixa: 90, dia_baixa: 60,
    pols_alt: 100, pols_baix: 50,
    max_mesures_dia: 6, max_mesures_hora: 3,
  },
  ha_pauta: '',
};

/* ---------- utilitats ---------- */
const $ = (s) => document.querySelector(s);
const pad = (n) => String(n).padStart(2, '0');
const ara = () => new Date();
const dataISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dataHoraLocal = (d) => `${dataISO(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseLocal = (s) => { // "AAAA-MM-DDTHH:MM" o "AAAA-MM-DD HH:MM"
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
};
const fmtData = (s) => { const d = parseLocal(s); return d ? d.toLocaleString('ca-ES', { dateStyle: 'short', timeStyle: 'short' }) : s; };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'med';
const nouId = (pref) => `${pref}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const num = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);
const lsGet = (k, def) => { try { const v = localStorage.getItem(k); return v == null ? def : JSON.parse(v); } catch { return def; } };
const lsSet = (k, v) => localStorage.setItem(k, JSON.stringify(v));

/* ---------- CSV (separador ;) ---------- */
function csvParse(text) {
  text = text.replace(/^﻿/, '');
  const files = []; let fila = []; let camp = ''; let cometes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (cometes) {
      if (c === '"') { if (text[i + 1] === '"') { camp += '"'; i++; } else cometes = false; }
      else camp += c;
    } else if (c === '"') cometes = true;
    else if (c === ';') { fila.push(camp); camp = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      fila.push(camp); camp = '';
      if (fila.some((x) => x !== '')) files.push(fila);
      fila = [];
    } else camp += c;
  }
  fila.push(camp);
  if (fila.some((x) => x !== '')) files.push(fila);
  if (!files.length) return [];
  const cap = files.shift().map((h) => h.trim().toLowerCase());
  return files.map((f) => Object.fromEntries(cap.map((h, i) => [h, (f[i] ?? '').trim()])));
}
function csvCamp(v) {
  const s = String(v ?? '');
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvStringify(files, cols) {
  return '﻿' + [cols.join(';'), ...files.map((f) => cols.map((c) => csvCamp(f[c])).join(';'))].join('\r\n') + '\r\n';
}
function normalitzaMesura(r) {
  const o = {};
  COLS_MESURES.forEach((c) => { o[c] = r[c] ?? ''; });
  o.data_hora = (o.data_hora || '').replace(' ', 'T').slice(0, 16);
  o.estat = o.estat === 'pendent' ? 'pendent' : 'confirmat';
  if (!o.id) o.id = nouId('m');
  return o;
}

/* ---------- Dropbox (OAuth PKCE, sense servidor) ---------- */
const DBX = {
  appKey: () => lsGet('dbx_appkey', '') || 'tyguvb75hzuwg6y', // App key pública (OAuth PKCE, sense secret)
  redirect: () => location.origin + location.pathname.replace(/index\.html$/, ''),
  connectat: () => !!lsGet('dbx_refresh', null),

  async login() {
    const key = DBX.appKey();
    if (!key) { alert('Primer escriu l\'App key de Dropbox a Ajustos.'); return; }
    const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    sessionStorage.setItem('pkce_verifier', verifier);
    const p = new URLSearchParams({
      client_id: key, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256',
      redirect_uri: DBX.redirect(), token_access_type: 'offline',
    });
    location.href = 'https://www.dropbox.com/oauth2/authorize?' + p;
  },

  async completaLogin() {
    const p = new URLSearchParams(location.search);
    const code = p.get('code');
    if (!code) return false;
    history.replaceState(null, '', DBX.redirect());
    const verifier = sessionStorage.getItem('pkce_verifier');
    const r = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      body: new URLSearchParams({ code, grant_type: 'authorization_code', client_id: DBX.appKey(), redirect_uri: DBX.redirect(), code_verifier: verifier }),
    });
    if (!r.ok) throw new Error('Login de Dropbox fallit: ' + await r.text());
    const j = await r.json();
    lsSet('dbx_refresh', j.refresh_token);
    lsSet('dbx_access', j.access_token);
    lsSet('dbx_exp', Date.now() + (j.expires_in - 60) * 1000);
    return true;
  },

  logout() { ['dbx_refresh', 'dbx_access', 'dbx_exp', 'preses_cursor'].forEach((k) => localStorage.removeItem(k)); },

  async token() {
    if (lsGet('dbx_access', null) && Date.now() < lsGet('dbx_exp', 0)) return lsGet('dbx_access');
    const rt = lsGet('dbx_refresh', null);
    if (!rt) throw new Error('No connectat a Dropbox');
    const r = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: rt, client_id: DBX.appKey() }),
    });
    if (!r.ok) { if (r.status === 400 || r.status === 401) DBX.logout(); throw new Error('Cal tornar a connectar Dropbox'); }
    const j = await r.json();
    lsSet('dbx_access', j.access_token);
    lsSet('dbx_exp', Date.now() + (j.expires_in - 60) * 1000);
    return j.access_token;
  },

  async rpc(ruta, cos) {
    const r = await fetch('https://api.dropboxapi.com/2/' + ruta, {
      method: 'POST', headers: { Authorization: 'Bearer ' + await DBX.token(), 'Content-Type': 'application/json' },
      body: JSON.stringify(cos ?? null),
    });
    const text = await r.text();
    const j = text ? JSON.parse(text) : null;
    if (!r.ok) { const e = new Error(j?.error_summary || r.statusText); e.dbx = j; e.status = r.status; throw e; }
    return j;
  },

  async baixa(path) { // -> {text, rev} o null si no existeix
    const r = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST', headers: { Authorization: 'Bearer ' + await DBX.token(), 'Dropbox-API-Arg': argHeader({ path }) },
    });
    if (r.status === 409) return null;
    if (!r.ok) throw new Error('Error baixant ' + path + ': ' + r.status);
    const meta = JSON.parse(r.headers.get('Dropbox-API-Result') || '{}');
    return { text: await r.text(), rev: meta.rev };
  },

  async puja(path, contingut, mode = 'overwrite', autorename = false) {
    const r = await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + await DBX.token(), 'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': argHeader({ path, mode, autorename, mute: true }),
      },
      body: contingut,
    });
    const text = await r.text();
    if (!r.ok) { const e = new Error('Error pujant ' + path + ': ' + text); e.status = r.status; e.cos = text; throw e; }
    return JSON.parse(text);
  },

  async llista(path, recursive = false) {
    let res;
    try { res = await DBX.rpc('files/list_folder', { path, recursive, limit: 2000 }); }
    catch (e) { if (e.status === 409) return []; throw e; }
    const ent = [...res.entries];
    while (res.has_more) { res = await DBX.rpc('files/list_folder/continue', { cursor: res.cursor }); ent.push(...res.entries); }
    return ent;
  },

  async enllacTemporal(path) { return (await DBX.rpc('files/get_temporary_link', { path })).link; },
  async mou(from, to) { return DBX.rpc('files/move_v2', { from_path: from, to_path: to, autorename: true }); },
};
function b64url(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function argHeader(obj) { return JSON.stringify(obj).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); }

/* ---------- estat ---------- */
const S = {
  ajustos: lsGet('cache_ajustos', structuredClone(AJUSTOS_DEFECTE)),
  mesures: lsGet('cache_mesures', []),
  preses: lsGet('cache_preses', {}), // clau -> {clau, data, hora, medId, estat, resposta, origen}
  cua: lsGet('cua_operacions', []),  // operacions sobre mesures pendents de pujar (fora de línia)
  avisats: lsGet('avisats', {}),
};
function desaCache() {
  lsSet('cache_ajustos', S.ajustos); lsSet('cache_mesures', S.mesures);
  lsSet('cache_preses', S.preses); lsSet('cua_operacions', S.cua); lsSet('avisats', S.avisats);
}
function completaAjustos(a) {
  const o = { ...structuredClone(AJUSTOS_DEFECTE), ...(a || {}) };
  o.llindars = { ...AJUSTOS_DEFECTE.llindars, ...((a || {}).llindars || {}) };
  o.medicaments = (o.medicaments || []).map((m) => ({ id: m.id || slug(m.nom), nom: m.nom || '', dosi: m.dosi || '', hores: m.hores || [], actiu: m.actiu !== false }));
  return o;
}

/* ---------- sincronització ---------- */
let sincronitzant = false;
async function sincronitza() {
  if (!DBX.connectat() || sincronitzant) { pinta(); return; }
  sincronitzant = true; estatSync('Sincronitzant…');
  try {
    const aj = await DBX.baixa(RUTES.ajustos);
    if (aj) S.ajustos = completaAjustos(JSON.parse(aj.text));
    else await desaAjustosDropbox();
    await incorporaEntrades();
    await aplicaCua();
    await llegeixPreses();
    S.ultimaSync = Date.now();
    desaCache();
    estatSync('Sincronitzat ' + ara().toLocaleTimeString('ca-ES', { hour: '2-digit', minute: '2-digit' }));
  } catch (e) {
    console.error(e); estatSync('Error: ' + e.message);
  } finally { sincronitzant = false; pinta(); }
}
function estatSync(t) { $('#sync-estat').textContent = t; }

// Read-modify-write de mesures.csv amb control de revisió (evita trepitjar canvis de la skill).
async function modificaMesures(fn) {
  for (let intent = 0; intent < 4; intent++) {
    const f = await DBX.baixa(RUTES.mesures);
    let files = f ? csvParse(f.text).map(normalitzaMesura) : [];
    const res = fn(files);
    if (res === false) { S.mesures = files; return; }
    files = res.sort((a, b) => a.data_hora.localeCompare(b.data_hora));
    const mode = !f ? { '.tag': 'add' } : f.rev ? { '.tag': 'update', update: f.rev } : 'overwrite';
    try {
      await DBX.puja(RUTES.mesures, csvStringify(files, COLS_MESURES), mode);
      S.mesures = files; return;
    } catch (e) { if (e.status !== 409) throw e; } // conflicte: hi ha una versió nova, torna-ho a provar
  }
  throw new Error('No s\'ha pogut desar mesures.csv (conflicte repetit)');
}
function aplicaOps(files, ops) {
  for (const op of ops) {
    const i = files.findIndex((x) => x.id === op.fila?.id || x.id === op.id);
    if (op.tipus === 'upsert') { if (i >= 0) files[i] = op.fila; else files.push(op.fila); }
    if (op.tipus === 'esborra' && i >= 0) files.splice(i, 1);
  }
  return files;
}
async function aplicaCua() {
  if (!S.cua.length) { await modificaMesures(() => false); return; }
  const ops = [...S.cua];
  await modificaMesures((files) => aplicaOps(files, ops));
  S.cua = S.cua.slice(ops.length);
}
async function operaMesura(op) {
  S.cua.push(op);
  S.mesures = aplicaOps([...S.mesures], [op]).sort((a, b) => a.data_hora.localeCompare(b.data_hora));
  desaCache(); pinta();
  if (DBX.connectat()) { try { await aplicaCua(); desaCache(); pinta(); } catch (e) { estatSync('Pendent de pujar: ' + e.message); } }
}

// Lectures noves que la skill ha deixat a /entrades/*.csv
async function incorporaEntrades() {
  const ent = (await DBX.llista(RUTES.entrades)).filter((e) => e['.tag'] === 'file' && /\.csv$/i.test(e.name));
  if (!ent.length) return;
  const noves = [];
  for (const e of ent) { const f = await DBX.baixa(e.path_lower); if (f) noves.push(...csvParse(f.text).map(normalitzaMesura)); }
  await modificaMesures((files) => {
    const ids = new Set(files.map((x) => x.id));
    const fotos = new Set(files.map((x) => x.foto).filter(Boolean));
    for (const n of noves) if (!ids.has(n.id) && !(n.foto && fotos.has(n.foto))) { files.push(n); ids.add(n.id); if (n.foto) fotos.add(n.foto); }
    return files;
  });
  for (const e of ent) await DBX.mou(e.path_lower, `${RUTES.processades}/${e.name}`);
}

async function llegeixPreses() {
  const ent = await DBX.llista(RUTES.preses, true);
  const nou = {};
  for (const e of ent) {
    if (e['.tag'] !== 'file') continue;
    const m = RE_PRESA.exec(e.name);
    if (!m) continue;
    const [, data, hhmm, medId, estat, resp, origen] = m;
    const clau = `${data}_${hhmm}_${medId}`;
    const reg = { clau, data, hora: `${hhmm.slice(0, 2)}:${hhmm.slice(2)}`, medId, estat, resposta: `${resp.slice(0, 2)}:${resp.slice(2)}`, origen, mod: e.server_modified };
    if (!nou[clau] || nou[clau].mod < reg.mod) nou[clau] = reg; // l'última resposta mana
  }
  S.preses = nou;
}

async function registraPresa(clau, estat, origen = 'web') {
  const [data, hhmm, medId] = clau.split('_');
  const d = ara();
  const resp = pad(d.getHours()) + pad(d.getMinutes());
  const reg = { clau, data, hora: `${hhmm.slice(0, 2)}:${hhmm.slice(2)}`, medId, estat, resposta: `${resp.slice(0, 2)}:${resp.slice(2)}`, origen, mod: d.toISOString() };
  S.preses[clau] = reg; desaCache(); pinta();
  const nom = `${clau}__${estat}__${resp}__${origen}.json`;
  const cos = JSON.stringify({ clau, medicament: medId, prevista: `${data}T${reg.hora}`, estat, resposta: dataHoraLocal(d), origen }, null, 1);
  try { await DBX.puja(`${RUTES.preses}/${data}/${nom}`, cos, 'add', true); }
  catch (e) { estatSync('Error desant la presa: ' + e.message); }
}

async function desaAjustosDropbox() {
  S.ajustos.ha_pauta = pautaHA(S.ajustos);
  await DBX.puja(RUTES.ajustos, JSON.stringify(S.ajustos, null, 2));
}

// Pauta compacta per a Home Assistant (input_text, màx. 255 caràcters):
// "interval|max|marge|HH:MM=medId=Nom dosi;HH:MM=..."
function pautaHA(a) {
  const preses = [];
  for (const m of a.medicaments) if (m.actiu) for (const h of m.hores) preses.push([h, m.id, `${m.nom} ${m.dosi}`.trim()]);
  preses.sort((x, y) => x[0].localeCompare(y[0]));
  const cap = `${a.interval_recordatori_min}|${a.max_recordatoris}|${a.marge_minuts}|`;
  let maxNom = 40, s;
  do { s = cap + preses.map(([h, id, n]) => `${h}=${id}=${n.slice(0, maxNom).replace(/[;=|]/g, ' ')}`).join(';'); maxNom -= 4; } while (s.length > 255 && maxNom > 0);
  return s.slice(0, 255);
}

/* ---------- preses del dia ---------- */
function presesDelDia(dia = dataISO(ara())) {
  const out = [];
  for (const m of S.ajustos.medicaments) {
    if (!m.actiu) continue;
    for (const h of m.hores) {
      const clau = `${dia}_${h.replace(':', '')}_${m.id}`;
      out.push({ clau, hora: h, med: m, reg: S.preses[clau] });
    }
  }
  return out.sort((a, b) => a.hora.localeCompare(b.hora));
}
function minutsDes(dia, hora) { return (ara() - parseLocal(`${dia}T${hora}`)) / 60000; }
function aTemps(reg) {
  if (!reg || reg.estat !== 'presa') return null;
  const dif = Math.abs((parseLocal(`${reg.data}T${reg.resposta}`) - parseLocal(`${reg.data}T${reg.hora}`)) / 60000);
  return dif <= S.ajustos.marge_minuts;
}

// Recordatoris des de la web (només funciona amb la web oberta; amb l'app tancada ho fa Home Assistant)
function revisaRecordatoris() {
  const a = S.ajustos;
  if (!a.avisos_web) return;
  const dia = dataISO(ara());
  for (const p of presesDelDia(dia)) {
    if (p.reg) continue;
    const min = minutsDes(dia, p.hora);
    if (min < 0) continue;
    const n = Math.floor(min / Math.max(1, a.interval_recordatori_min)); // 0 = avís inicial, 1.. = recordatoris
    if (n > a.max_recordatoris) {
      // Només si les preses s'han llegit de Dropbox fa poc (per no tapar una resposta feta des de Home Assistant)
      const limit = parseLocal(`${dia}T${p.hora}`).getTime() + (a.max_recordatoris + 1) * a.interval_recordatori_min * 60e3;
      if (!a.home_assistant && DBX.connectat() && S.ultimaSync > limit) registraPresa(p.clau, 'oblidada', 'web');
      continue;
    }
    if ((S.avisats[p.clau] ?? -1) >= n) continue;
    S.avisats[p.clau] = n; desaCache();
    notifica(`💊 ${p.med.nom} ${p.med.dosi}`, n === 0 ? `Toca a les ${p.hora}. Te l'has pres?` : `Recordatori ${n}/${a.max_recordatoris}: encara no consta la presa de les ${p.hora}.`, p.clau);
  }
}
async function notifica(titol, cos, tag) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  const reg = await navigator.serviceWorker?.getRegistration();
  const opts = { body: cos, tag, renotify: true, icon: 'icons/icon-192.png', data: { clau: tag },
    actions: [{ action: 'presa', title: 'Sí' }, { action: 'no_presa', title: 'No' }] };
  if (reg) reg.showNotification(titol, opts); else new Notification(titol, { body: cos, tag });
}

/* ---------- alertes ---------- */
function calculaAlertes() {
  const L = S.ajustos.llindars, out = [];
  const conf = S.mesures.filter((m) => m.estat === 'confirmat');
  const ult = conf[conf.length - 1];
  if (ult) {
    const s = +ult.sistolica, d = +ult.diastolica, p = num(ult.pols);
    if (s >= L.sis_molt_alta || d >= L.dia_molt_alta) out.push(['greu', `Última mesura molt alta (${s}/${d}). Repeteix-la en repòs i, si es manté, consulta el metge.`]);
    else if (s >= L.sis_alta || d >= L.dia_alta) out.push(['', `Última mesura per sobre del llindar (${s}/${d}; llindar ${L.sis_alta}/${L.dia_alta}).`]);
    if (s <= L.sis_baixa || d <= L.dia_baixa) out.push(['', `Última mesura baixa (${s}/${d}).`]);
    if (p != null && (p >= L.pols_alt || p <= L.pols_baix)) out.push(['', `Pols fora de rang a l'última mesura (${p}/min).`]);
  }
  const avui = dataISO(ara());
  const nAvui = S.mesures.filter((m) => m.data_hora.startsWith(avui)).length;
  if (nAvui > L.max_mesures_dia) out.push(['', `Avui ja portes ${nAvui} mesures (màxim ${L.max_mesures_dia}). Mesurar massa sovint altera els valors.`]);
  const fa1h = ara() - 3600e3;
  const nHora = S.mesures.filter((m) => parseLocal(m.data_hora) >= fa1h).length;
  if (nHora > L.max_mesures_hora) out.push(['', `${nHora} mesures en l'última hora (màxim ${L.max_mesures_hora}). Deixa reposar el braç uns minuts entre mesures.`]);
  const set = conf.filter((m) => parseLocal(m.data_hora) >= ara() - 7 * 864e5);
  if (set.length >= 3) {
    const ms = mitjana(set.map((m) => +m.sistolica)), md = mitjana(set.map((m) => +m.diastolica));
    if (ms >= L.sis_alta || md >= L.dia_alta) out.push(['', `Mitjana dels últims 7 dies alta: ${Math.round(ms)}/${Math.round(md)}.`]);
  }
  const oblidades = Object.values(S.preses).filter((r) => r.estat === 'oblidada' && r.data === avui);
  if (oblidades.length) out.push(['', `Avui hi ha ${oblidades.length} presa(es) de medicació marcada(es) com a oblidada(es).`]);
  if (!DBX.connectat()) out.push(['', 'No estàs connectat a Dropbox. Ves a Ajustos per connectar-te.']);
  return out;
}
const mitjana = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

/* ---------- pintar ---------- */
function pinta() {
  $('#alertes').innerHTML = calculaAlertes().map(([c, t]) => `<div class="alerta ${c}">${esc(t)}</div>`).join('');
  pintaAvui(); pintaGrafiques(); pintaHistorial(); pintaAjustos();
}
function esAlta(m) { const L = S.ajustos.llindars; return +m.sistolica >= L.sis_alta || +m.diastolica >= L.dia_alta; }

function pintaAvui() {
  const conf = S.mesures.filter((m) => m.estat === 'confirmat');
  const u = conf[conf.length - 1];
  $('#ultima').innerHTML = u
    ? `<span class="valor">${esc(u.sistolica)}/${esc(u.diastolica)}</span><span class="pols">♥ ${esc(u.pols || '–')}/min</span>${esAlta(u) ? '<span class="etiqueta e-alta">alta</span>' : ''}<span class="quan">${esc(fmtData(u.data_hora))}${u.comentari ? ' · ' + esc(u.comentari) : ''}</span>`
    : 'Encara no hi ha mesures.';

  const dia = dataISO(ara());
  const pd = presesDelDia(dia);
  $('#preses-avui').innerHTML = pd.length ? pd.map((p) => {
    const r = p.reg;
    let est;
    if (r) est = `<span class="etiqueta e-${r.estat}">${ESTATS_PRESA[r.estat]} ${r.estat === 'presa' ? r.resposta : ''}${r.estat === 'presa' && !aTemps(r) ? ' (fora de marge)' : ''}</span>`;
    else if (minutsDes(dia, p.hora) < 0) est = '<span class="etiqueta">Programada</span>';
    else est = '<span class="etiqueta e-pendent">Pendent</span>';
    return `<li><span><b>${esc(p.hora)}</b> · ${esc(p.med.nom)} ${esc(p.med.dosi)}</span><span class="botons">${est}
      <button class="ok" data-presa="${p.clau}" data-estat="presa">Sí</button><button class="secundari" data-presa="${p.clau}" data-estat="no_presa">No</button></span></li>`;
  }).join('') : '<li>No hi ha medicació configurada. Afegeix-la a Ajustos.</li>';

  const pend = S.mesures.filter((m) => m.estat === 'pendent');
  $('#card-pendents').hidden = !pend.length;
  $('#pendents').innerHTML = pend.map((m) => `<li><span>${esc(fmtData(m.data_hora))} · <b>${esc(m.sistolica || '?')}/${esc(m.diastolica || '?')}</b> ♥ ${esc(m.pols || '?')}${m.comentari ? ' · ' + esc(m.comentari) : ''}</span>
    <button class="primari" data-edita="${esc(m.id)}">Revisa</button></li>`).join('');
}

function filtraPeriode(llista, camp) {
  const dies = +$('#sel-periode').value;
  if (!dies) return llista;
  const des = ara() - dies * 864e5;
  return llista.filter((x) => parseLocal(x[camp]) >= des);
}

function pintaGrafiques() {
  const L = S.ajustos.llindars;
  const dades = filtraPeriode(S.mesures.filter((m) => m.estat === 'confirmat'), 'data_hora');
  $('#grafica').innerHTML = dades.length ? grafSVG(dades, L) : '<div class="buit">No hi ha mesures en aquest període.</div>';
  const mati = dades.filter((m) => parseLocal(m.data_hora).getHours() < 13);
  const vespre = dades.filter((m) => parseLocal(m.data_hora).getHours() >= 13);
  const mt = (l) => (l.length ? `${Math.round(mitjana(l.map((m) => +m.sistolica)))}/${Math.round(mitjana(l.map((m) => +m.diastolica)))}` : '–');
  const pAltes = dades.length ? Math.round(100 * dades.filter(esAlta).length / dades.length) : 0;
  const pols = dades.map((m) => num(m.pols)).filter((x) => x != null);
  $('#resum').innerHTML = `
    <div>Mesures<b>${dades.length}</b></div>
    <div>Mitjana<b>${mt(dades)}</b></div>
    <div>Matí<b>${mt(mati)}</b></div>
    <div>Tarda/vespre<b>${mt(vespre)}</b></div>
    <div>Pols mitjà<b>${pols.length ? Math.round(mitjana(pols)) : '–'}</b></div>
    <div>Per sobre del llindar<b>${pAltes}%</b></div>`;
  const regs = filtraPeriode(Object.values(S.preses).map((r) => ({ ...r, dh: `${r.data}T${r.hora}` })), 'dh');
  const c = { atemps: 0, fora: 0, no_presa: 0, oblidada: 0 };
  regs.forEach((r) => { if (r.estat === 'presa') aTemps(r) ? c.atemps++ : c.fora++; else c[r.estat]++; });
  const tot = regs.length;
  $('#compliment').innerHTML = tot ? `<div class="resum">
    <div>Preses a temps<b>${c.atemps} (${Math.round(100 * c.atemps / tot)}%)</b></div>
    <div>Fora de marge<b>${c.fora}</b></div><div>No preses<b>${c.no_presa}</b></div><div>Oblidades<b>${c.oblidada}</b></div></div>`
    : '<p class="nota">Encara no hi ha registres de medicació en aquest període.</p>';
}

function grafSVG(dades, L) {
  const W = 800, H = 320, m = { e: 40, d: 12, t: 12, b: 34 };
  const xs = dades.map((d) => parseLocal(d.data_hora).getTime());
  let x0 = Math.min(...xs), x1 = Math.max(...xs);
  if (x1 - x0 < 864e5) { x0 -= 432e5; x1 += 432e5; }
  const vals = dades.flatMap((d) => [+d.sistolica, +d.diastolica, num(d.pols)]).filter((v) => v != null);
  const y0 = Math.min(50, ...vals) - 5, y1 = Math.max(160, L.sis_alta + 10, ...vals) + 5;
  const X = (t) => m.e + (t - x0) / (x1 - x0) * (W - m.e - m.d);
  const Y = (v) => H - m.b - (v - y0) / (y1 - y0) * (H - m.t - m.b);
  const linia = (camp) => dades.map((d, i) => (num(d[camp]) == null ? '' : `${i && num(dades[i - 1][camp]) != null ? 'L' : 'M'}${X(xs[i]).toFixed(1)},${Y(+d[camp]).toFixed(1)}`)).join('');
  const punts = (camp, col) => dades.map((d, i) => (num(d[camp]) == null ? '' : `<circle cx="${X(xs[i]).toFixed(1)}" cy="${Y(+d[camp]).toFixed(1)}" r="3" fill="${col}"><title>${esc(fmtData(d.data_hora))}: ${d.sistolica}/${d.diastolica} ♥${d.pols || '–'}</title></circle>`)).join('');
  let eixY = '';
  for (let v = Math.ceil(y0 / 20) * 20; v <= y1; v += 20) eixY += `<line x1="${m.e}" x2="${W - m.d}" y1="${Y(v)}" y2="${Y(v)}" stroke="currentColor" stroke-opacity=".08"/><text x="${m.e - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="11" fill="currentColor" fill-opacity=".6">${v}</text>`;
  let eixX = '';
  const n = 5;
  for (let i = 0; i <= n; i++) { const t = x0 + (x1 - x0) * i / n; const d = new Date(t); eixX += `<text x="${X(t)}" y="${H - 12}" text-anchor="middle" font-size="11" fill="currentColor" fill-opacity=".6">${d.getDate()}/${d.getMonth() + 1}</text>`; }
  const llindar = (v, col) => `<line x1="${m.e}" x2="${W - m.d}" y1="${Y(v)}" y2="${Y(v)}" stroke="${col}" stroke-dasharray="6 4" stroke-opacity=".6"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gràfica de pressió arterial">
    ${eixY}${eixX}${llindar(L.sis_alta, 'var(--sis)')}${llindar(L.dia_alta, 'var(--dia)')}
    <path d="${linia('pols')}" fill="none" stroke="var(--pols)" stroke-width="1.5" stroke-dasharray="3 3"/>
    <path d="${linia('sistolica')}" fill="none" stroke="var(--sis)" stroke-width="2"/>
    <path d="${linia('diastolica')}" fill="none" stroke="var(--dia)" stroke-width="2"/>
    ${punts('sistolica', 'var(--sis)')}${punts('diastolica', 'var(--dia)')}
    <g font-size="12" fill="currentColor"><circle cx="${m.e + 10}" cy="14" r="4" fill="var(--sis)"/><text x="${m.e + 18}" y="18">Sistòlica</text>
    <circle cx="${m.e + 95}" cy="14" r="4" fill="var(--dia)"/><text x="${m.e + 103}" y="18">Diastòlica</text>
    <circle cx="${m.e + 185}" cy="14" r="4" fill="var(--pols)"/><text x="${m.e + 193}" y="18">Pols</text></g>
  </svg>`;
}

function pintaHistorial() {
  const ms = [...S.mesures].reverse();
  $('#taula-mesures').innerHTML = '<tr><th>Data</th><th>SYS</th><th>DIA</th><th>Pols</th><th>Estat</th><th>Comentari</th></tr>' +
    ms.map((m) => `<tr class="clic" data-edita="${esc(m.id)}"><td>${esc(fmtData(m.data_hora))}</td><td class="${+m.sistolica >= S.ajustos.llindars.sis_alta ? 'alt' : ''}">${esc(m.sistolica)}</td>
      <td class="${+m.diastolica >= S.ajustos.llindars.dia_alta ? 'alt' : ''}">${esc(m.diastolica)}</td><td>${esc(m.pols)}</td>
      <td>${m.estat === 'pendent' ? '<span class="etiqueta e-pendent">pendent</span>' : '✓'}</td><td>${esc(m.comentari)}${m.foto ? ' 📷' : ''}</td></tr>`).join('');
  const nomMed = (id) => { const m = S.ajustos.medicaments.find((x) => x.id === id); return m ? `${m.nom} ${m.dosi}` : id; };
  const ps = Object.values(S.preses).sort((a, b) => (b.data + b.hora).localeCompare(a.data + a.hora));
  $('#taula-preses').innerHTML = '<tr><th>Data</th><th>Hora</th><th>Medicament</th><th>Estat</th><th>Resposta</th><th>Origen</th></tr>' +
    ps.map((r) => `<tr><td>${esc(r.data)}</td><td>${esc(r.hora)}</td><td>${esc(nomMed(r.medId))}</td><td><span class="etiqueta e-${r.estat}">${ESTATS_PRESA[r.estat]}</span>${r.estat === 'presa' && !aTemps(r) ? ' fora de marge' : ''}</td><td>${esc(r.resposta)}</td><td>${esc(r.origen)}</td></tr>`).join('');
}

/* ---------- ajustos ---------- */
const CAMPS = [
  ['#a-marge', 'marge_minuts'], ['#a-interval', 'interval_recordatori_min'], ['#a-maxrec', 'max_recordatoris'],
  ['#a-sis-alta', 'llindars.sis_alta'], ['#a-dia-alta', 'llindars.dia_alta'], ['#a-sis-molt', 'llindars.sis_molt_alta'],
  ['#a-dia-molt', 'llindars.dia_molt_alta'], ['#a-sis-baixa', 'llindars.sis_baixa'], ['#a-dia-baixa', 'llindars.dia_baixa'],
  ['#a-pols-alt', 'llindars.pols_alt'], ['#a-pols-baix', 'llindars.pols_baix'], ['#a-max-dia', 'llindars.max_mesures_dia'], ['#a-max-hora', 'llindars.max_mesures_hora'],
];
let ajustosEditant = false;
function pintaAjustos() {
  $('#dbx-estat').textContent = DBX.connectat() ? 'Connectat a Dropbox (carpeta Apps/SalutApp).' : 'No connectat.';
  $('#versio').textContent = 'v' + VERSIO;
  if (ajustosEditant) return; // no trepitgem el que s'està escrivint
  $('#a-appkey').value = DBX.appKey();
  const a = S.ajustos;
  for (const [sel, ruta] of CAMPS) $(sel).value = ruta.split('.').reduce((o, k) => o?.[k], a) ?? '';
  $('#a-notif-web').checked = !!a.avisos_web;
  $('#a-ha').checked = !!a.home_assistant;
  $('#a-meds').innerHTML = a.medicaments.map((m, i) => `<div class="med" data-i="${i}">
    <div class="graella"><label>Nom <input data-c="nom" value="${esc(m.nom)}"></label><label>Dosi <input data-c="dosi" value="${esc(m.dosi)}" placeholder="10 mg"></label></div>
    <label>Hores (separades per comes) <input data-c="hores" value="${esc(m.hores.join(', '))}" placeholder="08:00, 21:00"></label>
    <div class="fila"><label class="check"><input type="checkbox" data-c="actiu" ${m.actiu ? 'checked' : ''}> Actiu</label>
    <button class="perill" data-treu="${i}">Treu</button></div></div>`).join('') || '<p class="nota">Cap medicament.</p>';
}
function llegeixFormAjustos(perDesar = true) {
  const a = structuredClone(S.ajustos);
  for (const [sel, ruta] of CAMPS) {
    const v = num($(sel).value); if (v == null) continue;
    const [k1, k2] = ruta.split('.'); if (k2) a[k1][k2] = v; else a[k1] = v;
  }
  a.avisos_web = $('#a-notif-web').checked;
  a.home_assistant = $('#a-ha').checked;
  a.medicaments = [...document.querySelectorAll('#a-meds .med')].map((el) => {
    const g = (c) => el.querySelector(`[data-c="${c}"]`);
    const prev = S.ajustos.medicaments[+el.dataset.i] || {};
    const hores = g('hores').value.split(/[,\s]+/).map((h) => h.trim()).filter(Boolean).map((h) => {
      const mm = /^(\d{1,2})[:.h]?(\d{2})?$/.exec(h); return mm ? `${pad(+mm[1])}:${mm[2] || '00'}` : null;
    }).filter((h) => h && +h.slice(0, 2) < 24 && +h.slice(3) < 60);
    const nom = g('nom').value.trim();
    return { id: prev.id || slug(nom), nom, dosi: g('dosi').value.trim(), hores: [...new Set(hores)].sort(), actiu: g('actiu').checked };
  }).filter((m) => m.nom || !perDesar);
  // ids únics
  const vistos = new Set();
  a.medicaments.forEach((m) => { let id = m.id, k = 2; while (vistos.has(id)) id = `${m.id}-${k++}`; m.id = id; vistos.add(id); });
  return a;
}

/* ---------- diàleg de mesura ---------- */
let editantId = null;
async function obreMesura(id) {
  const m = S.mesures.find((x) => x.id === id);
  editantId = m ? m.id : null;
  $('#dlg-mesura-titol').textContent = m ? (m.estat === 'pendent' ? 'Confirma la lectura' : 'Edita la mesura') : 'Nova mesura';
  $('#m-data').value = m ? m.data_hora : dataHoraLocal(ara());
  $('#m-sis').value = m?.sistolica || ''; $('#m-dia').value = m?.diastolica || ''; $('#m-pols').value = m?.pols || '';
  $('#m-com').value = m?.comentari || '';
  $('#m-esborra').hidden = !m;
  const img = $('#dlg-foto'); img.hidden = true; img.removeAttribute('src');
  $('#dlg-mesura').showModal();
  if (m?.foto && DBX.connectat()) {
    try { img.src = await DBX.enllacTemporal(`${RUTES.fotos}/${m.foto}`); img.hidden = false; } catch { /* sense foto */ }
  }
}
function tancaMesura(valor) {
  if (valor === 'cancel' || !valor) return;
  const prev = S.mesures.find((x) => x.id === editantId);
  if (valor === 'esborra') {
    if (prev && confirm('Segur que vols esborrar aquesta mesura?')) operaMesura({ tipus: 'esborra', id: prev.id });
    return;
  }
  const fila = normalitzaMesura({
    ...(prev || {}), id: prev?.id || nouId('m'), data_hora: $('#m-data').value, sistolica: $('#m-sis').value,
    diastolica: $('#m-dia').value, pols: $('#m-pols').value, comentari: $('#m-com').value.trim(), estat: 'confirmat',
  });
  operaMesura({ tipus: 'upsert', fila });
}

/* ---------- informe i exportació ---------- */
function descarrega(nom, text, tipus) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: tipus }));
  a.download = nom; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function informe() {
  const L = S.ajustos.llindars;
  const dades = filtraPeriode(S.mesures.filter((m) => m.estat === 'confirmat'), 'data_hora');
  const periode = $('#sel-periode').selectedOptions[0].textContent;
  const meds = S.ajustos.medicaments.filter((m) => m.actiu).map((m) => `<li>${esc(m.nom)} ${esc(m.dosi)} — ${esc(m.hores.join(', '))}</li>`).join('');
  const w = window.open('', '_blank');
  w.document.write(`<!DOCTYPE html><html lang="ca"><head><meta charset="utf-8"><title>Informe de pressió arterial</title>
  <style>body{font-family:system-ui,sans-serif;margin:2rem;color:#111;--sis:#c2410c;--dia:#1d4ed8;--pols:#6b7280}table{border-collapse:collapse;width:100%;font-size:12px}
  td,th{border-bottom:1px solid #ddd;padding:3px 6px;text-align:left}.alt{color:#b91c1c;font-weight:600}.resum{display:flex;gap:1.5rem;flex-wrap:wrap}
  .resum div b{display:block;font-size:1.2rem}svg{width:100%;max-width:800px}@media print{button{display:none}}</style></head><body>
  <button onclick="print()">Imprimeix / desa en PDF</button>
  <h1>Informe de pressió arterial</h1>
  <p>Període: ${esc(periode)} · Generat el ${esc(ara().toLocaleString('ca-ES'))} · Aparell: Omron M3 Intellisense</p>
  <h2>Medicació actual</h2><ul>${meds || '<li>—</li>'}</ul>
  <h2>Resum</h2>${$('#resum').outerHTML}<h3>Compliment de la medicació</h3>${$('#compliment').innerHTML}
  <h2>Evolució</h2>${dades.length ? grafSVG(dades, L) : ''}
  <h2>Mesures</h2><table><tr><th>Data i hora</th><th>SYS</th><th>DIA</th><th>Pols</th><th>Comentari</th></tr>
  ${dades.map((m) => `<tr><td>${esc(fmtData(m.data_hora))}</td><td class="${+m.sistolica >= L.sis_alta ? 'alt' : ''}">${esc(m.sistolica)}</td><td class="${+m.diastolica >= L.dia_alta ? 'alt' : ''}">${esc(m.diastolica)}</td><td>${esc(m.pols)}</td><td>${esc(m.comentari)}</td></tr>`).join('')}
  </table></body></html>`);
  w.document.close();
}

/* ---------- foto ---------- */
async function pujaFoto(file) {
  if (!DBX.connectat()) { alert('Connecta primer Dropbox a Ajustos.'); return; }
  const d = ara();
  const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
  const nom = `${dataISO(d).replace(/-/g, '')}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.${ext}`;
  estatSync('Pujant foto…');
  try { await DBX.puja(`${RUTES.fotos}/${nom}`, file, 'add', true); estatSync('Foto desada. Llença la skill per llegir-la.'); }
  catch (e) { estatSync('Error pujant la foto: ' + e.message); }
}

/* ---------- esdeveniments ---------- */
function enllaca() {
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button, .vista').forEach((x) => x.classList.remove('activa'));
    b.classList.add('activa'); $('#' + b.dataset.vista).classList.add('activa');
    if (b.dataset.vista !== 'v-ajustos') ajustosEditant = false;
    window.scrollTo(0, 0);
  }));
  $('#btn-sync').addEventListener('click', sincronitza);
  $('#btn-nova').addEventListener('click', () => obreMesura(null));
  $('#inp-foto').addEventListener('change', (e) => { if (e.target.files[0]) pujaFoto(e.target.files[0]); e.target.value = ''; });
  $('#dlg-mesura').addEventListener('close', () => tancaMesura($('#dlg-mesura').returnValue));
  $('#sel-periode').addEventListener('change', pintaGrafiques);
  document.body.addEventListener('click', (e) => {
    const ed = e.target.closest('[data-edita]'); if (ed) { obreMesura(ed.dataset.edita); return; }
    const pr = e.target.closest('[data-presa]'); if (pr) { registraPresa(pr.dataset.presa, pr.dataset.estat, 'web'); return; }
    const tr = e.target.closest('[data-treu]');
    if (tr) { tr.closest('.med').remove(); ajustosEditant = true; }
  });
  $('#v-ajustos').addEventListener('input', () => { ajustosEditant = true; });
  $('#btn-add-med').addEventListener('click', () => {
    const a = llegeixFormAjustos(false);
    a.medicaments.push({ id: '', nom: '', dosi: '', hores: [], actiu: true });
    S.ajustos = a;
    ajustosEditant = false; pintaAjustos(); ajustosEditant = true;
  });
  $('#btn-desa-ajustos').addEventListener('click', async () => {
    lsSet('dbx_appkey', $('#a-appkey').value.trim());
    S.ajustos = llegeixFormAjustos();
    ajustosEditant = false; desaCache();
    if ($('#a-notif-web').checked && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
    if (DBX.connectat()) { try { await desaAjustosDropbox(); estatSync('Ajustos desats a Dropbox'); } catch (e) { estatSync('Error desant ajustos: ' + e.message); } }
    else estatSync('Ajustos desats en aquest dispositiu');
    pinta();
  });
  $('#btn-login').addEventListener('click', () => { lsSet('dbx_appkey', $('#a-appkey').value.trim()); DBX.login(); });
  $('#btn-logout').addEventListener('click', () => { DBX.logout(); pinta(); });
  $('#btn-token-ha').addEventListener('click', () => {
    const t = lsGet('dbx_refresh', null), pre = $('#token-ha');
    pre.textContent = t ? `dropbox_app_key: ${DBX.appKey()}\ndropbox_refresh_token: ${t}` : 'Connecta primer Dropbox.';
    pre.hidden = !pre.hidden;
  });
  $('#btn-csv').addEventListener('click', () => descarrega(`mesures_${dataISO(ara())}.csv`, csvStringify(S.mesures, COLS_MESURES), 'text/csv'));
  $('#btn-informe').addEventListener('click', informe);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronitza(); });
  navigator.serviceWorker?.addEventListener('message', (e) => { if (e.data?.tipus === 'presa') registraPresa(e.data.clau, e.data.estat, 'web'); });
}

async function inici() {
  S.ajustos = completaAjustos(S.ajustos);
  enllaca();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try { await DBX.completaLogin(); } catch (e) { estatSync(e.message); }
  pinta();
  await sincronitza();
  setInterval(() => { revisaRecordatoris(); pintaAvui(); }, 30e3);
  setInterval(sincronitza, 5 * 60e3);
  revisaRecordatoris();
}

if (typeof module !== 'undefined') module.exports = { csvParse, csvStringify, pautaHA, RE_PRESA, normalitzaMesura, COLS_MESURES };
else inici();
