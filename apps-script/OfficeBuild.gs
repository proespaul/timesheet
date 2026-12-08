/* =====================================================================================================================
 * v172 - THE OFFICE BUILDS THE DRAFTS ITSELF  (Paul, 7 Dec 2026: "when I talk to you in the chat ... you can build the
 * final draft in a matter of like 10 to 15 seconds. How do we incorporate or apply that to the timesheet app?" - "you
 * could do the same thing on initial draft ... I want the same thing on the timesheet app. Do what it take.")
 *
 * Until v172 each Build button started a brand-new Claude: it had to wake up, sign in to QuickBooks and read its rules
 * before it did anything (about a minute for a final draft, five to ten for an initial one). The office has had its own
 * QuickBooks connection since v149, so now it builds both drafts itself, in the same tap, by the same rules the Claude
 * tasks were sent (InvoiceRules.gs) - and answers the app in that same request:
 *
 *   INITIAL DRAFT  every part Paul confirmed on its own line at COST, in plain words (the "Invoice wording" tab of the
 *                  price list keeps each part's words - Paul can change any of them there; a part with none is worded by
 *                  the AI and added); the consumables on ONE "Misc." line that names them; the permit fee on its own
 *                  line; each person's APPROVED hours, rounded to the half hour, at $105 / $50; memo exactly
 *                  "Job <PO> - INITIAL DRAFT - NOT FOR SENDING"; nothing in the customer message; no billing email.
 *   FINAL DRAFT    reads the invoice as Paul left it; labour untouched; the parts rolled into ONE Materials line at
 *                  cost x the tier (43 / 36 / 30 / 20 %) with the permit inside it at cost; dated today on its terms; the
 *                  day of work on its lines when the hours were one day; memo "Job <PO> - final draft built <date>".
 *
 * What never changes: nothing is ever sent and EmailStatus is never written; the markup goes on in ONE place, behind the
 * same guards as before (still says INITIAL DRAFT - or every part is provably at cost -, unsent, unpaid, not marked up by
 * hand), and QuickBooks' own version check (SyncToken) refuses a save made on an invoice someone else changed a moment
 * before; one job, one invoice (QuickBooks is read for the job's memo, its number and the PO Log's number first, and two
 * taps cannot both build); no cost, supplier, part number or markup is ever written where a customer can read it.
 *
 * When the office cannot do it itself (QuickBooks not connected, the job not on the PO Log, QuickBooks said no), Claude is
 * started exactly as before and the app says so. Paul can switch the whole thing off under More > QuickBooks ("Fast
 * drafts"): then Claude builds every draft, as before v172.
 * ===================================================================================================================== */
var OB_ = {
  ON: 'OFFICE_BUILD',
  WORD_TAB: 'Invoice wording',
  WORD_HEADERS: ['Key', 'SKU (ours)', 'The part (price list or supplier words)', 'Wording on the invoice', 'Kind (part / misc / tool)', 'Worded by', 'When'],
  BUSY_SECS: 240,        // one build of a job at a time: a claim nobody released lapses after four minutes
  MIN_HOURS: 0.1,        // a shift under six minutes is a test or a mis-tap: listed, never billed (the invoice skill's rule)
  SHEET_FLAG: 0.5,       // Paul's threshold: a day more than half an hour apart between the hour sheet and the app
  SHEET_SECS: 1800       // the hour-sheet comparison is kept half an hour, while the app's hours on the job stand as they were
};
function obBusy_() { try { CacheService.getScriptCache().put('ob_recent', '1', 150); } catch (e) {} }   // v175 - an invoice build is under way (cvMaybeBuild_ waits)
function obOn_() { try { return PropertiesService.getScriptProperties().getProperty(OB_.ON) !== '0'; } catch (e) { return true; } }
/* action "officeBuildSet" { on } (admins): the office builds the drafts itself (on) - or Claude does, as before (off). */
function officeBuildSet_(user, p) {
  requireAdmin_(user);
  var on = !!(p && p.on);
  PropertiesService.getScriptProperties().setProperty(OB_.ON, on ? '1' : '0');
  log_(user, 'officeBuild', '', '', on ? 'switched ON: the office builds the invoice drafts itself, in seconds' : 'switched off: Claude builds the invoice drafts, as before');
  return { fast: obOn_() };
}

/* ---------------- money, in whole cents ---------------- */
function obC_(n) { return Math.round((Number(n) || 0) * 100); }                 // an amount as QuickBooks gives it -> cents
function obD_(c) { return Math.round(Number(c) || 0) / 100; }                   // cents -> dollars
function obHalfUp_(x, div) { var neg = x < 0; if (neg) x = -x; var c = Math.floor(x / div); if (x - c * div >= div / 2) c++; return neg ? -c : c; }
/* quantity x unit cost, to the cent, half a cent up - in whole numbers, so 10.5 m x $1.33 is $13.97 and never $13.96 */
function obLineC_(qty, unit) {
  var q = Math.round((Number(qty) || 0) * 1000), u = Math.round((Number(unit) || 0) * 10000), p = q * u;     // 1/1000ths x 1/100ths of a cent
  if (!isFinite(p) || Math.abs(p) > 9e15) return Math.round((Number(qty) || 0) * (Number(unit) || 0) * 100);
  return obHalfUp_(p, 100000);
}
function obTierPct_(costC) { return Math.round(moneyTier_(costC / 100) * 100); }  // the one tier rule (MONEY_.TIERS)
function obMarkUpC_(costC, pct) { return obHalfUp_(costC * (100 + pct), 100); }
function obGstC_(c) { return obHalfUp_(c * 5, 100); }                             // QuickBooks rounds the 5 % on each line
function obMoney_(c) { return iwMoney_(obD_(c)); }
function obCap_(s) { s = String(s || ''); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; }
var OB_PROPER_ = /^(Starlink|Decora|Tesla|Nest|Ecobee|Romex|Loomex|Marrette|Wi-?Fi|Bluetooth|Ethernet)\b/;   // names that keep their capital inside the list
function obLow_(s) { s = String(s || ''); return /^[A-Z][a-z]/.test(s) && !OB_PROPER_.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s; }   // "Wire nuts" -> "wire nuts"; GFCI stays
function obPoTxt_(po) { var k = poKeyV_(po); return /^[A-Z]+\d{4,}$/.test(k) ? k : String(po || '').trim(); }
function obErr_(e) { return String(e && e.message || e).replace(/\s+/g, ' ').replace(/\s*\[QuickBooks ref [^\]]*\]/, '').slice(0, 220); }
function obStale_(e) { return /stale|synctoken|another user|working on the same/i.test(String(e && e.message || e)); }

/* One save to QuickBooks. The request carries an id of its own: when no answer comes back at all (a dropped connection)
 * it is sent once more, and QuickBooks treats a repeated id as the same save - never a second invoice. */
function obRetryable_(e) { var c = e && e.httpCode; return !c || c === 429 || c >= 500; }   // no answer at all, "slow down", or QuickBooks in trouble
function obPost_(body, rid) {
  var path = 'invoice?requestid=' + encodeURIComponent(rid);
  try { return qboApi_('post', path, body); }
  catch (e) {
    if (!obRetryable_(e)) throw e;                                // QuickBooks answered, and said no
    try { Utilities.sleep(e && e.httpCode === 429 ? 1500 : 600); } catch (eS) {}
    return qboApi_('post', path, body);
  }
}
/* quantity x unit cost landing on exactly half a cent (10.5 m x $17.31 = $181.755): the one case where QuickBooks' own
 * rounding of the line could differ from half-up */
function obHalfCent_(qty, unit) {
  var p = Math.round((Number(qty) || 0) * 1000) * Math.round((Number(unit) || 0) * 10000);
  return isFinite(p) && p > 0 && p <= 9e15 && p % 100000 === 50000;
}
/* QuickBooks refused a line because its amount is not its quantity x price */
function obAmountErr_(e) {
  var m = String(e && e.message || '');
  return !!(e && e.httpCode === 400) && ((/amount/i.test(m) && /(unit\s*price|qty|quantity|calculat)/i.test(m)) || String((e.qboFault && e.qboFault.code) || '') === '6070');
}
/* A save that got no answer may have been made all the same: the invoice with this number, this memo and this customer,
 * made in the last ten minutes - or null. */
function obCreated_(doc, memo, custId) {
  var d = String(doc || '').replace(/[^0-9A-Za-z-]/g, ''); if (!d) return null;
  var got = (qboQuery_("select * from Invoice where DocNumber = '" + d + "'").Invoice || []).filter(function (i) {
    return String(i.PrivateNote || '') === memo && String((i.CustomerRef && i.CustomerRef.value) || '') === String(custId) && Date.now() - iwCreated_(i) < 600000;
  });
  return got.length === 1 ? got[0] : null;
}
function obRid_() { return 'ob' + Utilities.getUuid().replace(/-/g, ''); }
function obById_(id) { return (qboQuery_("select * from Invoice where Id = '" + String(id).replace(/[^0-9]/g, '') + "'").Invoice || [])[0] || null; }

/* ---------------- the hours on file: approved only, each person's own ----------------
 * The initial draft bills what is APPROVED (the app says so beside the parts: "Only approved hours go on the invoice").
 * Hours waiting for approval and a shift still on the clock are not billed and are said in the answer. */
function obHours_(po, job) {
  var sys = jfSys_(), hf = jfHoursOnFile_(po, job), emps = {};
  listEmployees_(sys).employees.forEach(function (e) { emps[lc_(e.email)] = e; });
  var people = {}, order = [], said = [], tiny = [], pendBy = {}, pendOrder = [], pending = 0;
  (hf.entries || []).slice().reverse().forEach(function (e) {           // oldest first, for the description
    if (e.open || JF_.NOT_PRO[lc_(e.company)]) return;
    var em = lc_(e.email), emp = emps[em] || {}, name = emp.name || e.name || em, h = Number(e.hours) || 0, d = String(e.date || '').slice(0, 10);
    if (!(h > 0)) return;
    if (e.status === 'pending') { if (pendBy[name] == null) { pendBy[name] = 0; pendOrder.push(name); } pendBy[name] += h; pending += h; return; }
    if (h < OB_.MIN_HOURS) { tiny.push(name + ' ' + jfQ_(h) + ' h' + (d ? ' on ' + iwShort_(d) : '')); return; }
    var p = people[em];
    if (!p) { p = people[em] = { email: em, name: name, rate: Number(emp.permissions && emp.permissions.chargeRate) || 0, raw: 0, notes: [], days: {} }; order.push(em); }
    p.raw += h;
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) p.days[d] = (p.days[d] || 0) + h;
    if (e.notes) { p.notes.push(e.notes); said.push({ em: em, n: e.notes }); }
  });
  var j = { hours: 0, notes: [] }, a = { hours: 0, notes: [] }, unknown = [], ppl = [], billed = {}, dset = {}, zero = [];
  order.forEach(function (em) {
    var p = people[em]; p.rounded = jfRound_(p.raw);
    ppl.push({ name: p.name, email: p.email, raw: jfR2_(p.raw), rounded: p.rounded, rate: p.rate });
    if (!(p.rounded > 0)) { zero.push(p.name + ' ' + jfQ_(p.raw) + ' h'); return; }
    var t = p.rate === JF_.RATE_J ? j : p.rate === JF_.RATE_A ? a : null;
    if (!t) { unknown.push(p.name + (p.rate ? ' ($' + p.rate + '/h)' : ' (no charged rate)')); return; }
    t.hours += p.rounded; t.notes = t.notes.concat(p.notes); billed[em] = 1;
    Object.keys(p.days).forEach(function (d) { dset[d] = 1; });
  });
  // one description of the work for the customer: what everyone billed wrote, oldest first. The journeyman's line carries
  // it when he wrote something himself; when only the apprentice did, his own line carries it and Paul is told.
  var shared = jfNotes_(said.filter(function (x) { return billed[x.em]; }).map(function (x) { return x.n; }));
  var jDesc = jfNotes_(j.notes) ? shared : '', lines = [];
  if (j.hours > 0) lines.push({ role: 'journeyman', item: JF_.ITEM_J, rate: JF_.RATE_J, qty: j.hours, desc: jDesc });
  if (a.hours > 0) lines.push({ role: 'apprentice', item: JF_.ITEM_A, rate: JF_.RATE_A, qty: a.hours, desc: jDesc || shared });
  var days = Object.keys(dset).sort();
  return { lines: lines, people: ppl, unknown: unknown, pending: jfR2_(pending),
           pendingBy: pendOrder.map(function (n) { return { name: n, hours: jfR2_(pendBy[n]) }; }), open: hf.open || [], tiny: tiny, zero: zero,
           bare: j.hours > 0 && a.hours > 0 && !jDesc && !!shared, days: days, oneDay: days.length === 1 ? days[0] : '',
           lastDay: days.length ? days[days.length - 1] : '', j: j.hours, a: a.hours };
}

