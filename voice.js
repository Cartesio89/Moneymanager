/* MoneyManager — inserimento vocale (v6.5)
 * 1) voiceParse(): parser italiano a regole (nessuna AI, nessuna rete) — puro, collaudabile in Node
 * 2) interfaccia: microfono (Web Speech API del browser) + campi precompilati e modificabili. Mai salvataggio alla cieca.
 * Frase tipo: «uscita, conto principale, categoria cibo, importo 12 euro e 50, nota pranzo ufficio».
 * Funziona anche a ruota libera («cibo 12 euro pranzo ufficio»): i nomi di conto/categoria vengono cercati nella frase.
 */
(function (root) {
  'use strict';

  const strip = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

  /* ---------- numeri a parole (0 – 999.999) ---------- */
  const U = new Map(Object.entries({ zero: 0, un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20, trenta: 30, quaranta: 40, cinquanta: 50, sessanta: 60, settanta: 70, ottanta: 80, novanta: 90 }));
  const TENS = [['vent', 20], ['trent', 30], ['quarant', 40], ['cinquant', 50], ['sessant', 60], ['settant', 70], ['ottant', 80], ['novant', 90]];
  function wordNum(w) {
    if (!w) return null;
    if (U.has(w)) return U.get(w);
    if (w.indexOf('mille') === 0) { const r = w.slice(5); if (!r) return 1000; const x = wordNum(r); return x == null || x >= 1000 ? null : 1000 + x; }
    const im = w.indexOf('mila');
    if (im > 0) { const a = wordNum(w.slice(0, im)); if (a == null || a < 2 || a > 999) return null; const r = w.slice(im + 4); const x = r ? wordNum(r) : 0; return x == null || x >= 1000 ? null : a * 1000 + x; }
    const ic = w.indexOf('cent');
    if (ic >= 0) {
      const h = ic === 0 ? 1 : wordNum(w.slice(0, ic));
      if (h == null || h < 1 || h > 9) return null;
      for (const rest of [w.slice(ic + 5), w.slice(ic + 4)]) { // «cento»+x | «cent»+«ottanta»
        const x = rest ? wordNum(rest) : 0;
        if (x != null && x < 100) return h * 100 + x;
      }
      return null;
    }
    for (const [stem, val] of TENS) {
      if (w.startsWith(stem)) {
        let r = w.slice(stem.length); if (r[0] === 'i' || r[0] === 'a') r = r.slice(1);
        if (!r) return val;
        const u = U.get(r); return u != null && u >= 1 && u <= 9 ? val + u : null;
      }
    }
    return null;
  }
  function canCombine(prev, val) { // «venti»+«cinque», «cento»+«venti», «mille»+«duecento»; non «dodici»+«cinquanta»
    const m = val < 10 ? 10 : val < 100 ? 100 : val < 1000 ? 1000 : 1e9;
    return val < prev && prev % m === 0;
  }

  /* ---------- confronto parole ---------- */
  function lev(a, b) {
    const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  function tokW(a, b) { // a = parola detta, b = parola del nome
    if (a === b) return 1;
    const mn = Math.min(a.length, b.length); if (mn < 4) return 0;
    const d = lev(a, b);
    if (d === 1) return 0.85;
    if (d === 2 && mn >= 8) return 0.75;
    if ((a.length > b.length ? a : b).startsWith(a.length > b.length ? b : a)) return 0.8; // «psicologa» ~ «psico»
    let p = 0; while (p < mn && a[p] === b[p]) p++;
    if (p >= 4 && p >= mn - 1) return 0.76; // «medica» ~ «mediche»
    return 0;
  }
  const NAME_STOP = new Set(['da', 'di', 'a', 'e', 'il', 'la', 'lo', 'le', 'i', 'gli', 'un', 'una', 'al', 'alla', 'con', 'per', 'in', 'su', 'conto', 'me', 'mio', 'mia']);
  function nameToks(name) {
    const all = strip(name).replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
    const f = all.filter((t) => !NAME_STOP.has(t));
    return f.length ? f : all;
  }
  function prepCands(list) { // elimina i doppioni di nome (stesso testo normalizzato)
    const seen = new Set(), out = [];
    for (const it of list || []) {
      const toks = nameToks(it.name), key = toks.join(' ');
      if (!toks.length || seen.has(key)) continue; seen.add(key);
      out.push({ id: it.id, name: it.name, macro: it.macro, toks });
    }
    return out;
  }

  /* ---------- tokenizzazione ---------- */
  function tokenize(text) {
    let s = String(text || '').replace(/€/g, ' euro ').replace(/\beur\b/gi, ' euro ');
    s = s.replace(/\b\d{1,3}(?:\.\d{3})+\b(?!\.\d)/g, (m) => m.replace(/\./g, '')); // 1.234 -> 1234
    s = s.replace(/(\d)[.,](\d)/g, '$1_$2');                                      // 12,50 -> 12_50
    const raw = [], n = [];
    for (const piece of s.split(/[\s'’\-\/]+/)) {
      const p = piece.replace(/^[.,;:!?"“”()]+|[.,;:!?"“”()]+$/g, '');
      const k = strip(p).replace(/[^a-z0-9_]/g, '');
      if (p && k) { raw.push(p.replace(/_/g, ',')); n.push(k); }
    }
    for (let i = 0; i + 2 < n.length; i++) { // «12 virgola 50» -> 12,50
      if (n[i + 1] === 'virgola' && /^\d+$/.test(n[i]) && /^\d+$/.test(n[i + 2])) { n.splice(i, 3, n[i] + '_' + n[i + 2]); raw.splice(i, 3, n[i]); raw[i] = n[i].replace('_', ','); }
    }
    return { raw, n };
  }

  const NOTE_M = new Set(['nota', 'note', 'descrizione', 'commento', 'appunto']);
  const T_EXP = new Set(['uscita', 'uscite', 'pagamento', 'pagato', 'pagati', 'speso', 'spesi', 'addebito', 'costo']);
  const T_INC = new Set(['entrata', 'entrate', 'incasso', 'incassato', 'incassati', 'ricevuto', 'ricevuti', 'accredito', 'guadagnato']);
  const FILL = new Set(['ho', 'fatto', 'fatta', 'registra', 'aggiungi', 'inserisci', 'segna', 'nuova', 'nuovo', 'movimento', 'per', 'di', 'del', 'della', 'dei', 'delle', 'il', 'lo', 'la', 'le', 'i', 'gli', 'un', 'uno', 'una', 'al', 'alla', 'allo', 'ai', 'alle', 'a', 'da', 'in', 'su', 'e', 'euro', 'euri', 'centesimi', 'centesimo', 'importo', 'totale', 'conto', 'categoria', 'speso', 'spesi', 'pagato', 'pagati', 'oggi', 'ieri', 'spesa', 'spese']);
  const MARK = new Set(['conto', 'categoria', 'importo', 'totale', 'prezzo', ...NOTE_M]);
  const isDigits = (t) => /^\d+(_\d+)?$/.test(t);

  /* ---------- importo ---------- */
  function findEntities(n, usable) {
    const ents = [];
    for (let i = 0; i < n.length; i++) {
      if (!usable(i)) continue;
      if (isDigits(n[i])) { ents.push({ s: i, e: i, val: parseFloat(n[i].replace('_', '.')), dec: n[i].includes('_'), digits: true }); continue; }
      let v = wordNum(n[i]); if (v == null) continue;
      if ((n[i] === 'un' || n[i] === 'uno' || n[i] === 'una') && !['euro', 'euri', 'centesimo', 'centesimi'].includes(n[i + 1])) continue; // articolo
      let j = i + 1, e = i;
      for (;;) {
        let k = j; if (n[k] === 'e' && usable(k)) k++;
        const w = usable(k) ? wordNum(n[k]) : null;
        if (w != null && n[k] !== 'un' && n[k] !== 'uno' && n[k] !== 'una' && canCombine(v, w)) { v += w; e = k; j = k + 1; } else break;
      }
      ents.push({ s: i, e, val: v, dec: false, digits: false }); i = e;
    }
    return ents;
  }
  const CENTS = new Set(['centesimi', 'centesimo', 'cent', 'cents']);
  function extractAmount(n, usable) {
    const ents = findEntities(n, usable), consumed = [];
    const eur = (i) => usable(i) && (n[i] === 'euro' || n[i] === 'euri');
    const span = (en) => { for (let q = en.s; q <= en.e; q++) consumed.push(q); };
    for (let k = 0; k < n.length; k++) {
      if (!eur(k)) continue;
      let main = ents.find((en) => en.e === k - 1) || ents.find((en) => en.s === k + 1 && !(n[k + 1] === 'e'));
      if (!main) continue;
      let value = main.val; span(main); consumed.push(k);
      if (main.e === k - 1 && !main.dec) { // «12 euro e 50» / «12 euro e mezzo» / «12 euro 50 centesimi»
        let j = k + 1, hasE = false; if (n[j] === 'e' && usable(j)) { hasE = true; j++; }
        if ((n[j] === 'mezzo' || n[j] === 'mezza') && usable(j)) { value += 0.5; if (hasE) consumed.push(j - 1); consumed.push(j); }
        else {
          const e2 = ents.find((en) => en.s === j && Number.isInteger(en.val) && en.val < 100 && en !== main);
          if (e2) {
            const after = e2.e + 1, last = !Array.from({ length: n.length - after }, (_, q) => after + q).some((q) => usable(q) && !(q in {}));
            const centWord = usable(after) && CENTS.has(n[after]);
            if (hasE || centWord || last) { value += e2.val / 100; if (hasE) consumed.push(j - 1); span(e2); if (centWord) consumed.push(after); }
          }
        }
      }
      return { value: Math.round(value * 100) / 100, status: 'ok', consumed };
    }
    // nessun «euro» agganciato: dopo «importo»/«totale»/«prezzo», poi l'unico numero, poi «X e Y»
    const mi = n.findIndex((t, i) => usable(i) && (t === 'importo' || t === 'totale' || t === 'prezzo'));
    if (mi >= 0) { const en = ents.find((x) => x.s > mi); if (en) { span(en); consumed.push(mi); return { value: en.val, status: 'ok', consumed }; } }
    const digs = ents.filter((en) => en.digits), pool = digs.length ? digs : ents;
    const dec = pool.find((en) => en.dec);
    if (dec) { span(dec); return { value: dec.val, status: 'ok', consumed }; }
    if (pool.length >= 2) {
      const a = pool[0], b = pool[1];
      if (n[a.e + 1] === 'e' && b.s === a.e + 2 && Number.isInteger(a.val) && Number.isInteger(b.val) && b.val < 100) { span(a); span(b); consumed.push(a.e + 1); return { value: a.val + b.val / 100, status: 'ok', consumed }; }
    }
    if (pool.length) { span(pool[0]); return { value: pool[0].val, status: pool.length === 1 ? 'ok' : 'ambiguous', consumed }; }
    return { value: null, status: 'missing', consumed };
  }

  /* ---------- nomi (conto / categoria) ---------- */
  function matchField(cands, spoken, positions, minCov) {
    const scored = [];
    for (const c of cands) {
      const taken = new Set(), used = []; let sum = 0;
      for (const ct of c.toks) {
        let bw = 0, bp = -1;
        for (const p of positions) { if (taken.has(p)) continue; const w = tokW(spoken[p], ct); if (w > bw) { bw = w; bp = p; } }
        if (bp >= 0 && bw >= 0.75) { taken.add(bp); sum += bw; used.push(bp); }
      }
      if (sum > 0) scored.push({ c, cov: sum / c.toks.length, sum, used });
    }
    scored.sort((a, b) => b.cov - a.cov || b.sum - a.sum);
    const ok = scored.filter((x) => x.cov >= minCov - 1e-9);
    if (!ok.length) return { id: null, status: 'missing', alts: [], used: [], cov: 0 };
    const top = ok[0], tie = ok.filter((x) => Math.abs(x.cov - top.cov) < 1e-3 && Math.abs(x.sum - top.sum) < 1e-3);
    if (tie.length > 1) return { id: null, status: 'ambiguous', alts: tie.slice(0, 3).map((x) => x.c.id), used: [], cov: top.cov };
    return { id: top.c.id, name: top.c.name, macro: top.c.macro, status: top.cov >= 0.99 ? 'ok' : 'partial', alts: ok.slice(1, 3).map((x) => x.c.id), used: top.used, cov: top.cov };
  }

  /* ---------- parser principale ---------- */
  function voiceParse(text, ctx) {
    const { raw, n } = tokenize(text);
    const accs = prepCands(ctx.accounts), cats = prepCands(ctx.categories);
    const today = ctx.today;
    const res = { text: String(text || ''), type: 'expense', typeSource: 'default', amountCents: null, amountStatus: 'missing',
      accountId: null, accountStatus: 'missing', accountAlts: [], categoryId: null, categoryStatus: 'missing', categoryAlts: [],
      note: '', date: today, dateWord: null, transfer: false };
    if (!n.length) return res;
    const used = new Set();
    // nota esplicita: tutto ciò che segue il marcatore
    let noteFrom = n.findIndex((t) => NOTE_M.has(t));
    let explicitNote = '';
    if (noteFrom >= 0 && noteFrom < n.length - 1) { explicitNote = raw.slice(noteFrom + 1).join(' '); used.add(noteFrom); for (let i = noteFrom + 1; i < n.length; i++) used.add(i); }
    else noteFrom = -1;
    const lim = noteFrom >= 0 ? noteFrom : n.length;
    const usable = (i) => i < lim && !used.has(i);
    // tipo
    for (let i = 0; i < lim; i++) {
      if (!usable(i)) continue;
      if (n[i] === 'giroconto') { res.transfer = true; used.add(i); continue; }
      if (T_EXP.has(n[i]) || ((n[i] === 'spesa' || n[i] === 'spese') && (i === 0 || n[i - 1] === 'una'))) { if (res.typeSource === 'default') { res.type = 'expense'; res.typeSource = 'said'; } used.add(i); }
      else if (T_INC.has(n[i])) { if (res.typeSource === 'default') { res.type = 'income'; res.typeSource = 'said'; } used.add(i); }
    }
    // data
    for (let i = 0; i < lim; i++) {
      if (!usable(i)) continue;
      const off = n[i] === 'oggi' ? 0 : n[i] === 'ieri' ? -1 : n[i] === 'avantieri' || n[i] === 'altroieri' ? -2 : null;
      if (n[i] === 'altro' && n[i + 1] === 'ieri' && usable(i + 1)) { res.date = shiftDay(today, -2); res.dateWord = 'l’altro ieri'; used.add(i); used.add(i + 1); continue; }
      if (off != null) { res.date = shiftDay(today, off); res.dateWord = n[i] === 'oggi' ? 'oggi' : n[i] === 'ieri' ? 'ieri' : 'l’altro ieri'; used.add(i); }
    }
    // importo
    const am = extractAmount(n, usable);
    am.consumed.forEach((i) => used.add(i));
    if (am.value != null && am.value > 0) { res.amountCents = Math.round(am.value * 100); res.amountStatus = am.status; }
    // conto / categoria con marcatori espliciti (la finestra si ferma al marcatore o al token già usato successivo)
    const accStrict = (i) => { const w = []; for (let p = i + 1; p < Math.min(n.length, i + 5) && usable(p) && !MARK.has(n[p]); p++) w.push(p); const m = matchField(accs, n, w, 0.99); return m.id != null; };
    const marks = [];
    for (let i = 0; i < lim; i++) {
      if (!usable(i)) continue;
      if (n[i] === 'categoria') marks.push({ i, kind: 'cat' });
      else if (n[i] === 'conto') { const prev = marks.length ? marks[marks.length - 1].kind : null; if (prev !== 'cat' || accStrict(i)) marks.push({ i, kind: 'acc' }); }
    }
    const win = (i) => { const w = []; for (let p = i + 1; p < Math.min(lim, i + 7) && usable(p) && !(MARK.has(n[p]) && (n[p] !== 'conto' || marks.some((m) => m.i === p))); p++) w.push(p); return w; };
    let accM = null, catM = null;
    for (const m of marks) {
      used.add(m.i);
      if (m.kind === 'acc' && !accM) { accM = matchField(accs, n, win(m.i), 0.5); }
      if (m.kind === 'cat' && !catM) { catM = matchField(cats, n, win(m.i), 0.5); }
      const r = m.kind === 'acc' ? accM : catM; if (r && r.used) r.used.forEach((p) => used.add(p));
    }
    // ricerca a ruota libera per quello che manca (prova entrambi gli ordini, vince il punteggio totale più alto)
    const free = () => { const out = []; for (let i = 0; i < lim; i++) if (usable(i) && !isDigits(n[i]) && !MARK.has(n[i])) out.push(i); return out; };
    if (!accM && !catM) {
      const A = matchField(accs, n, free(), 0.6);
      const posA = free().filter((p) => !A.used.includes(p));
      const catA = matchField(cats, n, posA, 0.5);
      const C = matchField(cats, n, free(), 0.5);
      const posC = free().filter((p) => !C.used.includes(p));
      const accC = matchField(accs, n, posC, 0.6);
      const totA = (A.id ? A.cov : 0) + (catA.id ? catA.cov : 0), totC = (C.id ? C.cov : 0) + (accC.id ? accC.cov : 0);
      if (totA >= totC) { accM = A; catM = catA; } else { accM = accC; catM = C; }
      accM.used.forEach((p) => used.add(p)); catM.used.forEach((p) => used.add(p));
    } else if (!accM) { accM = matchField(accs, n, free(), 0.6); accM.used.forEach((p) => used.add(p)); }
    else if (!catM) { catM = matchField(cats, n, free(), 0.5); catM.used.forEach((p) => used.add(p)); }
    res.accountId = accM.id; res.accountStatus = accM.status; res.accountAlts = accM.alts || [];
    res.categoryId = catM.id; res.categoryStatus = catM.status; res.categoryAlts = catM.alts || [];
    // tipo dedotto dalla categoria (es. «Stipendio» è un'entrata)
    if (res.typeSource === 'default' && catM.id) {
      const c = cats.find((x) => x.id === catM.id);
      if (c && c.macro === 'Entrate') { res.type = 'income'; res.typeSource = 'inferred'; }
    }
    // nota
    if (explicitNote) res.note = explicitNote;
    else {
      const left = []; for (let i = 0; i < lim; i++) if (!used.has(i)) left.push(i);
      while (left.length && FILL.has(n[left[0]])) left.shift();
      while (left.length && FILL.has(n[left[left.length - 1]])) left.pop();
      res.note = left.map((i) => raw[i]).join(' ');
    }
    if (res.note) res.note = res.note.charAt(0).toUpperCase() + res.note.slice(1);
    return res;
  }
  function shiftDay(iso, d) { const t = new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10) + d); return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0'); }

  root.voiceParse = voiceParse;
  if (typeof module !== 'undefined' && module.exports) module.exports = { voiceParse, wordNum, tokenize };
  if (typeof document === 'undefined') return;

  /* =====================  INTERFACCIA  ===================== */
  const VS = { rec: null, listening: false, dirty: {}, type: 'expense' };
  const SR = () => root.SpeechRecognition || root.webkitSpeechRecognition;
  const amber = '2px solid #facc15';
  const flag = (id, on) => { const el = $(id); if (el) el.style.outline = on ? amber : ''; };
  const hint = (id, txt) => { const el = $(id); if (el) { el.textContent = txt || ''; el.style.display = txt ? '' : 'none'; } };

  function openVoice() {
    if (!state.accounts.length) { toast('Crea prima un conto'); setView('accounts'); return; }
    state.modal = 'voice'; VS.dirty = {}; VS.type = 'expense';
    const sup = !!SR();
    const lastAcc = state.accById.has(state.prefs.lastAccount) ? state.prefs.lastAccount : state.accounts[0].id;
    const seg = (t, label) => `<button type="button" id="v-seg-${t}" onclick="voiceSetType('${t}')" class="py-2 rounded-md text-sm font-bold ${t === 'expense' ? 'bg-blue-600 text-white' : 'text-gray-400'}">${label}</button>`;
    const hintCls = 'text-[11px] mb-2" style="color:#facc15;display:none';
    showModal(`<form onsubmit="voiceSave();return false" autocomplete="off">
      ${modalHead('🎤 Inserimento vocale')}
      <button type="button" id="v-mic" onclick="voiceToggle()" class="w-full rounded-xl p-4 text-lg font-bold bg-blue-600 hover:bg-blue-500 mb-2">🎤 Tocca e parla</button>
      <div id="v-status" class="text-xs text-gray-400 mb-3">${sup ? '' : 'Qui il riconoscimento vocale non è disponibile: usa il microfono della tastiera nel campo qui sotto. '}Esempio: «uscita, conto principale, categoria cibo, importo 12 euro e 50, nota pranzo». Puoi dire anche «ieri».</div>
      <label class="text-xs text-gray-400">Quello che hai detto (puoi correggerlo)</label>
      <textarea id="v-text" rows="3" oninput="voiceReparse()" class="${inputCls} mb-3"></textarea>
      <div class="grid grid-cols-2 gap-1 bg-gray-900 rounded-lg p-1 mb-1">${seg('expense', 'Uscita')}${seg('income', 'Entrata')}</div>
      <div id="v-h-type" class="${hintCls}"></div>
      <label class="text-xs text-gray-400">Importo</label>
      <input id="v-amt" type="text" inputmode="decimal" placeholder="0,00" oninput="voiceDirty('amt')" class="${inputCls} mb-1">
      <div id="v-h-amt" class="${hintCls}"></div>
      <label class="text-xs text-gray-400">Conto</label>
      <select id="v-acc" onchange="voiceDirty('acc')" class="${inputCls} mb-1">${accountOptionsHTML(lastAcc)}</select>
      <div id="v-h-acc" class="${hintCls}"></div>
      <label class="text-xs text-gray-400">Categoria</label>
      <select id="v-cat" onchange="voiceDirty('cat')" class="${inputCls} mb-1">${categoryOptionsHTML('expense', null)}</select>
      <div id="v-h-cat" class="${hintCls}"></div>
      <label class="text-xs text-gray-400">Nota</label>
      <input id="v-desc" oninput="voiceDirty('desc')" placeholder="Opzionale" class="${inputCls} mb-3">
      <label class="text-xs text-gray-400">Data</label>
      <input id="v-date" type="date" value="${todayISO()}" onchange="voiceDirty('date')" class="${inputCls} mb-3">
      <div id="form-err" class="hidden text-sm text-red-400 mb-3"></div>
      <div class="grid grid-cols-2 gap-2"><button type="button" onclick="closeModal()" class="bg-gray-700 hover:bg-gray-600 rounded-lg p-3">Annulla</button><button type="submit" class="bg-blue-600 hover:bg-blue-700 rounded-lg p-3 font-bold">Salva</button></div>
    </form>`, { dismissible: false });
  }
  function voiceDirty(k) { VS.dirty[k] = true; if (k === 'amt' || k === 'acc' || k === 'cat') flag('v-' + k, false); }
  function voiceSetType(t, manual = true) {
    VS.type = t; if (manual) VS.dirty.type = true;
    ['expense', 'income'].forEach((x) => { const b = $('v-seg-' + x); if (b) b.className = `py-2 rounded-md text-sm font-bold ${x === t ? 'bg-blue-600 text-white' : 'text-gray-400'}`; });
    if (manual) hint('v-h-type', '');
  }
  function voiceReparse() {
    const ta = $('v-text'); if (!ta) return;
    const txt = ta.value, P = voiceParse(txt, {
      accounts: state.accounts.map((a) => ({ id: a.id, name: a.name })),
      categories: state.categories.map((c) => ({ id: c.id, name: c.name, macro: c.macroCategory })), today: todayISO()
    });
    ['v-h-type', 'v-h-amt', 'v-h-acc', 'v-h-cat'].forEach((h) => hint(h, ''));
    ['v-amt', 'v-acc', 'v-cat'].forEach((f) => flag(f, false));
    if (!txt.trim()) return;
    const names = (ids, kind) => ids.map((id) => (kind === 'a' ? accName(id) : catName(id)).trim()).join(' / ');
    if (!VS.dirty.type) {
      voiceSetType(P.type, false);
      if (P.typeSource === 'default') hint('v-h-type', 'Non hai detto se è entrata o uscita: ho messo «uscita». Controlla.');
      else if (P.typeSource === 'inferred') hint('v-h-type', 'Dedotta dalla categoria: entrata.');
    }
    if (!VS.dirty.amt) {
      $('v-amt').value = P.amountCents ? amountToInput(P.amountCents) : '';
      if (P.amountStatus === 'missing') { flag('v-amt', true); hint('v-h-amt', 'Importo non capito.'); }
      else if (P.amountStatus === 'ambiguous') { flag('v-amt', true); hint('v-h-amt', 'Ho trovato più numeri: controlla l’importo.'); }
    }
    if (!VS.dirty.acc) {
      if (P.accountId) { $('v-acc').value = P.accountId; if (P.accountStatus === 'partial') { flag('v-acc', true); hint('v-h-acc', 'Riconoscimento parziale: controlla il conto.'); } }
      else { const last = state.accById.has(state.prefs.lastAccount) ? state.prefs.lastAccount : state.accounts[0].id; $('v-acc').value = last;
        flag('v-acc', true); hint('v-h-acc', P.accountStatus === 'ambiguous' ? 'Conto ambiguo: ' + names(P.accountAlts, 'a') + '.' : 'Conto non detto: ho messo l’ultimo usato.'); }
    }
    if (!VS.dirty.cat) {
      $('v-cat').value = P.categoryId || '';
      if (!P.categoryId) { flag('v-cat', true); hint('v-h-cat', P.categoryStatus === 'ambiguous' ? 'Categoria ambigua: ' + names(P.categoryAlts, 'c') + '. Scegli.' : 'Categoria non capita: scegli, o salva senza.'); }
      else if (P.categoryStatus === 'partial') { flag('v-cat', true); hint('v-h-cat', 'Riconoscimento parziale: controlla la categoria.'); }
    }
    if (!VS.dirty.desc) $('v-desc').value = P.note;
    if (!VS.dirty.date) $('v-date').value = P.date;
    if (P.transfer) hint('v-h-type', 'Il giroconto a voce non è supportato: usa il pulsante + e scegli «Giroconto».');
  }
  function voiceStatus(t) { const s = $('v-status'); if (s) s.textContent = t; }
  function voiceStop() { if (VS.rec) { try { VS.rec.abort(); } catch (e) { /* già fermo */ } } VS.rec = null; VS.listening = false; }
  function voiceToggle() {
    const mic = $('v-mic'), ta = $('v-text'); if (!mic || !ta) return;
    const R = SR();
    if (!R) { voiceStatus('Il riconoscimento vocale non è disponibile in questo browser: usa il microfono della tastiera nel campo «Quello che hai detto».'); ta.focus(); return; }
    if (VS.listening) { try { VS.rec.stop(); } catch (e) { /* ok */ } return; }
    const base = ta.value.trim(), rec = new R();
    rec.lang = 'it-IT'; rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
    rec.onstart = () => { VS.listening = true; mic.textContent = '⏹ In ascolto… (tocca per fermare)'; mic.style.background = '#dc2626'; voiceStatus('Parla ora. Il riconoscimento usa la connessione internet.'); };
    rec.onresult = (e) => {
      let t = ''; for (let i = 0; i < e.results.length; i++) t += (i ? ' ' : '') + e.results[i][0].transcript;
      ta.value = (base ? base + ' ' : '') + t.trim(); voiceReparse();
    };
    rec.onerror = (e) => {
      const m = { 'not-allowed': 'Microfono non autorizzato: consenti il microfono a questo sito (icona del lucchetto accanto all’indirizzo in Chrome).', 'service-not-allowed': 'Il servizio vocale è bloccato su questo dispositivo.',
        'no-speech': 'Non ho sentito nulla: riprova.', 'network': 'Serve la connessione internet per il riconoscimento vocale.', 'audio-capture': 'Nessun microfono disponibile.', 'language-not-supported': 'Lingua italiana non supportata dal riconoscimento di questo dispositivo.' }[e.error];
      if (e.error !== 'aborted') voiceStatus(m || 'Errore del riconoscimento vocale (' + e.error + '). Puoi scrivere o dettare nel campo qui sotto.');
    };
    rec.onend = () => { VS.listening = false; VS.rec = null; const b = $('v-mic'); if (b) { b.textContent = '🎤 Tocca e parla'; b.style.background = ''; } if ($('v-status') && $('v-status').textContent.startsWith('Parla ora')) voiceStatus(ta.value.trim() ? 'Controlla i campi, poi Salva. Tocca di nuovo il microfono per aggiungere altro.' : 'Non ho sentito nulla: riprova.'); };
    VS.rec = rec;
    try { rec.start(); } catch (e) { voiceStatus('Impossibile avviare il microfono: ' + e.message); }
  }
  async function voiceSave() {
    const type = VS.type, cents = parseAmount($('v-amt').value), accId = $('v-acc').value, catId = $('v-cat').value || null;
    const date = $('v-date').value || todayISO(), desc = $('v-desc').value.trim();
    if (!(cents > 0)) { formErr('Inserisci un importo maggiore di zero'); return; }
    if (!accId) { formErr('Scegli il conto'); return; }
    if (!DATE_RE.test(date)) { formErr('Data non valida'); return; }
    const now = nowISO();
    const rec = touch({ id: generateUUID(), createdAt: now, deleted: false, deleted_at: null, type, accountId: accId, categoryId: catId, amount: cents / 100, description: desc, date, hidden: false }, now);
    settingSet('last_cat_' + type, catId); state.prefs.lastCat[type] = catId;
    settingSet('last_account', accId); state.prefs.lastAccount = accId;
    await dbPutMany('transactions', [rec]);
    closeModal(); await afterMutation();
    toast('Salvato ✓ ' + (type === 'income' ? '+' : '−') + fmt(cents) + ' · ' + catName(catId));
  }
  if (typeof closeModalDom === 'function') { const orig = closeModalDom; root.closeModalDom = function () { voiceStop(); orig(); }; }
  Object.assign(root, { openVoice, voiceToggle, voiceReparse, voiceDirty, voiceSetType, voiceSave });
})(typeof window !== 'undefined' ? window : globalThis);