/* ---------------- the hour sheet beside the app (Paul, Nov 2026: compare, flag more than half an hour) ----------------
 * Charles's manual hour sheets are READ ONLY (CONFIG.HOUR_SHEETS). For each crew member with a sheet and a charged rate,
 * the days this job's number is written in "Place" are set beside the app's hours on the job, day by day, up to the last
 * day written on the sheet (a sheet a few days behind is not a difference). Sentences for Paul; nothing is changed, and
 * what is billed is the app's approved hours. Kept 15 minutes (the parts list asks as it opens). */
function obSheetCheck_(po, job) {
  var out = [], d5 = String(po || '').replace(/\D/g, ''), cfg = CONFIG.HOUR_SHEETS || {};
  if (d5.length !== 5 || !Object.keys(cfg).length) return out;
  // kept only while the app's hours on the job stand as they were: a shift fixed from the parts list is compared afresh
  var hf = jfHoursOnFile_(po, job), fp = 7;
  (hf.entries || []).forEach(function (e) { var s = lc_(e.email) + '|' + String(e.date || '') + '|' + (e.open ? 'open' : String(e.hours)) + '|' + String(e.status || '');
    for (var i = 0; i < s.length; i++) fp = (fp * 31 + s.charCodeAt(i)) % 2147483647; });
  var cache = null, ck = 'obHs_' + poKeyV_(po) + '_' + fp;
  try { cache = CacheService.getScriptCache(); var hit = cache.get(ck); if (hit) return JSON.parse(hit); } catch (e) {}
  var sys = jfSys_(), emps = {}, now = new Date(), yNow = now.getFullYear(), today = iwToday_();
  listEmployees_(sys).employees.forEach(function (e) { emps[lc_(e.email)] = e; });
  var from = CONFIG.HOURS_CHECK_FROM || '', firstDay = '';
  (hf.entries || []).forEach(function (e) { var d = String(e.date || '').slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!firstDay || d < firstDay)) firstDay = d; });
  var lo = firstDay && firstDay > jfAddDays_(today, -120) ? jfAddDays_(firstDay, -7) : jfAddDays_(today, -62);
  if (from && lo < from) lo = from;
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var tabs = [], m0 = Number(lo.slice(0, 4)) * 12 + Number(lo.slice(5, 7)) - 1, m1 = yNow * 12 + now.getMonth();
  for (var m = Math.max(m0, m1 - 3); m <= m1; m++) tabs.push(MONTHS[((m % 12) + 12) % 12]);
  Object.keys(cfg).forEach(function (email) {
    var emp = emps[lc_(email)]; if (!emp) return;
    if (!(Number(emp.permissions && emp.permissions.chargeRate) > 0)) return;     // office staff: no job hours to bill
    var app = {}, first = String(emp.name || email).split(' ')[0];
    (hf.entries || []).forEach(function (e) {
      if (lc_(e.email) !== lc_(email) || e.open || JF_.NOT_PRO[lc_(e.company)]) return;
      var d = String(e.date || '').slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d)) app[d] = (app[d] || 0) + (Number(e.hours) || 0);
    });
    var sheet = {}, through = '';
    try {
      var ss = SpreadsheetApp.openById(cfg[email]);
      tabs.forEach(function (tabName) {
        var sh = ss.getSheetByName(tabName); if (!sh) return;
        var last = sh.getLastRow(); if (last < 1) return;
        sh.getRange(1, 1, last, 7).getDisplayValues().forEach(function (r) {
          var hrs = parseFloat(String(r[6] || '').replace(/[^0-9.\-]/g, '')); if (!(hrs > 0)) return;
          var day = todaySheetDate_(String(r[0] || '').trim(), yNow); if (!day) return;
          if (day > through && day <= today) through = day;
          if (String(r[1] || '').replace(/\D/g, '') === d5) sheet[day] = (sheet[day] || 0) + hrs;
        });
      });
    } catch (e) { out.push(first + '\'s hour sheet could not be read just now, so it was not compared.'); return; }
    var diffs = [], f = function (n) { return String(Math.round(n * 100) / 100); };
    Object.keys(sheet).sort().forEach(function (d) {
      if (d < lo || d > through) return;
      var a = app[d] || 0, s = sheet[d];
      if (Math.abs(a - s) > OB_.SHEET_FLAG + 1e-9) diffs.push(iwShort_(d) + ': hour sheet ' + f(s) + ' h, app ' + (a ? f(a) + ' h' : 'nothing'));
    });
    if (diffs.length) out.push(first + '\'s hour sheet and the app differ on this job (' + diffs.slice(0, 6).join('; ') + (diffs.length > 6 ? '; and ' + (diffs.length - 6) + ' more' : '') +
      '). The draft bills the app\'s approved hours: fix the hours on the invoice if the sheet is right.');
  });
  try { if (cache) cache.put(ck, JSON.stringify(out), OB_.SHEET_SECS); } catch (e) {}
  return out;
}

/* ---------------- the customer's words for each part ----------------
 * The "Invoice wording" tab of the price list: one row a part (by our SKU, else by its words), the wording that goes on
 * the invoice and its kind - part, misc (into the Misc. line) or tool. Paul can change any wording or kind in the sheet
 * and the next draft uses it (the last row for a part wins). A part with no row is worded by the AI (the same rules the
 * on-the-spot invoice uses, jfAiNames_) and added to the tab; when the AI cannot be reached it gets the plain cleanup,
 * which is not kept, so the AI words it next time. */
function obWordClean_(s) { return String(s == null ? '' : s).replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120); }
function obWordKey_(sku, raw) {
  var s = String(sku || '').trim().toUpperCase();
  return s && !isPermitSku_(s) ? 'S:' + s : 'D:' + lc_(raw).replace(/\s+/g, ' ').slice(0, 160);
}
function obWords_() {
  var out = {};
  try {
    var sh = plTab_(OB_.WORD_TAB, OB_.WORD_HEADERS), last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, 5).getValues().forEach(function (r) {
      var k = String(r[0] == null ? '' : r[0]).trim(), n = obWordClean_(r[3]);
      if (!k || !n) return;
      var kind = lc_(r[4]);
      out[k] = { n: n, k: /^misc/.test(kind) ? 'misc' : /^tool/.test(kind) ? 'tool' : 'part' };
    });
  } catch (e) {}
  return out;
}
/* items: [{sku, desc}] -> [{ n: the words, k: part | misc | tool, by: list | ai | plain }], same order */
function obNames_(items) {
  if (!items || !items.length) return [];
  var words = obWords_(), out = [], miss = [];
  items.forEach(function (it, i) {
    var w = words[obWordKey_(it.sku, it.desc)];
    if (w) out[i] = { n: w.n, k: w.k, by: 'list' }; else miss.push(i);
  });
  if (!miss.length) return out;
  // what the part is called going in: the price list's own name for its SKU, else the words on Paul's list
  var plNames = null;
  if (miss.some(function (i) { return String(items[i].sku || '').trim(); })) {
    plNames = {};
    try { matRows_().rows.forEach(function (r) { var sk = String(r[M_SKU - 1] || '').trim().toUpperCase(); if (sk && !plNames[sk]) plNames[sk] = String(r[M_DESC - 1] || '').trim(); }); } catch (e) {}
  }
  var raws = {}, uniq = [];
  miss.forEach(function (i) {
    var it = items[i], sk = String(it.sku || '').trim().toUpperCase(), raw = (plNames && plNames[sk]) || String(it.desc || '').trim() || sk;
    raws[i] = raw; if (raw && uniq.indexOf(raw) < 0) uniq.push(raw);
  });
  var NM = {}; try { NM = jfAiNames_(uniq) || {}; } catch (e) { NM = {}; }
  var add = [], seen = {}, now = iwNow_();
  miss.forEach(function (i) {
    var raw = raws[i], ai = NM[raw];
    var n = obWordClean_(ai ? ai.n : jfCustName_(raw)) || obWordClean_(jfPlain_(raw)) || 'Part';
    var k = jfKind_(raw, NM);
    out[i] = { n: n, k: k, by: ai ? 'ai' : 'plain' };
    var key = obWordKey_(items[i].sku, items[i].desc);
    if (ai && !seen[key]) { seen[key] = 1; add.push([key, asText_(String(items[i].sku || '')), txt_(raw), txt_(n), k, 'AI', now]); }
  });
  if (add.length) {
    try { withLock_(function () { var sh = plTab_(OB_.WORD_TAB, OB_.WORD_HEADERS); sh.getRange(sh.getLastRow() + 1, 1, add.length, OB_.WORD_HEADERS.length).setValues(add); }); } catch (e) {}
  }
  return out;
}

/* ---------------- the one Materials line's words, from the invoice as Paul left it ----------------
 * Built only from the parts lines' own descriptions (what is on the invoice now is the truth): item names only - no
 * counts, lengths or prices -, plural when a line's quantity is more than one, each item once, in the order the customer
 * met the job (service and panel gear, cable, boxes and fittings, devices, fixtures), then "electrical permit", then
 * "Misc." last. A line left in supplier shouting or carrying a catalogue code is reworded first (the AI, else the plain
 * cleanup): a code never reaches the customer. */
function obIsPluralNoun_(low) {
  if (JF_NOUNS_.indexOf(low) >= 0) return false;
  var s = low.replace(/ies$/, 'y'); if (s !== low && JF_NOUNS_.indexOf(s) >= 0) return true;
  s = low.replace(/es$/, ''); if (s !== low && JF_NOUNS_.indexOf(s) >= 0) return true;
  s = low.replace(/s$/, ''); return s !== low && JF_NOUNS_.indexOf(s) >= 0;
}
function obSingular_(low) {
  var s = low.replace(/ies$/, 'y'); if (s !== low && JF_NOUNS_.indexOf(s) >= 0) return s;
  s = low.replace(/es$/, ''); if (s !== low && JF_NOUNS_.indexOf(s) >= 0) return s;
  s = low.replace(/s$/, ''); if (s !== low && JF_NOUNS_.indexOf(s) >= 0) return s;
  return low;
}
/* { name: as it reads with more than one, key: the same item whatever its number } - the head noun is the LAST noun in
 * the name, and a name already plural is left as it is ("pot lights" never becomes "pots lights"). */
function obNoun_(name, many) {
  var words = String(name).split(' '), key = words.map(function (w) { return w.toLowerCase(); });
  for (var i = words.length - 1; i >= 0; i--) {
    var m = /^([A-Za-z]+)([^A-Za-z]*)$/.exec(words[i]); if (!m) continue;
    var low = m[1].toLowerCase();
    if (obIsPluralNoun_(low)) { key[i] = obSingular_(low) + m[2].toLowerCase(); return { name: name, key: key.join(' '), plural: true }; }
    if (JF_NOUNS_.indexOf(low) < 0) continue;
    if (many) words[i] = (/(x|s|ch|sh)$/.test(low) ? m[1] + 'es' : /[^aeiou]y$/.test(low) ? m[1].slice(0, -1) + 'ies' : m[1] + 's') + m[2];
    return { name: words.join(' '), key: key.join(' '), plural: !!many };
  }
  return { name: name, key: key.join(' '), plural: false };
}
/* A parts line's description as an item name: counts, lengths, prices and anything in brackets come off. */
function obLineName_(desc) {
  var s = String(desc == null ? '' : desc).replace(/\s+/g, ' ').trim();
  if (/^misc\b/i.test(s)) return { misc: true, name: '' };
  s = s.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
       .replace(/\$\s?\d[\d,]*(\.\d+)?(\s*(\/|per)\s*[a-z]+|\s*(each|ea)\b)?/gi, ' ')
       .replace(/^\s*materials?\s*:\s*/i, '')
       .replace(/^\s*\d+(\.\d+)?\s*[x×]\s+(?!\d+(\.\d+)?\s+[a-z])/i, '')                 // "3 x ", "27x " - never the 2 of "2 x 4 lumber"
       .replace(/\s+[x×]\s*\d+(\.\d+)?\s*$/i, '')
       .replace(/\s*[-–—,]?\s*\b(qty|quantity)\s*:?\s*\d+(\.\d+)?\s*[a-z]{0,4}\s*$/i, '')
       .replace(/\s+/g, ' ').trim();
  var mLen = /^(\d+(\.\d+)?)\s*(m|ft|feet|foot|metres?|meters?)\s+(of\s+)?(?=\S)/i.exec(s);
  if (mLen && jfByLength_('', s.slice(mLen[0].length))) s = s.slice(mLen[0].length);          // "10.5 m 14/2 cable"; never "4 ft LED tube"
  s = s.replace(/^\s*\d+\s*(pcs?|pieces?|ea|each|rolls?|lengths?|sticks?)\s+(of\s+)?(?=\S)/i, '');
  s = s.replace(/[,;]+/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—.:]+|[\s\-–—.:]+$/g, '').trim();
  return { misc: false, name: s };
}
/* Does a description still read like the supplier's line (shouting, or a catalogue code in it)? */
function obNeedsWords_(s) {
  if (!s) return false;
  if (/\b[A-Z]{2,}\b.*\b[A-Z]{4,}\b/.test(s) && s === s.toUpperCase()) return true;
  return s.split(/\s+/).some(function (t) {
    var bare = t.replace(/[.:,]+$/, '');
    return /[a-z]/i.test(bare) && /\d/.test(bare) && bare.length >= 5 && !jfRatingTok_(bare) && !JF_ACRO_.test(bare) && !/^\d+-[a-z]+(-[a-z]+)*$/i.test(bare) && !/^#?\d+(\/\d+)?[a-z]{0,3}$/i.test(bare)
      && !/^\d+(\.\d+)?[a-z]{0,3}([\/-]\d+(\.\d+)?[a-z]{0,3})+$/i.test(bare);      // "15A/15A", "15-15A", "120V/240V" are ratings, not codes
  });
}
function obSummary_(partLines, hasPermit) {
  var rows = [], misc = false, need = [];
  partLines.forEach(function (l) {
    var d = l.SalesItemLineDetail || {}, q = Number(d.Qty) || 0, n = obLineName_(l.Description);
    if (n.misc) { misc = true; return; }
    if (!n.name) return;
    rows.push({ name: n.name, qty: q });
    if (obNeedsWords_(n.name) && need.indexOf(n.name) < 0) need.push(n.name);
  });
  var NM = {};
  if (need.length) { try { NM = jfAiNames_(need) || {}; } catch (e) { NM = {}; } }
  var by = {}, order = [], reworded = 0;
  rows.forEach(function (r) {
    var nm = r.name;
    if (need.indexOf(nm) >= 0) { nm = obWordClean_(NM[nm] ? NM[nm].n : jfCustName_(nm)) || nm; reworded++; if (jfKind_(r.name, NM) === 'misc') { misc = true; return; } }
    var many = r.qty > 1 && !jfByLength_('', nm), o = obNoun_(nm, many), k = o.key.toLowerCase();
    if (by[k]) { if (o.plural && !by[k].plural) { by[k].s = obLow_(o.name); by[k].plural = true; } return; }
    by[k] = { s: obLow_(o.name), plural: o.plural, r: jfRank_(o.key), i: order.length }; order.push(k);
  });
  var list = order.map(function (k) { return by[k]; }).sort(function (a, b) { return a.r - b.r || a.i - b.i; }).map(function (o) { return o.s; });
  if (hasPermit) list.push('electrical permit');
  if (misc) list.push('Misc.');
  return { text: obCap_(list.join(', ')).slice(0, 3900), reworded: reworded, items: list.length };
}

/* ---------------- what the office writes on the record ---------------- */
/* Is the PO Log row's End Date still blank? (It is filled with the last day worked, once, never written over.) */
function obEndBlank_(po) {
  var want = poKeyV_(po);
  if (!want || !CONFIG.PO_ENDDATE_COL) return false;
  var vals = poRows_(Math.max(CONFIG.PO_ENDDATE_COL, CONFIG.PO_NUMBER_COL));   // v173 - the build's one read of the PO Log
  for (var i = 0; i < vals.length; i++) {
    if (poKeyV_(vals[i][CONFIG.PO_NUMBER_COL - 1]) !== want) continue;
    return !String(vals[i][CONFIG.PO_ENDDATE_COL - 1] == null ? '' : vals[i][CONFIG.PO_ENDDATE_COL - 1]).trim();
  }
  return false;
}
/* The invoice number (and the last day worked, when the row has no End Date) on the PO Log row. A draft changes no status
 * and moves no folders (jobInvoicedCore_, draft). Returns the close-out words the app shows: "✓ ..." changed something,
 * "⚠ ..." could not, '' nothing to do. */
/* Is the number already on the job's PO Log row (and its End Date filled, when there is a last day to give)? Then there
 * is nothing to write there: a final draft built on an initial one the office recorded a minute ago. */
function obLogHas_(po, doc, lastDay) {
  var want = poKeyV_(po), d = String(doc || '').trim();
  if (!want || !d || !CONFIG.PO_QB_COL) return false;
  var vals = poRows_(Math.max(CONFIG.PO_NUMBER_COL, CONFIG.PO_QB_COL, CONFIG.PO_ENDDATE_COL || 0));
  for (var i = 0; i < vals.length; i++) {
    if (poKeyV_(vals[i][CONFIG.PO_NUMBER_COL - 1]) !== want) continue;
    var nums = String(vals[i][CONFIG.PO_QB_COL - 1] == null ? '' : vals[i][CONFIG.PO_QB_COL - 1]).split(/[^A-Za-z0-9-]+/).filter(String);
    if (nums.indexOf(d) < 0) return false;
    if (lastDay && CONFIG.PO_ENDDATE_COL && !String(vals[i][CONFIG.PO_ENDDATE_COL - 1] == null ? '' : vals[i][CONFIG.PO_ENDDATE_COL - 1]).trim()) return false;
    return true;
  }
  return false;
}
function obPoLog_(po, job, doc, invDate, lastDay) {
  var notes = [], issue = false, changed = false;
  try { if (obLogHas_(po, doc, lastDay)) return ''; } catch (eHas) {}
  var payload = { po: po, jobSite: job, invoiceNo: String(doc), invoiceDate: invDate || iwToday_(), foldersByPo: true, draft: true };
  try { if (lastDay && obEndBlank_(po)) payload.endDate = lastDay; } catch (eE) {}
  try {
    var res = null;
    try { res = withLock_(function () { return jobInvoicedCore_({ email: 'system' }, payload); }); } finally { poMemoDrop_(); }   // the PO Log changed: read again when next asked
    if (!res.row) {
      issue = true;
      notes.push(/FAILED/.test(String(res.log)) ? 'The PO Log could not be updated (' + String(res.log).replace(/^PO Log update FAILED:\s*/, '') + ')'
                                                : 'The PO Log has no row for ' + po + ', so nothing was marked there');
    }
    if (res.row && res.qbNow !== res.qbWas) { changed = true; notes.push('QuickBooks number on the PO Log is now ' + res.qbNow); }
    if (res.row && payload.endDate) { changed = true; notes.push('End date set to ' + payload.endDate + ', the last day worked'); }
  } catch (e) { issue = true; notes.push('The PO Log could not be updated: ' + obErr_(e)); }
  return notes.length ? (issue ? '⚠ ' : changed ? '✓ ' : '') + notes.join('. ') + '.' : '';
}
/* One answer on the Final drafts tab, in the builds' own row shape, already closed out (columns O and P) when closeLog is
 * given. Returns the row as fdRows_ reads it, for the app's answer. f: { cost, pct, price, sub, gst, total, date } */
function obRow_(po, job, doc, result, f, note, reqId, closeLog) {
  f = f || {};
  var at = iwNow_(), v = function (x) { return x == null || x === '' ? '' : x; }, n = 0, closed = closeLog !== undefined && closeLog !== null;
  var cells = [at, String(po || ''), txt_(String(job || '')), txt_(String(doc || '')), result, v(f.cost), v(f.pct), v(f.price), v(f.sub), v(f.gst), v(f.total),
               String(f.date || ''), txt_(String(note || '')), txt_(String(reqId || '')), closed ? at : '', closed ? String(closeLog || '') : ''];
  try { withLock_(function () { var sh = fdTab_(); sh.appendRow(cells); n = sh.getLastRow(); }); } catch (e) { n = 0; }
  var res = lc_(result), stg = res.indexOf('initial') === 0 ? 'initial' : '';
  if (stg) res = res.replace(/^initial\s*/, '');
  var num = function (x) { return x == null || x === '' ? null : Number(x); };
  return { row: n, at: at, po: String(po || ''), job: String(job || ''), inv: String(doc || ''), stage: stg, saved: n > 0,
    result: (stg && (res.indexOf('built') === 0 || res.indexOf('already') === 0)) ? 'initialBuilt' : res.indexOf('built') === 0 ? 'built' : res.indexOf('already') === 0 ? 'already' : 'stopped',
    cost: num(f.cost), pct: num(f.pct), price: num(f.price), sub: num(f.sub), gst: num(f.gst), total: num(f.total), invDate: String(f.date || ''),
    note: String(note || ''), req: String(reqId || ''), rebuilt: !!stg && res.indexOf('built') === 0, closed: closed ? at : '', closeLog: closed ? String(closeLog || '') : '', answer: '' };
}
/* The answer the app is given in the same tap, in finalStatus' own shape. */
function obStatus_(po, job, row, t0) {
  var st = { po: po, jobSite: job, requestedAt: new Date(t0 || Date.now()).toISOString(), state: row.result, result: fdPublic_(row), office: true };
  if (row.stage === 'initial' || /^init/.test(String(row.req || ''))) st.result.from = 'initial';
  if (row.inv) st.qb = row.inv;
  try { var ck = iwForJob_(po); if (ck) st.check = ck; } catch (e) {}
  try { var ans = buildAnsGet_(po, job); if (ans) st.answer = { a: ans.a, stage: ans.stage || 'initial', at: ans.at }; } catch (e) {}
  return st;
}
/* A record of an earlier build of this job that would hide the new answer from finalStatus: dropped as the office starts. */
function obClearReq_(key) {
  try { CacheService.getScriptCache().remove('finalReq_' + key); } catch (e) {}
  fdReqDropSkip_(key); fdInitDrop_(key);
}

/* ---------------- blank contact fields on the QuickBooks customer, from the PO Log (the initial pass) ----------------
 * Blanks only, never written over (the invoice skill's Step 6a): email, phone and billing address. A difference between
 * the PO Log and the record is said, never changed. cust: the customer as jfCustomers_ lists it. Returns sentences. */
function obCustomerFill_(cust, J) {
  var out = [];
  if (!cust || !cust.id || cust.created) return out;
  var okMail = function (s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '').trim()); }, dig = function (s) { return String(s || '').replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); };
  var wantMail = okMail(J.email) && !String(cust.email || '').trim(), wantPhone = !!dig(J.phone) && !dig(cust.phone), wantAddr = !!String(J.address || '').trim();   // whether the record has an address is read below
  if (okMail(J.email) && okMail(cust.email) && lc_(J.email) !== lc_(cust.email)) out.push('The PO Log email (' + J.email + ') is not the one on the QuickBooks customer (' + cust.email + '): left as it is.');
  if (dig(J.phone) && dig(cust.phone) && dig(J.phone) !== dig(cust.phone)) out.push('The PO Log phone (' + J.phone + ') is not the one on the QuickBooks customer (' + cust.phone + '): left as it is.');
  if (!wantMail && !wantPhone && !wantAddr) return out;
  var cur = (qboApi_('get', 'customer/' + String(cust.id).replace(/[^0-9]/g, '')) || {}).Customer;
  if (!cur || !cur.Id) return out;
  var body = { Id: String(cur.Id), SyncToken: String(cur.SyncToken == null ? '0' : cur.SyncToken), sparse: true }, did = [];
  if (wantMail && !(cur.PrimaryEmailAddr && String(cur.PrimaryEmailAddr.Address || '').trim())) { body.PrimaryEmailAddr = { Address: String(J.email).trim() }; did.push('email'); }
  if (wantPhone && !(cur.PrimaryPhone && dig(cur.PrimaryPhone.FreeFormNumber))) { body.PrimaryPhone = { FreeFormNumber: String(J.phone).trim().slice(0, 30) }; did.push('phone'); }
  if (wantAddr && !(cur.BillAddr && (cur.BillAddr.Line1 || cur.BillAddr.City || cur.BillAddr.PostalCode))) { body.BillAddr = { Line1: String(J.address).trim().slice(0, 500) }; did.push('billing address'); }
  if (!did.length) return out;
  qboApi_('post', 'customer', body);
  try { CacheService.getScriptCache().remove('jfCust'); } catch (e) {}
  out.push('QuickBooks customer ' + (cust.name || '') + ': ' + did.join(', ') + ' filled in from the PO Log (' + (did.length > 1 ? 'they were' : 'it was') + ' blank).');
  return out;
}

/* =====================================================================================================================
 * THE INITIAL DRAFT
 * Returns { built, inv, doc, row, ... } | { exists, doc, row } (the job already has an invoice) | { stop, note } (Paul
 * can fix it and tap again: nothing was built) | { fallback, why } (the office cannot: Claude builds it, as before).
 * o: { billTo (ivBillTo_'s answer), reqId, chain (the first half of "Build final draft now": no row of its own), t0 }
 * ===================================================================================================================== */
function obInitial_(user, po, job, p, o) {
  o = o || {};
  // where the seconds go (kept in the Activity Log with each build)
  var marks = [], tLast = Date.now(), tm = function (k) { var n = Date.now(); marks.push(k + ' ' + (Math.round((n - tLast) / 100) / 10)); tLast = n; };
  var J = jfJob_(po, job); job = job || J.job;
  tm('job');
  if (!J.onLog) return { fallback: true, why: J.logErr ? 'the PO Log could not be read just now' : 'job ' + po + ' is not on the PO Log' };
  var bt = o.billTo;
  if (!bt || bt.ask || (!bt.create && !bt.id)) return { fallback: true, why: 'the office could not settle which QuickBooks customer to bill' };
  var items = p && Array.isArray(p._items) ? p._items : null;
  if (!items) return { fallback: true, why: 'no confirmed parts list came with the request' };

  // 1. the parts Paul confirmed: his quantities and costs are final for this pass
  var parts = [], permits = [], zero = [], noCost = [];
  items.forEach(function (it) {
    var qty = Number(it.qty) || 0; if (!(qty > 0)) return;
    var has = !(it.unit === '' || it.unit == null) && isFinite(Number(it.unit)), unit = has ? Number(it.unit) : null;
    var name = jfPlain_(String(it.desc || it.sku || '').trim()) || 'a part';
    if (isPermitSku_(it.sku)) { if (!has || !(unit > 0)) noCost.push('the permit fee'); else permits.push({ c: obLineC_(qty, unit), it: it }); return; }
    if (!has || unit < 0) { noCost.push(name); return; }
    if (unit === 0) { zero.push(name); return; }
    parts.push({ it: it, qty: Math.round(qty * 1000) / 1000, unit: Math.round(unit * 10000) / 10000, c: obLineC_(qty, unit) });
  });
  if (noCost.length) return { stop: true, kind: 'cost', note: 'No cost on file for ' + noCost.slice(0, 4).join(', ') + (noCost.length > 4 ? ' and ' + (noCost.length - 4) + ' more' : '') +
    ', so ' + (noCost.length === 1 ? 'it' : 'they') + ' cannot be billed. Set ' + (noCost.length === 1 ? 'it' : 'each') + ' to 0 and add the part with its cost (Add a part), then build again' };

  // 2. the hours on file: approved only, each person's own
  var H = obHours_(po, job);
  tm('hours');
  if (H.unknown.length) return { stop: true, kind: 'rate', note: H.unknown.join(', ') + (H.unknown.length > 1 ? ' have' : ' has') +
    ' no charged rate that matches QuickBooks ($105 journeyman, $50 apprentice), so the labour cannot be billed. Set the charged rate on Team, then build again' };
  if (!H.lines.length && !parts.length && !permits.length) return { stop: true, kind: 'empty', note: 'There are no approved hours and no parts on this job yet, so there is nothing to bill' +
    (H.pending > 0 ? ' (' + jfQ_(H.pending) + ' h are waiting for approval: approve them first)' : H.open.length ? ' (' + H.open.map(function (x) { return x.name; }).join(' and ') + (H.open.length > 1 ? ' are' : ' is') + ' still clocked in)' : '') };

  // 3. the customer, and never a second invoice for the job
  var cust = null, custId = bt.create ? '' : String(bt.id);
  if (custId) {
    jfCustomers_().forEach(function (c) { if (String(c.id) === custId) cust = c; });
    if (!cust || cust.active === false || JF_.NEVER[custId]) return { fallback: true, why: 'the QuickBooks customer the office settled on (#' + custId + ') could not be read' };
  }
  var qbNums = String(J.qb || '').split(/[^0-9A-Za-z-]+/).filter(String);
  var N = jfNumber_(J, custId, { skipVoid: true, also: qbNums });
  tm('number');
  if (N.fail) return { stop: true, retry: true, kind: 'log', note: 'The PO Log could not be read just now, so the invoice number could not be worked out. Try again in a minute' };
  var have = N.existing || null, byLog = false;
  if (!have) { for (var q = qbNums.length - 1; q >= 0 && !have; q--) if (N.also && N.also[qbNums[q]]) { have = N.also[qbNums[q]]; byLog = true; } }
  if (have) {
    var hd = String(have.DocNumber || ''), hc = String((have.CustomerRef && have.CustomerRef.name) || '');
    var hNote = 'Invoice #' + hd + ' is already in QuickBooks for this job' + (byLog ? ' (the PO Log carries its number' + (hc ? '; it is made out to ' + hc : '') + ')' : '') +
      ', so a second one was not built. ' + (byLog ? 'If #' + hd + ' is not this job\'s invoice, take its number off the PO Log row, then build again.' : '') +
      (jfPaulOnly_(po) ? ' This is a job you invoice yourself, in stages: the office builds one invoice a job, so the next stage\'s invoice is made in QuickBooks by hand.' : '');
    return { exists: true, doc: hd, inv: have, note: hNote.trim() };
  }

  // 4. the words and the lines
  var NM = []; try { NM = obNames_(parts.map(function (x) { return x.it; })); } catch (eN) { NM = []; }
  tm('words');
  var mk = function (item, qty, unit, c, desc) {
    var l = { DetailType: 'SalesItemLineDetail', Amount: obD_(c), SalesItemLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: unit, TaxCodeRef: { value: JF_.TAX } } };
    if (desc) l.Description = String(desc).slice(0, 4000);
    return l;
  };
  var lines = [], labC = 0, partsC = 0, miscC = 0, miscNames = [], tools = [], plain = 0, nParts = 0, billedRows = [], halves = [];
  H.lines.forEach(function (l) { var c = Math.round(l.qty * l.rate * 100); labC += c; lines.push(mk(l.item, l.qty, l.rate, c, l.desc)); });
  parts.forEach(function (x, i) {
    var w = NM[i] || { n: obWordClean_(jfCustName_(String(x.it.desc || ''))) || 'Part', k: 'part', by: 'plain' };
    partsC += x.c; billedRows.push(x.it);
    if (w.by === 'plain') plain++;
    if (w.k === 'tool' && tools.indexOf(w.n) < 0) tools.push(w.n);
    if (w.k === 'misc') { miscC += x.c; var low = obLow_(w.n); if (miscNames.indexOf(low) < 0) miscNames.push(low); return; }
    if (obHalfCent_(x.qty, x.unit)) halves.push({ at: lines.length, c: x.c });
    lines.push(mk(JF_.ITEM_MAT, x.qty, x.unit, x.c, obCap_(w.n))); nParts++;
  });
  if (miscNames.length) lines.push(mk(JF_.ITEM_MAT, 1, obD_(miscC), miscC, 'Misc. — ' + miscNames.join(', ')));
  var permitC = 0;
  permits.forEach(function (pm) { permitC += pm.c; billedRows.push(pm.it); lines.push(mk(JF_.ITEM_MAT, 1, obD_(pm.c), pm.c, 'Electrical permit')); });

  // what Paul should know, in plain words (the app shows it; nothing of it goes in QuickBooks). Nothing here may throw.
  var f2 = function (n) { return String(Math.round(n * 100) / 100); };
  var notesFor = function (doc, created, custName) {
    var flags = [];
    try {
      if (N.drifted !== undefined && N.why) flags.push('It is numbered ' + doc + ': ' + (N.drifted ? N.drifted + ' was not free (' + N.why + ')' : N.why) + '.');
      if (created) flags.push('New QuickBooks customer "' + custName + '", made from the PO Log row.');
      else if (/answer|picked/i.test(String(bt.how || ''))) flags.push('Billed to ' + custName + ' (' + bt.how + ').');
      if (!H.lines.length) flags.push('No approved hours on file for this job: the draft has parts only.');
      if (H.pending > 0) flags.push(f2(H.pending) + ' h still wait for approval and are not billed (' + H.pendingBy.map(function (x) { return x.name + ' ' + f2(x.hours) + ' h'; }).join(', ') + ').');
      if (H.open.length) flags.push(H.open.map(function (x) { return x.name; }).join(' and ') + (H.open.length > 1 ? ' are' : ' is') + ' still clocked in on this job: that time is not billed.');
      if (H.tiny.length) flags.push('Not billed, under six minutes: ' + H.tiny.slice(0, 4).join('; ') + '.');
      if (H.zero.length) flags.push('Rounds to no time, so not billed: ' + H.zero.join(', ') + '.');
      if (H.bare) flags.push('The journeyman line has no work description: the words are on the apprentice line - choose the wording for both.');
      if (zero.length) flags.push('Left off, $0.00 on the receipt: ' + zero.slice(0, 4).join(', ') + (zero.length > 4 ? ' and ' + (zero.length - 4) + ' more' : '') + '.');
      if (tools.length) flags.push('Check: ' + tools.join(', ') + ' look' + (tools.length === 1 ? 's' : '') + ' like a tool - take the line off in QuickBooks if the customer is not paying for it.');
      if (plain) flags.push(plain + ' part name' + (plain > 1 ? 's were' : ' was') + ' worded without the AI - check ' + (plain > 1 ? 'them' : 'it') + ' on the invoice.');
      if (N.weak) flags.push('Invoice #' + String(N.weak.DocNumber || '') + '\'s memo also mentions this job - check it is not this job\'s invoice too.');
      if (jfClosedSt_(J.status)) flags.push('The PO Log has this job as ' + J.status + '.');
      // a job Paul invoices himself, in milestones (R26172): the office knows one invoice a job, so it says what it billed
      if (jfPaulOnly_(po)) flags.push('This is a job you invoice yourself, in stages: the draft bills EVERY approved hour and the whole parts list. Take off whatever an earlier invoice already billed.');
    } catch (eFl) {}
    try { obSheetCheck_(po, job).forEach(function (s) { flags.push(s); }); } catch (eS) {}
    return flags;
  };
  var today = iwToday_(), poT = obPoTxt_(po), memo = 'Job ' + poT + ' - INITIAL DRAFT - NOT FOR SENDING';
  var termOf = function (c) { return JF_.TERMS[String((c && c.terms) || '')] != null ? String(c.terms) : JF_.TERM_DEFAULT; };
  // the self-test (obDry_): everything worked out, nothing written anywhere
  if (o.dry) {
    var nfD = notesFor(N.doc, false, cust ? cust.name : ''); tm('notes');
    return { dry: true, customer: bt.create ? 'a NEW QuickBooks customer "' + String(bt.name || J.contact || J.company || job) + '" (made at the build)' : cust.name + ' #' + custId,
      doc: N.doc, term: termOf(cust), memo: memo, labC: labC, partsC: partsC, permitC: permitC, halves: halves.length, notes: nfD, marks: marks,
      lines: lines.map(function (l) { var d = l.SalesItemLineDetail; return { item: String(d.ItemRef.value), qty: d.Qty, unit: d.UnitPrice, amount: l.Amount, desc: String(l.Description || '') }; }) };
  }

  // 5. the customer record, when QuickBooks has none (Paul's standing approval), then the invoice
  var created = false;
  if (bt.create) {
    var made0 = jfCreateCustomer_(J, bt.name || '', 'initial draft');
    cust = { id: made0.id, name: made0.name, email: made0.email || '', phone: J.phone || '', terms: '', created: true }; custId = String(made0.id); created = true;
  }
  var term = termOf(cust), due = jfAddDays_(today, JF_.TERMS[term]);
  // No CustomerMemo (it prints on the invoice), no BillEmail on this pass, and EmailStatus is never written.
  var body = { CustomerRef: { value: custId }, DocNumber: N.doc, TxnDate: today, SalesTermRef: { value: term }, DueDate: due, Line: lines, GlobalTaxCalculation: 'TaxExcluded', PrivateNote: memo };
  var inv = null, rounded = 0, post = function () { return (obPost_(body, obRid_()) || {}).Invoice || null; };
  try { inv = post(); }
  catch (eP) {
    var eLast = eP;
    // QuickBooks worked out a line (quantity x price on exactly half a cent) differently: once more to the even cent, then the
    // cent below - its own figure is the one that stands
    for (var alt = 0; alt < 2 && !inv && halves.length && obAmountErr_(eLast); alt++) {
      rounded = 0;
      halves.forEach(function (h) { var c2 = alt === 0 ? (h.c % 2 === 0 ? h.c : h.c - 1) : h.c - 1; if (c2 !== h.c) rounded++; partsC += c2 - (h.c2 == null ? h.c : h.c2); h.c2 = c2; lines[h.at].Amount = obD_(c2); });
      if (alt === 0 && !rounded) continue;                          // every one was even already: straight to the cent below
      try { inv = post(); eLast = null; } catch (eP2) { eLast = eP2; }
    }
    // no answer, or QuickBooks in trouble: it may have been made all the same - looked for before anything else is started
    if (!inv && eLast && obRetryable_(eLast)) { try { inv = obCreated_(N.doc, memo, custId); } catch (eF0) {} }
    if (!inv) return { fallback: true, why: 'QuickBooks did not take the invoice (' + obErr_(eLast) + ')', created: created ? cust.name : '' };
  }
  if (!inv || !inv.Id) return { fallback: true, why: 'QuickBooks did not return the new invoice', created: created ? cust.name : '' };
  tm('save');

  // 6. it is real from here on: nothing below may throw. Read back (never the write's own answer) and checked.
  var back = inv, checks = [];
  try { back = obById_(inv.Id) || inv; } catch (eB) { checks.push('it could not be read back from QuickBooks'); }
  var doc = String(back.DocNumber || N.doc), subC = labC + partsC + permitC, total = jfR2_(back.TotalAmt), gst = back.TxnTaxDetail ? jfR2_(back.TxnTaxDetail.TotalTax) : 0;
  try {
    if (String(back.EmailStatus || 'NotSet') !== 'NotSet') checks.push('its email status reads ' + back.EmailStatus);
    if (String(back.PrivateNote || '') !== memo) checks.push('its memo reads "' + String(back.PrivateNote || '').slice(0, 60) + '"');
    if (iwCm_(back)) checks.push('QuickBooks put words in the customer message: take them out');
    if (Math.abs(obC_(total) - obC_(gst) - subC) > 1) checks.push('QuickBooks has the subtotal at ' + iwMoney_(total - gst) + ', the office worked out ' + obMoney_(subC));
    var nBack = (back.Line || []).filter(function (l) { return l.DetailType === 'SalesItemLineDetail'; }).length;
    if (nBack !== lines.length) checks.push('QuickBooks kept ' + nBack + ' of its ' + lines.length + ' lines');
  } catch (eC) {}
  tm('read');
  var flags = notesFor(doc, created, cust.name);
  if (rounded) flags.push('QuickBooks rounds ' + rounded + ' part line' + (rounded > 1 ? 's' : '') + ' a cent below the parts list (a quantity x price on exactly half a cent): its figure stands.');
  try { obCustomerFill_(cust, J).forEach(function (s) { flags.push(s); }); } catch (eF) {}
  if (checks.length) flags.push('CHECK: ' + checks.join('; ') + '.');
  var note = flags.join(' ');
  tm('notes');

  // 7. on the record: the breakdown, the PO Log number, the answer row, what the office knows about the invoice
  var miSaved = false;
  try { if (billedRows.length) { materialsInvoicedSave_(user, po, job, billedRows); miSaved = true; } } catch (eM) {}
  var closeLog = obPoLog_(po, job, doc, String(back.TxnDate || today), H.lastDay);
  var fig = { cost: obD_(partsC + permitC), sub: jfR2_(total - gst), gst: gst, total: total, date: String(back.TxnDate || today) };
  var row = o.chain ? null : obRow_(po, job, doc, 'initial built', fig, note, o.reqId, closeLog);
  try { IW_RUN_.mi = {}; iwOne_(back, { po: poKeyV_(po), how: 'built' }, 'tap', { force: true }); } catch (eW) {}
  try { fdAfterInvoiced_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: doc }, null); } catch (eA) {}     // the job is free for the next tap; a kept answer has done its job
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (eT) {}
  tm('record');
  try { log_(user, 'officeBuild', job, po, 'INITIAL DRAFT #' + doc + ' built by the office in ' + f2((Date.now() - (o.t0 || Date.now())) / 1000) + ' s: ' + nParts + ' part line' + (nParts === 1 ? '' : 's') +
    (miscNames.length ? ' + Misc.' : '') + (permits.length ? ' + permit' : '') + ', ' + f2(H.j + H.a) + ' h, ' + iwMoney_(total) + ' with GST' + (checks.length ? ' - CHECK: ' + checks.join('; ') : '') + ' [' + marks.join(', ') + ']'); } catch (eL) {}
  return { built: true, inv: back, doc: doc, row: row, note: note, closeLog: closeLog, miSaved: miSaved, partLines: nParts + (miscNames.length ? 1 : 0) + permits.length,
           partsCost: obD_(partsC + permitC), hours: H.j + H.a, total: total, checks: checks, lastDay: H.lastDay };
}

/* =====================================================================================================================
 * THE FINAL DRAFT
 * ===================================================================================================================== */
/* The job's invoice by its number: this job's, never a voided one. { inv } or { stop: why } */
function obFind_(po, doc) {
  doc = String(doc || '').replace(/[^0-9A-Za-z-]/g, '');
  var tried = [], look = function (d) {
    if (!d || tried.indexOf(d) >= 0) return null; tried.push(d);
    var got = (qboQuery_("select * from Invoice where DocNumber = '" + d + "'").Invoice || []).filter(function (i) { return !iwVoid_(i); });
    var mine = got.filter(function (i) { return iwIsJobs_(i, po); });
    if (mine.length === 1) return { inv: mine[0] };
    if (mine.length > 1) return { stop: 'Two invoices in QuickBooks are numbered ' + d + ' and both look like this job\'s. Renumber or delete one in QuickBooks, then tap again' };
    if (got.length) return { stop: 'Invoice #' + d + ' is made out to ' + String((got[0].CustomerRef && got[0].CustomerRef.name) || 'another customer') + ', which does not look like this job. If it is, put "Job ' + obPoTxt_(po) + '" at the start of its memo in QuickBooks, then tap again' };
    return null;
  };
  var r = look(doc); if (r) return r;
  var st = null; try { st = iwForJob_(po); } catch (e) {}                       // the invoice the office last saw for this job
  if (st && st.inv) { r = look(String(st.inv).replace(/[^0-9A-Za-z-]/g, '')); if (r && r.inv) return r; }
  return { stop: 'No invoice numbered ' + (doc || '?') + ' was found in QuickBooks for this job. Build the initial draft first - or type its number below if it was numbered differently' };
}
/* What the final draft would do to this invoice, read fresh. One of:
 *   { stop: why }   change nothing, say why        { already: note }   it is final already: nothing to do
 *   { hand, mk }    its parts already carry the markup (finished by hand): never marked up again
 *   { body, ... }   the one save that makes it the final draft */
function obFinalPlan_(inv, po, job, row, tm) {
  tm = tm || function () {};
  var doc = String(inv.DocNumber || ''), pn = String(inv.PrivateNote || ''), initial = iwInitialMemo_(pn);
  var sent = String(inv.EmailStatus || 'NotSet') !== 'NotSet' || iwSent_(inv), paid = iwPaid_(inv);
  var L = iwLines_(inv), mi = iwMi_(po, job), mk = iwMarkup_(L, mi);
  tm('record');
  if (!initial) {
    // THE MARKUP NEVER GOES ON TWICE. Without the words INITIAL DRAFT the only proof it is not on yet is every part
    // standing at the cost Paul confirmed (the Materials invoiced record): then the markup goes on - the memo is written
    // in the same save. Otherwise nothing is changed.
    if (!(mk.state === 'cost' && !sent && !paid)) {
      if (L.parts.length <= 1) return { already: sent ? 'It has already been sent to the customer.' : paid ? 'It already has a payment on it.' : '' };
      return { stop: 'Invoice #' + doc + '\'s memo no longer says INITIAL DRAFT, so the office cannot tell whether the markup is already on its ' + L.parts.length +
        ' parts lines. If the parts are still at cost, type INITIAL DRAFT in the invoice\'s memo in QuickBooks, then tap again' };
    }
  }
  if (sent) return { stop: 'Invoice #' + doc + ' has already been sent to the customer, so a final draft would change an invoice they have. Nothing was changed' };
  if (paid) return { stop: 'Invoice #' + doc + ' already has a payment on it, so nothing was changed' };
  if (mk.state === 'marked') return { hand: true, mk: mk };
  if (mk.state === 'twice') return { stop: 'Invoice #' + doc + ' has parts that look marked up twice. Put every part back at cost in QuickBooks, then tap Build Final Draft again' };
  if (mk.state === 'partly') return { stop: 'Invoice #' + doc + ' has some parts at cost and some already marked up. Put every part back at cost in QuickBooks (or finish it by hand), then tap again' };
  if (L.odd.length) {
    var kind = String(L.odd[0].DetailType || 'other').replace(/LineDetail$|Detail$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() || 'other';
    return { stop: 'There is a ' + kind + ' line on invoice #' + doc + ' that the office should not guess at. Take it off in QuickBooks (or finish this invoice by hand), then tap again' };
  }
  var tax = null, mixed = false;
  L.parts.concat(L.permits).forEach(function (l) { var v = String((((l.SalesItemLineDetail || {}).TaxCodeRef) || {}).value || ''); if (tax === null) tax = v; else if (tax !== v) mixed = true; });
  if (mixed) return { stop: 'The parts lines on invoice #' + doc + ' do not all carry the same tax code, so the office should not roll them into one line. Give them the same tax code in QuickBooks, then tap again' };
  var sum = function (a) { var t = 0; a.forEach(function (l) { t += obC_(l.Amount); }); return t; };
  var labC = sum(L.labour), costC = sum(L.parts), permitC = sum(L.permits);
  var subLine = (inv.Line || []).filter(function (l) { return l.DetailType === 'SubTotalLineDetail'; })[0];
  if (subLine && obC_(subLine.Amount) !== labC + costC + permitC) return { stop: 'The lines on invoice #' + doc + ' add up to ' + obMoney_(labC + costC + permitC) + ' but its subtotal reads ' + iwMoney_(subLine.Amount) +
    '. Open it in QuickBooks, save it, then tap again' };
  if (costC < 0 || permitC < 0) return { stop: 'The parts on invoice #' + doc + ' add up to less than nothing (' + obMoney_(costC + permitC) + '), so there is nothing to mark up. Check its lines in QuickBooks' };
  var pct = L.parts.length ? obTierPct_(costC) : 0, priceC = L.parts.length ? obMarkUpC_(costC, pct) : 0, matC = priceC + permitC, hasMat = L.parts.length > 0 || L.permits.length > 0;
  var S = hasMat ? obSummary_(L.parts, L.permits.length > 0) : { text: '', reworded: 0 };
  if (hasMat && !S.text) S.text = L.permits.length && !L.parts.length ? 'Electrical permit' : 'Materials';
  tm('words');
  var H = null; try { H = iwHours_(po, job); } catch (eH) {}
  tm('hours');
  var oneDay = H && H.oneDay ? H.oneDay : '', lastDay = H && H.days && H.days.length ? H.days[H.days.length - 1] : '';
  var itemOf = function (l) { return String((((l.SalesItemLineDetail || {}).ItemRef) || {}).value || ''); };
  var jl = L.labour.filter(function (l) { return itemOf(l) === JF_.ITEM_J; }), jDesc = jl.length === 1 ? String(jl[0].Description || '') : '', notes = [], gstKnown = true, gstC = 0, gstBase = 0;
  var out = L.labour.map(function (l) {
    var c = JSON.parse(JSON.stringify(l)); delete c.LineNum; delete c.CustomExtensions;
    if (c.SalesItemLineDetail) { delete c.SalesItemLineDetail.ItemAccountRef; if (oneDay) c.SalesItemLineDetail.ServiceDate = oneDay; }
    if (jDesc.trim() && itemOf(c) === JF_.ITEM_A) c.Description = jDesc;                 // the apprentice line carries the journeyman's words
    var tv = String((((c.SalesItemLineDetail || {}).TaxCodeRef) || {}).value || ''); if (tv === JF_.TAX) { gstC += obGstC_(obC_(c.Amount)); gstBase += obC_(c.Amount); } else gstKnown = false;
    var up = Number((c.SalesItemLineDetail || {}).UnitPrice), it = itemOf(c);
    if ((it === JF_.ITEM_J && up && up !== JF_.RATE_J) || (it === JF_.ITEM_A && up && up !== JF_.RATE_A)) notes.push((it === JF_.ITEM_J ? 'Journeyman' : 'Apprentice') + ' rate on the invoice is ' + iwMoney_(up) + '/h, not the usual $' + (it === JF_.ITEM_J ? JF_.RATE_J : JF_.RATE_A) + '.');
    return c;
  });
  if (jl.length === 1 && !jDesc.trim()) notes.push('The journeyman line has no work description.');
  if (hasMat) {
    var ml = { DetailType: 'SalesItemLineDetail', Description: S.text, Amount: obD_(matC), SalesItemLineDetail: { ItemRef: { value: JF_.ITEM_MAT }, Qty: 1, UnitPrice: obD_(matC), TaxCodeRef: { value: tax || JF_.TAX } } };
    if (oneDay) ml.SalesItemLineDetail.ServiceDate = oneDay;
    out.push(ml);
    if ((tax || JF_.TAX) === JF_.TAX) { gstC += obGstC_(matC); gstBase += matC; } else gstKnown = false;
  }
  if (L.permits.length) notes.push('Includes the ' + obMoney_(permitC) + ' permit at cost.');
  if (S.reworded) notes.push(S.reworded + ' part line' + (S.reworded > 1 ? 's were' : ' was') + ' reworded for the customer - read the Materials line.');
  if (!initial) notes.push('Its memo had lost INITIAL DRAFT, but every part was still at the cost you confirmed, so the markup went on.');
  var today = iwToday_(), tv0 = String((inv.SalesTermRef && inv.SalesTermRef.value) || ''), term = JF_.TERMS[tv0] != null ? tv0 : JF_.TERM_DEFAULT, due = jfAddDays_(today, JF_.TERMS[term]);
  var body = { Id: String(inv.Id), SyncToken: String(inv.SyncToken == null ? '0' : inv.SyncToken), sparse: true, Line: out,
    PrivateNote: 'Job ' + obPoTxt_(po) + ' - final draft built ' + Utilities.formatDate(new Date(), iwTz_(), 'MMM d yyyy'),
    TxnTaxDetail: {},                                                  // makes QuickBooks work the GST out again from the new lines
    TxnDate: today, SalesTermRef: { value: term }, DueDate: due };     // dated the day it is built, on its terms (Paul, 7 Dec)
  return { body: body, doc: doc, labC: labC, costC: costC, permitC: permitC, pct: pct, priceC: priceC, matC: matC, subC: labC + matC, gstC: gstC, gstAggC: obGstC_(gstBase), gstKnown: gstKnown,
           hasMat: hasMat, nParts: L.parts.length, labour: L.labour, notes: notes, lastDay: lastDay, oldTaxC: inv.TxnTaxDetail ? obC_(inv.TxnTaxDetail.TotalTax) : null, hasEmail: !!(inv.BillEmail && String(inv.BillEmail.Address || '').trim()) };
}
/* The customer's email for the invoice's own billing email (setting it sends nothing): the QuickBooks record's, else the PO Log's. */
function obEmailFor_(inv, po) {
  var ok = function (s) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(s || '').trim()); }, id = String((inv.CustomerRef && inv.CustomerRef.value) || '').replace(/[^0-9]/g, '');
  // v174 - the customer list the office already holds (kept five minutes) has it; QuickBooks is asked only when that one has none
  try { if (id) { var held = ''; jfCustomers_().forEach(function (c) { if (String(c.id) === id) held = c.email; }); if (ok(held)) return String(held).trim(); } } catch (e0) {}
  try { if (id) { var c = (qboQuery_("select Id, PrimaryEmailAddr from Customer where Id = '" + id + "'").Customer || [])[0]; var e = c && c.PrimaryEmailAddr && c.PrimaryEmailAddr.Address; if (ok(e)) return String(e).trim(); } } catch (e1) {}
  try { var pf = poFacts_(po); if (pf && ok(pf.email)) return String(pf.email).trim(); } catch (e2) {}
  return '';
}
/* o: { inv (read a moment ago: the guard's, or the initial half's), qb (the number the app was told), reqId, note1 (what the
 * initial half had to say), t0 }.  Returns { row (the answer, on the Final drafts tab), state } - or { fallback, why } when
 * the office could not even look (then Claude is started, as before). */
function obFinal_(user, po, job, o) {
  o = o || {};
  var marks = [], tLast = Date.now(), tm = function (k) { var n = Date.now(); marks.push(k + ' ' + (Math.round((n - tLast) / 100) / 10)); tLast = n; };   // where the seconds go
  var row = iwRow_(po) || {}; job = job || row.company || row.contact || po;
  tm('job');
  var inv = o.inv || null, t0 = o.t0 || Date.now();
  var figNow = function (i) { if (!i) return {}; var tot = jfR2_(i.TotalAmt), tax = i.TxnTaxDetail && i.TxnTaxDetail.TotalTax != null ? jfR2_(i.TxnTaxDetail.TotalTax) : null;
    return { sub: tax == null ? '' : jfR2_(tot - tax), gst: tax == null ? '' : tax, total: tot, date: String(i.TxnDate || '') }; };
  var pre = o.note1 ? String(o.note1).trim() + ' ' : '';
  var stopRow = function (i, why) { if (o.dry) return { dry: true, stop: String(why), inv: i || null };
    return { row: obRow_(po, job, i ? String(i.DocNumber || '') : '', 'stopped', {}, pre + String(why).replace(/[.\s]+$/, '') + '.', o.reqId), state: 'stopped' }; };
  if (!inv) {
    var doc = String(o.qb || '').replace(/[^0-9A-Za-z-]/g, '');
    if (!doc) { try { doc = String(poFacts_(po).qb || ''); } catch (ePf) {} }
    if (!doc) doc = String(po || '').replace(/\D/g, '').slice(-3);
    var f = null; try { f = obFind_(po, doc); } catch (eF) { return { fallback: true, why: 'QuickBooks could not be read (' + obErr_(eF) + ')' }; }
    if (f.stop) return stopRow(null, f.stop);
    inv = f.inv;
    tm('find');
  }
  var plan = null, back = null, old = inv;
  for (var attempt = 0; attempt < 2; attempt++) {
    try { plan = obFinalPlan_(inv, po, job, row, attempt ? null : tm); } catch (ePl) { return attempt ? stopRow(inv, 'The office could not work this invoice out (' + obErr_(ePl) + '). Nothing was changed') : { fallback: true, why: 'the office could not work the invoice out (' + obErr_(ePl) + ')' }; }
    if (o.dry) { if (plan.body && !plan.hasEmail) plan.emailFor = obEmailFor_(inv, po); return { dry: true, plan: plan, inv: inv, marks: marks }; }   // the self-test: nothing written anywhere
    if (plan.stop) return stopRow(inv, plan.stop);
    if (plan.already !== undefined) {
      var cl0 = obPoLog_(po, job, String(inv.DocNumber || ''), String(inv.TxnDate || ''), '');
      try { iwOne_(inv, { po: poKeyV_(po), how: 'tap' }, 'tap', { force: true }); } catch (eA) {}
      return { row: obRow_(po, job, String(inv.DocNumber || ''), 'already final', figNow(inv), pre + (plan.already || ''), o.reqId, cl0), state: 'already' };
    }
    if (plan.hand) {
      var t = { did: [], inv: inv }; try { t = iwOne_(inv, { po: poKeyV_(po), how: 'tap' }, 'tap', { dateIt: true, force: true }); } catch (eH) {}
      var hi = t.inv || inv, cl1 = obPoLog_(po, job, String(hi.DocNumber || ''), String(hi.TxnDate || ''), '');
      return { row: obRow_(po, job, String(hi.DocNumber || ''), 'already final', figNow(hi), pre + 'It already has the markup on its parts (' + iwMoney_(plan.mk.cost) + ' at cost, ' + iwMoney_(plan.mk.price) +
        ' on the invoice' + iwPermitWords_(plan.mk) + '), so it was not marked up again.' + ((t.did || []).length ? ' The office ' + t.did.join(', ') + '.' : ''), o.reqId, cl1), state: 'already', hand: true };
    }
    if (!plan.hasEmail) { var em = obEmailFor_(inv, po); if (em) { plan.body.BillEmail = { Address: em }; } else plan.notes.push('No email for the customer on file - add it before sending.'); }
    try { back = (obPost_(plan.body, obRid_()) || {}).Invoice || null; break; }
    catch (eW) {
      if (obStale_(eW) && attempt === 0) {                               // Paul or the office saved it a moment ago: once more, on a fresh read
        try { inv = obById_(inv.Id) || inv; } catch (eR) { return stopRow(old, 'QuickBooks was busy with this invoice. Nothing was changed - tap again'); }
        continue;
      }
      if (obRetryable_(eW)) {                                            // no answer at all, or QuickBooks in trouble: did it land?
        var chk = null; try { chk = obById_(inv.Id); } catch (eR2) {}
        if (chk && String(chk.PrivateNote || '') === plan.body.PrivateNote) { back = chk; break; }
        return stopRow(old, 'QuickBooks did not answer, and the invoice still reads as it did. Nothing was changed - tap again');
      }
      return stopRow(old, obStale_(eW) ? 'Someone was saving this invoice in QuickBooks at the same moment, twice over. Nothing was changed - tap again'
                                       : 'QuickBooks did not take the final draft (' + obErr_(eW) + '). Nothing was changed');
    }
  }
  if (!back) return stopRow(old, 'QuickBooks did not return the invoice. Open it in QuickBooks and check it before tapping again');

  tm('save');
  // it is the final draft from here on: nothing below may throw. Read back and checked, line by line.
  var fresh = back, checks = [];
  try { fresh = obById_(inv.Id) || back; } catch (eB) { checks.push('it could not be read back from QuickBooks'); }
  var confirm = function (fr) {
    var c = [], L2 = iwLines_(fr), non = L2.parts.concat(L2.permits);
    if (iwInitialMemo_(fr.PrivateNote)) c.push('its memo still says INITIAL DRAFT');
    if (plan.hasMat) { if (non.length !== 1 || obC_(non[0].Amount) !== plan.matC || Number((non[0].SalesItemLineDetail || {}).Qty) !== 1) c.push('the Materials line is not one line of ' + obMoney_(plan.matC)); }
    else if (non.length) c.push('a parts line is still on it');
    plan.labour.forEach(function (l) {
      var m = L2.labour.filter(function (x) { return String(x.Id) === String(l.Id); })[0];
      if (!m || obC_(m.Amount) !== obC_(l.Amount) || Number((m.SalesItemLineDetail || {}).Qty) !== Number((l.SalesItemLineDetail || {}).Qty) || Number((m.SalesItemLineDetail || {}).UnitPrice) !== Number((l.SalesItemLineDetail || {}).UnitPrice)) c.push('a labour line changed');
    });
    var tot = obC_(fr.TotalAmt), tax = fr.TxnTaxDetail ? obC_(fr.TxnTaxDetail.TotalTax) : 0;
    if (tot - tax !== plan.subC) c.push('the subtotal reads ' + obMoney_(tot - tax) + ', the office worked out ' + obMoney_(plan.subC));
    if (plan.gstKnown && Math.abs(tax - plan.gstC) > 1 && Math.abs(tax - plan.gstAggC) > 1) c.push('the GST reads ' + obMoney_(tax) + ', 5% of the lines is ' + obMoney_(plan.gstAggC));
    if (fr.Balance != null && obC_(fr.Balance) !== tot) c.push('its balance is not its total');
    if (String(fr.EmailStatus || 'NotSet') !== 'NotSet') c.push('its email status reads ' + fr.EmailStatus);
    if (String(fr.DocNumber || '') !== plan.doc) c.push('its number changed to ' + fr.DocNumber);
    return c;
  };
  try {
    var c1 = confirm(fresh);
    // QuickBooks left the OLD tax on the new lines (invoice 195, Nov 19): one more save that only asks for the tax again
    var taxNow = fresh.TxnTaxDetail ? obC_(fresh.TxnTaxDetail.TotalTax) : 0;
    if (plan.gstKnown && Math.abs(taxNow - plan.gstC) > 1 && Math.abs(taxNow - plan.gstAggC) > 1 && plan.oldTaxC != null && taxNow === plan.oldTaxC) {
      try { var b2 = (obPost_({ Id: String(fresh.Id), SyncToken: String(fresh.SyncToken), sparse: true, TxnTaxDetail: {} }, obRid_()) || {}).Invoice; if (b2) { fresh = obById_(inv.Id) || b2; c1 = confirm(fresh); } } catch (eT) {}
    }
    checks = checks.concat(c1);
  } catch (eCk) { checks.push('it could not be checked (' + obErr_(eCk) + ')'); }
  tm('read');
  var doc2 = String(fresh.DocNumber || plan.doc), fg = figNow(fresh), notes = plan.notes.slice();
  if (plan.body.BillEmail) notes.push('Billing email set to ' + plan.body.BillEmail.Address + ' (setting it sends nothing).');
  if (checks.length) notes.push('CHECK in QuickBooks: ' + checks.join('; ') + '.');
  var closeLog = obPoLog_(po, job, doc2, String(fresh.TxnDate || ''), plan.lastDay), did = [];
  try { IW_RUN_.mi = {}; var tw = iwOne_(fresh, { po: poKeyV_(po), how: 'built' }, 'built', { dateIt: true, force: true }); did = (tw && tw.did) || []; if (tw && tw.inv && tw.inv.TxnDate) fg.date = String(tw.inv.TxnDate); if (tw && tw.issue) notes.push('Not finished: ' + tw.issue + '.'); } catch (eW2) {}
  if (did.length) closeLog = (closeLog ? closeLog.replace(/\.$/, '') + '. ' : '✓ ') + 'Invoice ' + did.join(', ') + '.';
  // it was dated by this build: the office's later looks (and a second tap) leave its date alone
  try { var stD = iwStateGet_(fresh.Id); if (stD && !stD.dated) { stD.dated = iwToday_(); iwStatePut_(fresh.Id, stD); } } catch (eSd) {}
  var built = obRow_(po, job, doc2, 'built', { cost: obD_(plan.costC), pct: plan.nParts ? plan.pct : '', price: plan.hasMat ? obD_(plan.matC) : '', sub: fg.sub, gst: fg.gst, total: fg.total, date: fg.date },
    pre + notes.join(' '), o.reqId, closeLog);
  try { buildAnsDrop_(po, job, 'final'); } catch (eD) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (eT2) {}
  tm('record');
  try { log_(user, 'officeBuild', job, po, 'FINAL DRAFT #' + doc2 + ' built by the office in ' + String(Math.round((Date.now() - t0) / 100) / 10) + ' s: parts ' + obMoney_(plan.costC) + ' + ' + plan.pct + '% = ' + obMoney_(plan.priceC) +
    (plan.permitC ? ' + permit ' + obMoney_(plan.permitC) : '') + ', ' + iwMoney_(fg.total) + ' with GST' + (checks.length ? ' - CHECK: ' + checks.join('; ') : '') + ' [' + marks.join(', ') + ']'); } catch (eL) {}
  return { row: built, state: 'built', inv: fresh, checks: checks };
}

/* =====================================================================================================================
 * ONE TAP, ONE ANSWER  (called by invoiceRequest_ once its own checks and claims are through)
 * Returns the app's answer - or { fallback, why }: the office could not, and Claude is started exactly as before.
 * c: { billTo, claim, t0, qb }
 * ===================================================================================================================== */
function obRun_(user, po, job, stage, skip, p, c) {
  c = c || {};
  var t0 = c.t0 || Date.now();
  if (!po) return { fallback: true, why: 'the job has no job number' };
  try { if (!qboVaultGet_('QBO_REALM')) return { fallback: true, why: 'QuickBooks is not connected to the office' }; } catch (e0) { return { fallback: true, why: 'QuickBooks is not connected to the office' }; }
  var key = fdKey_(po, job), secs = function () { return Math.round((Date.now() - t0) / 100) / 10; };
  var answer = function (st, extra) {
    var out = { ok: true, stage: skip ? 'final' : stage, skip: skip, office: true, fired: false, status: st, note: (st.result && st.result.note) || '', secs: secs() };
    if (extra) Object.keys(extra).forEach(function (k) { out[k] = extra[k]; });
    return out;
  };
  if (stage === 'initial') {
    var claim = fireClaim_('obInit_', po || job, OB_.BUSY_SECS);
    if (claim && claim.busySince) return { ok: true, stage: skip ? 'final' : 'initial', skip: skip, office: true, fired: false, already: true, startedAt: claim.busySince,
      note: 'This job\'s draft is being built right now (started ' + claim.busySince + '). Give it a few seconds' };
    try {
      var reqId = (skip ? 'fd' : 'init') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
      obClearReq_(key);
      var A = obInitial_(user, po, job, p, { billTo: c.billTo, reqId: reqId, chain: skip, t0: t0 });
      if (A.fallback) return A;
      if (A.stop) return answer({ po: po, jobSite: job, state: 'stopped', office: true, result: { note: String(A.note).replace(/[.\s]+$/, '') + '.', from: 'initial', invoiceNo: '' } },
        { stopped: true, kind: A.kind || '', retry: !!A.retry, note: 'NOT built: ' + String(A.note).replace(/[.\s]+$/, '') });   // note: what a phone still on the app before v202 shows
      if (A.exists) {
        if (skip) return { ok: true, stage: 'final', skip: true, office: true, fired: false, refused: true, invoiceNo: A.doc,
          note: 'Invoice #' + A.doc + ' is already in QuickBooks for this job, so there is no initial draft to skip. Tap Build Final Draft to finish that invoice' };
        var er = obRow_(po, job, A.doc, 'initial already', { total: jfR2_(A.inv.TotalAmt), date: String(A.inv.TxnDate || '') }, A.note, reqId, obPoLog_(po, job, A.doc, String(A.inv.TxnDate || ''), ''));
        try { fdAfterInvoiced_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: A.doc }, null); } catch (eE) {}
        return answer(obStatus_(po, job, er, t0), { exists: true, invoiceNo: A.doc, qbId: String(A.inv.Id || ''), note: 'invoice #' + A.doc + ' is already in QuickBooks for this job' });
      }
      if (!skip) return answer(obStatus_(po, job, A.row, t0), { built: true, invoiceNo: A.doc, qbId: String(A.inv.Id || ''), miSaved: A.miSaved, lines: A.partLines, partsCost: A.partsCost, hours: A.hours,
        note: 'the office built it: initial draft #' + A.doc + ' is in QuickBooks now' });
      // "Build final draft now": the markup straight away, on the invoice just made (one request id runs through both halves)
      fdNoteRequest_(po, job, reqId, 0, null);
      var B = null;
      try { B = obFinal_(user, po, job, { inv: A.inv, reqId: reqId, note1: A.note, t0: t0 }); }
      catch (eB) { B = { fallback: true, why: obErr_(eB) }; }
      if (B.fallback) B = { row: obRow_(po, job, A.doc, 'stopped', {}, 'Invoice #' + A.doc + ' is in QuickBooks as the initial draft, at cost, but the final draft could not be built (' + B.why + '). Tap Build Final Draft to finish it.', reqId), state: 'stopped' };
      return answer(obStatus_(po, job, B.row, t0), { fired: true, requestId: reqId, built: B.state === 'built', invoiceNo: A.doc, qbId: String(A.inv.Id || ''), miSaved: A.miSaved, lines: A.partLines, partsCost: A.partsCost });
    } finally { fireRelease_('obInit_', po || job); }
  }
  // the final draft of an invoice already in QuickBooks
  var rid = 'fd' + Utilities.getUuid().replace(/-/g, '').slice(0, 8), base = 0;
  try { base = fdTab_().getLastRow(); } catch (eT) {}
  var F = obFinal_(user, po, job, { inv: c.inv || null, qb: c.qb || '', reqId: rid, t0: t0 });
  if (F.fallback) return F;
  fdNoteRequest_(po, job, rid, base, null);            // so every screen asking finalStatus is given THIS answer, not an older one
  return answer(obStatus_(po, job, F.row, t0), { fired: true, requestId: rid, built: F.state === 'built', invoiceNo: F.row.inv, qbId: F.inv ? String(F.inv.Id || '') : '' });
}

/* action "invoiceWarm" { po, jobSite, items: [{sku, desc}] } (admins; changes nothing in QuickBooks): asked quietly as the
 * parts list opens, so the tap that follows finds everything ready - the QuickBooks sign-in, the customers, the words for
 * each part - and so the list can say, before anything is built, what the hour sheet says and whose invoice it will be. */
function invoiceWarm_(user, p) {
  requireAdmin_(user);
  var po = String((p && p.po) || '').trim(), job = String((p && p.jobSite) || '').trim(), out = { ok: true, fast: obOn_() };
  if (!out.fast || !po) return out;
  poMemoOn_(); obBusy_();
  try { if (!qboVaultGet_('QBO_REALM')) { out.fast = false; return out; } } catch (e0) { out.fast = false; return out; }
  try { jfCustomers_(); } catch (e1) {}
  try { var items = (Array.isArray(p.items) ? p.items : []).filter(function (it) { return it && (it.sku || it.desc) && !isPermitSku_(it.sku); }).slice(0, 200)
          .map(function (it) { return { sku: String(it.sku || ''), desc: String(it.desc || '') }; });
        if (items.length) obNames_(items); } catch (e2) {}
  try { out.sheet = obSheetCheck_(po, job); } catch (e3) {}
  return out;
}

/* =====================================================================================================================
 * THE SELF-TEST  (the "Office self-test" tab of the price list; nothing is ever written to QuickBooks)
 * A row with a job number and a stage (initial | final) and nothing under Status is worked out by the office on its next
 * five-minute look, exactly as the Build button would - the job, the hours, the customer, the invoice number, every line
 * and its words; or the invoice as it stands, its guards and the one Materials line - and the answer is written beside it,
 * with the seconds each step took. It stops just before the save: no invoice, no customer, no PO Log, no answer row.
 * (An initial test uses the parts list last SAVED for the job.)
 * ===================================================================================================================== */
var OB_TEST_TAB_ = 'Office self-test';
var OB_TEST_HEADERS_ = ['Asked at', 'PO', 'Stage (initial / final; add "timed" to run it as the tap would)', 'Status (leave blank to run)', 'What the office would build - nothing is written to QuickBooks', 'Seconds'];
function obDry_(po, stage, quick) {   // quick: as the tap itself would run - the hours read once, the quick way, no comparison
  var t0 = Date.now(), sys = jfSys_(), L = [];
  try { if (!qboVaultGet_('QBO_REALM')) return 'QuickBooks is not connected to the office.'; } catch (e0) { return 'QuickBooks is not connected to the office.'; }
  var J = jfJob_(po, ''), job = J.job || po;
  if (!quick) L.push(obHoursCheck_(po, job));
  var line = function (qty, unit, amount, desc) { return '  ' + qty + ' x ' + iwMoney_(unit) + ' = ' + iwMoney_(amount) + '  ' + String(desc || '(no description)'); };
  if (stage === 'final') {
    var F = obFinal_(sys, po, job, { dry: true, t0: t0 });
    if (F.fallback) return L.concat('CLAUDE WOULD BE STARTED: ' + F.why).join('\n');
    var doc = String((F.inv && F.inv.DocNumber) || ''), who = String((F.inv && F.inv.CustomerRef && F.inv.CustomerRef.name) || ''), steps = 'Steps: ' + (F.marks || []).join(', ');
    if (F.stop) return L.concat((doc ? 'Invoice #' + doc + ' - ' : '') + 'STOP: ' + F.stop).join('\n');
    var P = F.plan || {};
    if (P.stop) return L.concat('Invoice #' + doc + ' (' + who + ') - STOP: ' + P.stop, steps).join('\n');
    if (P.already !== undefined) return L.concat('Invoice #' + doc + ' (' + who + ') - ALREADY FINAL: nothing to do. ' + (P.already || ''), steps).join('\n');
    if (P.hand) return L.join('\n') + '\n' + 'Invoice #' + doc + ' (' + who + ') - ALREADY HAS THE MARKUP (' + iwMoney_(P.mk.cost) + ' at cost, ' + iwMoney_(P.mk.price) + ' on the invoice' + iwPermitWords_(P.mk) + '): not marked up again.';
    L.push('Invoice #' + doc + ' (' + who + ') would become the FINAL DRAFT:');
    P.body.Line.forEach(function (l) { var d = l.SalesItemLineDetail || {}; L.push(line(d.Qty, d.UnitPrice, l.Amount, l.Description)); });
    L.push('Parts ' + obMoney_(P.costC) + (P.nParts ? ' + ' + P.pct + '% = ' + obMoney_(P.priceC) : '') + (P.permitC ? ' + permit at cost ' + obMoney_(P.permitC) : '') + (P.hasMat ? ' -> Materials ' + obMoney_(P.matC) : ' (no parts line)'));
    L.push('Subtotal ' + obMoney_(P.subC) + ', GST ' + obMoney_(P.gstAggC) + ', total ' + obMoney_(P.subC + P.gstAggC) + ' (was ' + iwMoney_(F.inv.TotalAmt) + ')');
    L.push('Memo: "' + P.body.PrivateNote + '" (was "' + String(F.inv.PrivateNote || '') + '"); dated ' + P.body.TxnDate + ', due ' + P.body.DueDate + '; billing email ' + (P.hasEmail ? 'already set' : (P.emailFor ? 'would be set (one is on file)' : 'none on file')));
    if (P.notes.length) L.push('Notes: ' + P.notes.join(' '));
    L.push('Steps: ' + (F.marks || []).join(', '));
    return L.join('\n');
  }
  var list = invoiceMaterials_(sys, { po: po, jobSite: job });
  var bt = null; try { bt = ivBillTo_(po, job, null, sys); } catch (eB) { return 'The customer could not be settled: ' + obErr_(eB); }
  if (bt && bt.ask) return L.concat('ASK PAUL: ' + bt.question).join('\n');
  var tPre = Math.round((Date.now() - t0) / 100) / 10;
  var A = obInitial_(sys, po, job, { _items: list.items || [] }, { billTo: bt, dry: true, t0: t0 });
  if (A.fallback) return L.concat('CLAUDE WOULD BE STARTED: ' + A.why).join('\n');
  if (A.stop) return L.concat('STOP: ' + A.note).join('\n');
  if (A.exists) return L.concat('ALREADY THERE: ' + A.note).join('\n');
  L.push('INITIAL DRAFT #' + A.doc + ' for ' + A.customer + ' (' + job + '), terms ' + A.term + ':' + (list.found ? '' : '  [no parts list is saved for this job: labour only]'));
  A.lines.forEach(function (l) { L.push(line(l.qty, l.unit, l.amount, l.desc)); });
  L.push('Labour ' + obMoney_(A.labC) + ', parts at cost ' + obMoney_(A.partsC) + (A.permitC ? ', permit ' + obMoney_(A.permitC) : '') + ', subtotal ' + obMoney_(A.labC + A.partsC + A.permitC) +
    (A.halves ? '  [' + A.halves + ' line(s) on exactly half a cent]' : ''));
  L.push('Memo: "' + A.memo + '"');
  if (A.notes.length) L.push('Notes: ' + A.notes.join(' '));
  L.push('Steps: before the build ' + tPre + ' (the hours check above included), ' + (A.marks || []).join(', '));
  return L.join('\n');
}
/* The job's hours read both ways - every timesheet (as every screen reads them today) and the quick read - set side by
 * side. The build that follows uses the full read. */
function obHoursCheck_(po, job) {
  var sys = jfSys_(), sec = function (ms) { return String(Math.round(ms / 100) / 10); }, t0 = Date.now(), fast = null, why = '';
  try { fast = jobHoursRead_(sys, po, job, true); } catch (e) { why = obErr_(e); }
  var t1 = Date.now(), full = jobHoursRead_(sys, po, job, false), t2 = Date.now();
  JF_HF_[String(po || '') + '|' + String(job || '')] = full;
  var probe = '';
  try { var d5 = String(po || '').replace(/\D/g, '');
    if (d5.length === 5) { var p0 = Date.now(), all = masterSs_().createTextFinder(d5.split('').join('\\D*')).useRegularExpression(true).findAll(), p1 = Date.now(), tabs = {};
      all.slice(0, 150).forEach(function (r) { tabs[r.getSheet().getName()] = (tabs[r.getSheet().getName()] || 0) + (r.getRow() > 0 && r.getColumn() > 0 ? 1 : 0); });
      probe = '\n(One search of the whole workbook instead: ' + all.length + ' cell(s) in ' + sec(p1 - p0) + ' s; placing ' + Math.min(150, all.length) + ' of them took ' + sec(Date.now() - p1) + ' s, on ' + Object.keys(tabs).length + ' tab(s).)'; }
  } catch (eP) { probe = '\n(One search of the whole workbook could not be timed: ' + obErr_(eP) + ')'; }
  var out = 'Hours on file: ' + (full.entries || []).length + ' shift(s), every timesheet read in ' + sec(t2 - t1) + ' s. The quick read ';
  if (!fast) return out + 'did not answer (' + (why || 'not a job it can answer for') + ').' + probe;
  if (JSON.stringify(fast) === JSON.stringify(full)) return out + 'took ' + sec(t1 - t0) + ' s and gives EXACTLY THE SAME answer.' + probe;
  var ids = function (x) { return (x.entries || []).map(function (e) { return e.id; }); }, a = ids(fast), b = ids(full);
  return out + 'took ' + sec(t1 - t0) + ' s and gives A DIFFERENT ANSWER: ' + a.length + ' shift(s); only in the quick read: ' + (a.filter(function (x) { return b.indexOf(x) < 0; }).join(', ') || 'none') +
    '; only in the full read: ' + (b.filter(function (x) { return a.indexOf(x) < 0; }).join(', ') || 'none') + '.';
}
/* From the five-minute timer (keepWarm): at most two waiting rows a look. */
function obSelfTest_() {
  var sh = plTab_(OB_TEST_TAB_, OB_TEST_HEADERS_), last = sh.getLastRow();
  if (last < 2) return 0;
  var vals = sh.getRange(2, 1, last - 1, 4).getValues(), done = 0;
  for (var i = 0; i < vals.length && done < 2; i++) {
    var po = String(vals[i][1] == null ? '' : vals[i][1]).trim(), st = String(vals[i][3] == null ? '' : vals[i][3]).trim();
    if (!po || st) continue;
    var stCell = String(vals[i][2] == null ? '' : vals[i][2]), stage = /^\s*f/i.test(stCell) ? 'final' : 'initial', quick = /quick|fast|timed/i.test(stCell), t0 = Date.now(), res = '', ok = true;
    sh.getRange(i + 2, 4).setValue('running');
    try { SpreadsheetApp.flush(); } catch (eFl) {}
    var tW = Date.now() - t0; t0 = Date.now();
    try { JF_HF_ = {}; JF_LOG_ = null; IW_RUN_.mi = {}; IW_RUN_.hours = {}; poMemoOn_(); res = obDry_(po, stage, quick) + '\n(marking this row "running" took ' + (Math.round(tW / 100) / 10) + ' s)'; }
    catch (e) { ok = false; res = 'FAILED: ' + String((e && e.stack) || (e && e.message) || e).slice(0, 2000); }
    sh.getRange(i + 2, 4, 1, 3).setValues([[(ok ? 'done ' : 'failed ') + iwNow_(), txt_(String(res).slice(0, 45000)), Math.round((Date.now() - t0) / 100) / 10]]);
    done++;
  }
  return done;
}
