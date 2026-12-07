/**
 * InstantInvoice.gs - PCW/PRO Timesheet backend (v152; v157 the audit's fixes; v158 audit 2's, and show-only)
 *
 * INVOICE ON THE SPOT (Paul, 28 Nov 2026: "find ways so we can build the invoices as instant as possible as
 * the crew finishes the job, invoices should be quickly accessible for them so that we could give them the
 * option to pay up"). He chose: the crew tap Job finished and confirm the part quantities (no prices shown);
 * the office builds the FINAL invoice straight in QuickBooks through its own connection (QboVault.gs, Code.gs
 * qboApi_); the crew's phone shows the invoice number and total and how to pay (e-transfer, card) for the customer
 * to see. v158 (Paul, 29 Nov): the crew never send it - "the office will send the actual invoice after everything
 * was checked". Their answers carry no phone or email; nothing here sends anything.
 *   - Hours not approved yet ARE billed, and flagged to Paul (his answer, 28 Nov: "Bill them, flag me").
 *   - No truck charge is ever added (his answer: "Never add it").
 *
 * The invoice is built the way the two invoice routines build it, in one go:
 *   labour   one line per role: journeyman (item 23, $105), apprentice (item 85, $50); each person's job
 *            hours rounded to the half hour (.25/.75 up), as recorded - the journeyman is NOT raised to the
 *            apprentice's hours any more (Paul, 28 Nov: "take off the rule of matching the hours"); the
 *            apprentice line carries the journeyman's words. The crew see and check the hours with the parts.
 *   parts    the job's supplier receipts (Job POs) and parts logged off the shelf, at the crew's confirmed
 *            quantities, at cost; ONE Materials line (item 3) at cost x the tier on the total parts cost
 *            (43 / 36 / 30 / 20 %), the permit fee inside it AT COST, described in plain words, no counts.
 *   tax      GST code 3 on every line, QuickBooks works the tax out (TaxExcluded).
 *   number   the PO's last three digits; taken by another job -> past both the highest invoice number and the highest
 *            job number on the PO Log (v157), so it never lands on a number a waiting job will want.
 *   terms    v157 - Net 30 with its due date, as on every invoice in the books (the customer's own terms if set).
 *   customer the PO Log's contact / company / email matched to QuickBooks; none -> created; two or more,
 *            or one of the names Paul always picks himself -> a question for Paul on Today (one tap).
 * Never sent (EmailStatus is never written), never a second invoice for a job, never a cost, markup or
 * supplier in front of the crew. A job that already has an invoice is left to Paul.
 * v157 (Paul's audit, 29 Nov): a job not on the PO Log, or a receipt that may be on file twice, waits for Paul on Today;
 * Paul is told what the crew changed; "already invoiced" needs real evidence; a typed answer picks a customer only by
 * a whole name; the crew's screen reads the invoice's total (and whether it is paid) from QuickBooks each time.
 * v158 (audit 2, 29 Nov): the phone says what each quantity showed when its screen opened, and only a real change is
 * the crew's - a receipt on file twice that Paul answered since, or one filed while the screen was open, is billed
 * as it stands; a part added by hand that the clock-out log also brings is counted once; Paul's own screen for a
 * waiting one builds what it shows; jobs Paul invoices himself (R26172) and jobs the PO Log calls Closed, Invoiced
 * or Cancelled wait for him; an invoice whose memo names the job is found under any number; an answer kept for
 * another question never picks the customer; a name Paul types that QuickBooks does not have says so, and can be
 * made a new customer; a PO Log that cannot be read is said as such.
 *
 * v159 (audit 3, and Paul, 30 Nov: "we can also do it where the crew can show or text/email the customer the breakdown
 * (labor and combined materials with Mark up) final invoice to justify the total. As long as the office gets a copy too
 * and ensure that everything was done properly"): the crew's screen shows the invoice's own lines as QuickBooks has them
 * (labour, ONE materials line with the markup already in it, GST, total - never a cost or the markup), and the crew can
 * text or email that breakdown with the pay details from their own phone. An email copies the office; every text or
 * email is kept on the job for the office (Today) and in the Activity Log. The office still checks the invoice and
 * sends the real one from QuickBooks. Also: the invoice's memo (which prints on customer statements) says only the job
 * and the day - the check notes stay in the app; a phone on an older copy of the app is told to update; Paul's corrected
 * screen is used when he answers from Today; "X, not X Farms" means X; a kept answer picks the customer only when its
 * question asked who to bill; Paul is told when the parts list changed after the crew's screen opened.
 *
 * Off until Paul switches it on (Admin > QuickBooks > Invoices on the spot).
 */
var JF_ = {
  ON: 'INSTANT_INVOICE', ETRANSFER: 'PAY_ETRANSFER', CARD: 'PAY_CARD_URL',
  ETRANSFER_DEFAULT: 'admin@proes.ca',
  CARD_DEFAULT: 'https://pro-electrical-services.myhelcim.com/hosted/?token=832e14cbdffd98dd3bd428',
  ITEM_J: '23', ITEM_A: '85', ITEM_MAT: '3', TAX: '3', RATE_J: 105, RATE_A: 50,
  NEVER: { '2': 1, '183': 1, '157': 1 },            // TRIAL, Test, the sample customer
  ALIAS: [[/\bfuel\s*co\b/i, '125'], [/\bkfc\b/i, '4'], [/\blife church\b/i, '189'], [/\b56 north\b/i, '188'], [/\bnorthern metallic\b/i, '184']],
  ASK: [/nampa foods/i, /teich?roeb|teiroeb/i, /rick findlay|better living/i, /lavergne|\bjacey\b/i, /apex contracting|polansky|justin baker/i,
        /peace country wagyu/i, /c4 holdings|craddock/i, /garant/i, /\bbyron\b/i],
  NOT_PRO: { pcw: 1, gng: 1, general: 1 },
  BUSY_SECS: 240, REQ_SECS: 21600, WAIT_DAYS: 14,
  TERMS: { '1': 0, '2': 15, '3': 30, '4': 60 }, TERM_DEFAULT: '3',  // QuickBooks' terms: due on receipt, Net 15, Net 30, Net 60
  PAUL_ONLY: 'JF_PAUL_ONLY', PAUL_ONLY_SEED: ['R26172'],            // v158 - jobs Paul invoices himself (Isaac's cottage: milestones)
  // v159 - a kept answer picks the customer only when its question ASKED who is billed (audit 3: "The app has 7 h for this
  // customer and the hour sheets have 9 h" only mentions the customer; its answer "Use Charles Marinier's sheet" billed him)
  ANS_CUST: /\b(which|what)\s+(quickbooks\s+)?(customer|account)\b(?!['’]s)|\bbill[- ]?to\b|\bbilled\s+to\b|\b(bill|invoice)\s+(?:it|this(?:\s+one)?|them|him|her)\s+to\b|\binvoice\s+to\b|\bwho\s+(?:do|should|does|to|will|is)\b[^.?]{0,40}\b(bill|invoice|customer)\b/i,
  // v159 - on-the-spot calls from an older copy of the app are turned away with what to do (audit 3: a phone that had not
  // reloaded ran the morning's app - no "was", so a receipt on file twice was billed twice, and it said "send them your way")
  // v161 - 194: the app of 1 Dec draws the whole parts list on the picture (audit 4: the 30 Nov copy stopped after six lines)
  // and says what it showed with the office's copy
  // v162 - 195: the app of 2 Dec checks QuickBooks again when the signal comes back, sends only a copy checked lately and keeps
  // no cost on the phone (audit 5)
  // v163 - 196: the app of 3 Dec keeps its copy through an office hiccup, times a check on its own clock, and says who sent a
  // copy that waited on a shared phone (audit 6)
  MIN_APP: 196,
  OLD_APP: 'This phone is still running an older copy of the app. To update it: close the app completely, open it and wait 10 seconds, close it completely again, then open it once more and tap Job finished.',
  OFFICE_COPY: 'admin@proes.ca',                                     // v159 - an emailed breakdown copies the office here
  DONE_DAYS: 30                                                      // v161 - a built invoice is kept this long (was 7), then swept
};
/* v159 - the actions a phone on an older copy of the app may not use (Code.gs doPost turns them away) */
var JF_APP_ACTIONS_ = /^(jobFinishList|jobFinish|jobFinishAnswer|jobFinishHold|jobFinishClockOut|jfDateToday)$/;   // v161 - jfSent is not here: a copy of what was sent is always taken
function jfAppOk_(appV) { return (Number(appV) || 0) >= JF_.MIN_APP; }

/* The job's hours are read once per request (a crew member's own request reads them for the permission check,
 * the open shifts and the labour lines). Cleared at the start of every public action. */
var JF_HF_ = {};
function jfHoursOnFile_(po, job) { var k = String(po || '') + '|' + String(job || ''); if (!JF_HF_[k]) JF_HF_[k] = jobHoursOnFile_(jfSys_(), po, job); return JF_HF_[k]; }
function jfOn_() { return PropertiesService.getScriptProperties().getProperty(JF_.ON) === '1'; }
function jfSys_() { return { email: 'system', role: 'admin', permissions: defaultPermissions_('admin') }; }
function jfR2_(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function jfKey_(po, job) { return 'jf_' + fdKey_(po, job); }
function jfPay_() {
  var p = PropertiesService.getScriptProperties();
  return { etransfer: p.getProperty(JF_.ETRANSFER) || JF_.ETRANSFER_DEFAULT, card: p.getProperty(JF_.CARD) || JF_.CARD_DEFAULT };
}
/* v157 - THE PO LOG, read once per request: every job number on it (the highest decides where a taken invoice number
 * moves to) and the invoice numbers written against each job (a number another job holds is that job's invoice). */
var JF_LOG_ = null;
function jfLogRows_() {
  var ss = SpreadsheetApp.openById(CONFIG.PO_SPREADSHEET_ID), sh = poTab_(ss, CONFIG.PO_SHEET_NAME);
  if (!sh) return [];
  var hdr = poHeader_(sh, 'po number'), headerRow = hdr ? hdr.row : CONFIG.PO_HEADER_ROWS, last = sh.getLastRow();
  if (last <= headerRow) return [];
  var wide = Math.max(CONFIG.PO_NUMBER_COL, CONFIG.PO_QB_COL || 0);
  return sh.getRange(headerRow + 1, 1, last - headerRow, wide).getValues().map(function (v) {
    var qb = CONFIG.PO_QB_COL ? String(v[CONFIG.PO_QB_COL - 1] == null ? '' : v[CONFIG.PO_QB_COL - 1]) : '';
    return { po: String(v[CONFIG.PO_NUMBER_COL - 1] || '').trim(), qb: qb.split(/[^A-Za-z0-9-]+/).filter(String) };
  }).filter(function (r) { return r.po; });
}
function jfLog_() {
  if (JF_LOG_) return JF_LOG_;
  var out = { claimed: {}, maxSeq: 0 };
  try {
    jfLogRows_().forEach(function (r) {
      var k = poKeyV_(r.po), m = /^[A-Z]+\d{2}(\d{3,})$/.exec(k);
      if (m && Number(m[1]) > out.maxSeq) out.maxSeq = Number(m[1]);
      (r.qb || []).forEach(function (n) { n = String(n).trim(); if (n && !out.claimed[n]) out.claimed[n] = k; });
    });
  } catch (e) { out.err = String(e && e.message || e) || 'the PO Log could not be read'; }   // v158
  JF_LOG_ = out;
  return out;
}
function jfReEsc_(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
/* v159 - the job number as it may be written: "R26213", "R 26213", "R-26213" */
function jfPoPat_(po) { var k = poKeyV_(po), m = /^([A-Z]+)(\d+)$/.exec(k); return m ? m[1] + '\\s?-?' + m[2] : jfReEsc_(String(po || '').trim()); }
function jfPoRe_(po) { return new RegExp('(^|[^A-Za-z0-9])' + jfPoPat_(po) + '(?![A-Za-z0-9])', 'i'); }
/* v159 - a memo that STARTS with the job, the way every builder writes it ("Job R26213 - 4510 50 St") */
function jfJobRe_(po) { return new RegExp('^\\s*job\\s*(?:no\\.?\\s*|#\\s*)?:?\\s*' + jfPoPat_(po) + '(?![A-Za-z0-9])', 'i'); }
function jfAddDays_(ymd, days) { var a = String(ymd).split('-').map(Number); return new Date(Date.UTC(a[0], a[1] - 1, a[2] + (Number(days) || 0))).toISOString().slice(0, 10); }
function jfQ_(n) { return String(Math.round((Number(n) || 0) * 1000) / 1000); }
function jfRole_(rate) { return rate === JF_.RATE_J ? 'journeyman' : rate === JF_.RATE_A ? 'apprentice' : ''; }

/* ---------------- the job ---------------- */
function jfJob_(po, job) {
  var row = null, map = {}, logErr = '';
  try { map = poFillMap_() || {}; row = map[String(po || '').trim().toUpperCase()] || null; } catch (e) { logErr = String(e && e.message || e) || 'error'; }
  // v157 - the job number as typed on the shift may differ by a space or a dash ("R 26213"): the same PO Log row
  if (!row && po) { var want = poKeyV_(po); Object.keys(map).some(function (k) { if (poKeyV_(k) === want) { row = map[k]; return true; } return false; }); }
  var onLog = !!row;
  // v158 - the PO Log could not be read at all (audit 2: a failed read was told to the crew as "not on the PO Log")
  if (!onLog && !logErr && typeof PO_FILL_ERR_ === 'string' && PO_FILL_ERR_) logErr = PO_FILL_ERR_;
  var f = {}; try { f = poFacts_(po) || {}; } catch (e) {}
  row = row || {};
  return { po: String(po || '').trim(), job: String(job || row.company || row.contact || '').trim(), onLog: onLog, logErr: onLog ? '' : logErr,
           contact: String(row.contact || '').trim(), company: String(row.company || '').trim(), email: String(row.email || f.email || '').trim(),
           phone: String(row.phone || '').trim(), address: String(row.address || '').trim(), status: String(row.status || '').trim(),
           qb: String(f.qb || '').trim() };
}

/* v158 - JOBS PAUL INVOICES HIMSELF (audit 2: R26172, Isaac's cottage, is billed in milestones - one invoice for
 * everything, built on the spot, would be wrong). Job finished is not offered on them and the office never builds one.
 * Paul sets it in Job details and takes it off there; R26172 is on the list until he changes it. */
function jfPaulOnlyList_() {
  var v = null; try { v = PropertiesService.getScriptProperties().getProperty(JF_.PAUL_ONLY); } catch (e) {}
  var list = JF_.PAUL_ONLY_SEED.slice();
  if (v != null) { try { list = JSON.parse(v) || []; } catch (e) { list = JF_.PAUL_ONLY_SEED.slice(); } }
  var out = []; (Array.isArray(list) ? list : []).forEach(function (x) { var k = poKeyV_(x); if (k && out.indexOf(k) < 0) out.push(k); });
  return out;
}
function jfPaulOnly_(po) { var k = poKeyV_(po); return !!k && jfPaulOnlyList_().indexOf(k) >= 0; }
/* action "jfPaulOnly" (admins): { po, on } - Paul invoices this job himself (on), or the crew may build it (off). */
function jfPaulOnlySet_(user, p) {
  requireAdmin_(user);
  var k = poKeyV_(p && p.po); if (!k) throw new Error('No job number given.');
  var list = jfPaulOnlyList_().filter(function (x) { return x !== k; });
  if (p.on) list.push(k);
  PropertiesService.getScriptProperties().setProperty(JF_.PAUL_ONLY, JSON.stringify(list));
  try { log_(user, 'jfPaulOnly', '', k, p.on ? 'Paul invoices this job himself - not on the spot' : 'the crew may invoice it on the spot'); } catch (e) {}
  return { po: k, on: !!p.on, list: list };
}
/* v158 - Closed (paid), Invoiced (sent) or Cancelled on the PO Log: not a job to bill on the spot. */
function jfClosedSt_(st) { return /^(closed|invoiced|cancel)/i.test(String(st || '').trim()); }
/* v158 - Paul's answer kept with the job (buildAnswer) picks the customer only when the question it answered was about
 * the customer (audit 2: "Use Charles Marinier's sheet", left for an hours question, billed Charles Marinier). */
function jfAnsFor_(po, job) {
  var ba = null; try { ba = buildAnsGet_(po, job); } catch (e) {}
  return (ba && ba.a && jfCustQ_(String(ba.q || ''))) ? String(ba.a) : '';
}
/* v159 - a question that ASKS who is billed: it says so in words (JF_.ANS_CUST), or the choices it offers ("(A or B)",
 * read the way the app reads them) are QuickBooks customers. Only mentioning "this customer" is not asking. */
function jfCustQ_(q) {
  q = String(q || ''); if (!q) return false;
  if (JF_.ANS_CUST.test(q)) return true;
  var ch = jfQChoices_(q); if (ch.length < 2) return false;
  var all = []; try { all = jfCustomers_(); } catch (e) { return false; }
  var hits = ch.filter(function (c) { var n = jfNorm_(String(c).replace(/^bill\s+/i, '')); return !!n && all.some(function (x) { return jfNorm_(x.name) === n || jfNorm_(x.company) === n; }); });
  return hits.length >= 2;
}
/* the app's fdChoices_: the last "(A, B or C)" group in a question, 2 to 5 short choices */
function jfQChoices_(q) {
  var gs = [], re = /\(([^()]{3,160})\)/g, m;
  while ((m = re.exec(String(q || '')))) if (/\sor\s/i.test(m[1])) gs.push(m[1]);
  if (!gs.length) return [];
  var opts = gs[gs.length - 1].split(/\s*,\s*(?:or\s+)?|\s+or\s+/i).map(function (x) { return x.replace(/^(?:either|or)\s+/i, '').replace(/[?.!\s]+$/, '').trim(); })
    .filter(function (x) { return x && x.length <= 60; });
  return (opts.length >= 2 && opts.length <= 5) ? opts : [];
}


/* ---------------- the parts (with costs; never sent to the crew as they are) ----------------
 * One row per part: the job's supplier receipts grouped by our SKU (else the description), their quantities
 * added and their cost averaged by quantity; then parts logged off the shelf for this job that no receipt
 * carries, at the price they were logged at. A permit fee is kept apart (at cost, never a crew line).
 * When Paul saved a parts list for the job (Build initial draft), its quantities are the starting point. */
function jfParts_(po, job) {
  var sys = jfSys_(), m = jobMaterials_(sys, { jobSite: job, poNumber: po, withDups: true }), map = {}, order = [], permits = [];
  var names = {}; try { matRows_().rows.forEach(function (r) { var sk = String(r[M_SKU - 1] || '').trim().toUpperCase(); if (sk && !names[sk]) names[sk] = { name: String(r[M_DESC - 1] || '').trim(), unit: String(r[M_UNIT - 1] || '').trim(), price: Number(r[M_PRICE - 1]) || 0 }; }); } catch (e) {}
  var keyOf = function (sku, desc) { return String(sku || '').trim().toUpperCase() || ('D:' + lc_(desc)); };
  (m.bought || []).forEach(function (b) {
    var q = Number(b.qty) || 0, pr = Number(b.price) || 0;
    if (isPermitSku_(b.sku)) { permits.push({ desc: String(b.desc || 'Electrical permit'), cost: jfR2_(q * pr), supplier: String(b.supplier || ''), invoice: String(b.invoice || '') }); return; }
    var k = keyOf(b.sku, b.desc); if (!k || k === 'D:') return;
    var it = map[k];
    if (!it) { var nm = names[String(b.sku || '').trim().toUpperCase()];
      it = map[k] = { k: k, sku: String(b.sku || '').trim(), desc: String(b.desc || '').trim(), name: nm && nm.name ? nm.name : '', uom: String(b.uom || (nm && nm.unit) || '').trim(),
                      bought: 0, cost: 0, qty: 0, from: 'receipt', sups: [], invs: [] }; order.push(k); }
    it.bought += q; it.cost += q * pr;
    if (b.supplier && it.sups.indexOf(String(b.supplier)) < 0) it.sups.push(String(b.supplier));
    if (b.invoice && it.invs.indexOf(String(b.invoice)) < 0) it.invs.push(String(b.invoice));
  });
  // off the shelf: logged as used on this job, on none of its receipts (a "parts list" row is Paul's own list, below)
  (m.used || []).forEach(function (u) {
    var st = lc_(u.status); if (st.indexOf('to return') === 0 || st === 'parts list') return;
    var k = keyOf(u.sku, u.desc); if (!k || k === 'D:' || isPermitSku_(u.sku)) return;
    if (map[k] && map[k].from === 'receipt') return;            // came out of this job's own purchase
    var q = Number(u.qty) || 0, nm = names[String(u.sku || '').trim().toUpperCase()];
    var pr = Number(u.price) || (nm ? nm.price : 0);
    var it = map[k];
    if (!it) { it = map[k] = { k: k, sku: String(u.sku || '').trim(), desc: String(u.desc || '').trim(), name: nm && nm.name ? nm.name : '', uom: nm && nm.unit ? nm.unit : '',
                               bought: 0, cost: 0, qty: 0, from: 'shop', sups: [], invs: [] }; order.push(k); }
    it.bought += q; it.cost += q * pr;
  });
  var items = order.map(function (k) { var it = map[k]; it.bought = Math.round(it.bought * 1000) / 1000;
    it.unit = it.bought > 0 ? it.cost / it.bought : (names[String(it.sku).toUpperCase()] ? names[String(it.sku).toUpperCase()].price : 0);
    it.qty = Math.max(0, it.bought); return it; }).filter(function (it) { return it.bought > 0; });
  // Paul's saved parts list, if any: its quantities win, and his own extra lines come along at his cost
  var saved = null; try { saved = invoiceMaterials_(sys, { po: po, jobSite: job }); } catch (e) {}
  if (saved && saved.found) {
    var sq = {}, extra = [], zero = {}, onJob = {};
    items.forEach(function (it) { onJob[it.k] = 1; });
    (saved.items || []).forEach(function (x) {
      if (isPermitSku_(x.sku)) return;
      var k = keyOf(x.sku, x.desc);
      // v157 - a line the job already has takes his quantity: a receipt's, and also a part the crew logged off the shelf
      // that Paul put on his list too (it was billed twice: once as the crew's, once as his)
      if (onJob[k]) sq[k] = (sq[k] || 0) + (Number(x.qty) || 0);
      else extra.push(x);
    });
    (saved.zeros || []).forEach(function (z) { var k = keyOf(z.sku, z.desc); if (z.bought !== null && onJob[k] && sq[k] == null) { sq[k] = 0; zero[k] = 1; } });
    items.forEach(function (it) { if (sq[it.k] != null) { it.qty = Math.max(0, sq[it.k]); if (zero[it.k] || !(it.qty > 0)) it.paulZero = true; } });
    extra.forEach(function (x, i) {
      var nm = names[String(x.sku || '').trim().toUpperCase()];
      items.push({ k: 'S' + i + ':' + keyOf(x.sku, x.desc), sku: String(x.sku || ''), desc: String(x.desc || ''), name: nm && nm.name ? nm.name : String(x.desc || ''),
                   uom: String(x.uom || (nm && nm.unit) || ''), bought: 0, unit: x.unit == null ? (nm ? nm.price : 0) : Number(x.unit), qty: Number(x.qty) || 0, from: 'saved', sups: [], invs: [] });
    });
  }
  // v157 - where each quantity starts, so Paul can be told what the crew changed (jfBuild_)
  items.forEach(function (it) { it.start = Math.max(0, Number(it.qty) || 0); });
  return { items: items, permits: permits, savedAt: saved && saved.found ? saved.savedAt : '', dups: (m && m.dups) || [] };
}
/* What the crew may see of the list: the part, how many, the unit. No cost, supplier or invoice. */
function jfPublic_(items) {
  return items.map(function (it) {
    return { k: it.k, name: jfPlain_(it.name || it.desc), qty: Math.round((Number(it.qty) || 0) * 1000) / 1000, uom: it.uom || '', from: it.from };
  });
}
/* A part's name for people: the price list's own name without the nickname in brackets, or the supplier's
 * shouting turned into a sentence. */
var JF_KEEP_ = { GFCI: 1, AFCI: 1, EMT: 1, PVC: 1, LED: 1, TECK: 1, NMD90: 1, NMWU: 1, ACWU90: 1, ACWU: 1, RWU90: 1, USB: 1, AC90: 1, CSA: 1, BX: 1 };
function jfPlain_(s) {
  s = String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (s && s === s.toUpperCase() && /[A-Z]{3}/.test(s))           // the supplier's shouting: words to lower case, trade names kept
    s = s.split(' ').map(function (w) { return (/^[A-Z]{4,}$/.test(w) && !JF_KEEP_[w]) ? w.toLowerCase() : w; }).join(' ');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/* ---------------- the customer's words for a part ----------------
 * Paul's naming rules (quickbook-invoice-building, references/item-naming.md): what it is, with its rating and
 * size in front; no maker or product line, no catalogue or part number, no colour or finish, no packaging or
 * purchase length, no box depth, nothing in brackets, no counts. Gemini writes the words when it can (jfAiNames_);
 * this is the plain cleanup it falls back on. */
var JF_BRANDS_ = /\b(abb|square[ -]?d|schneider(?: electric)?|leviton|royal|klein(?: tools)?|iberville|phoenix contact|cobra|milwaukee|eaton|cutler[- ]?hammer|hammond|ideal|sylvania|syl|lithonia(?: lighting)?|lth|rab|stanpro|greenlee|microlectric|hubbell|ecco|rotom|temflex|3m|wago|ilc|lutron|white-rodgers|edwards|imperial|intermatic|kidde|maxim(?: lighting)?|tenso|easyheat|reliahome|honeywell|brady|irwin|thomas (?:&|and) betts|t&b|eecol|siemens|bryant|pass (?:&|and) seymour|legrand|carlon|ipex|cantex|arlington|erico|ilsco|burndy|panduit|southwire|nexans|noma|liteline|westinghouse|mersen|bussmann|littelfuse|broan|nutone|panasonic|brk|first alert|wiska|raco|steel city|crouse[- ]hinds|appleton|killark|taymac|red dot|kindorf|unistrut|b-line|woodhead|philips|satco|feit|maxlite|cree|lumark|gardner bender|dewalt|hilti|tapcon|dottie|bridgeport|heyco|nsi|dimplex|stelpro|ouellet|generac|caseta|thql|cqo|qo|pon|homeline|cpx|nait|twister|clearglide|flatfit|wirewaffle|jet lube)\b/gi;
var JF_COLOURS_ = /\b((?:light |dark )?(?:white|black|ivory|almond|grey|gray|brown|bronze|red|blue|green|yellow|orange|clear|silver|nickel|chrome|beige|tan)(?:[\/-](?:white|black|ivory|almond|grey|gray|brown|bronze|red|blue|green|yellow|orange|clear|silver))*|wh|wht|blk|iv|gry|brz|alm)\b/gi;
var JF_ABBR_ = { brkr: 'breaker', bkr: 'breaker', rec: 'receptacle', recept: 'receptacle', recpt: 'receptacle', sw: 'switch', tog: 'toggle', wp: 'weatherproof',
  tr: 'tamper-resistant', st: 'self-test', conn: 'connector', junc: 'junction', inslated: 'insulated', insul: 'insulated', sgl: 'single', expan: 'expansion',
  galv: 'galvanized', fluor: 'fluorescent', lampholder: 'lampholder', recep: 'receptacle', cov: 'cover', cvr: 'cover', bx: 'box', ext: 'extension', adj: 'adjustable' };
var JF_ACRO_ = /^(gfci|afci|gfi|led|emt|pvc|teck|teck90|nmd90|nmwu|acwu|acwu90|rwu90|rw90|t90|ac90|tk|usb|csa|ul|nema|ic|co|cri|cct|al|cu|lb|ll|lr|xlpe|soow|sjoow|ft4|ft6|ac|dc|mc|ho|bx|tv|cat5e|cat6|mr16|gu10|br30|br40|a19|e26|pl|hid|hps|ip65|ip66|ip67|3r|4x|uv|ptz|cpvc|din|pex|fip|mip|npt|nc|no|cfm)$/i;
function jfRatingTok_(t) {
  return /^\d+(\.\d+)?(a|v|w|k|kw|va|kva|hp|lm|cfm|hz|mfd|uf|awg|mcm|kcmil|mm|cm|m|ft|in|ah|vac|vdc)$/i.test(t) || /^\d+(\/\d+)+(a|v|vac)?$/i.test(t) && !/^\d{4,}/.test(t)
    || /^\d+(\.\d+)?-\d+(\.\d+)?(v|a|w|vac)$/i.test(t) || /^\d+a\/\d+v$/i.test(t) || /^#\d+(\/\d+)?$/.test(t) || /^\d+[pgc]$/i.test(t)
    || /^\d+-(pole|gang|wire|way|jaw|space|spaces|circuit|conductor|phase)$/i.test(t) || /^(single|double|two|three)-(pole|gang|phase)$/i.test(t)
    || /^\d+(-\d+\/\d+)?"$/.test(t) || /^\d+\/\d+"$/.test(t) || /^\d+([-\/.]\d+)*['"]?x\d+([-\/.]\d+)*['"]?(x\d+([-\/.]\d+)*['"]?)?$/i.test(t)
    || /^\d+c-\d+(\/\d+)?$/i.test(t);
}
function jfCustName_(s) {
  var raw = String(s || '');
  s = raw.replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')                                          // brackets: nicknames, packaging, codes
    .replace(/\b\d+(\.\d+)?\s*k\s?a?ic\b/gi, ' ')                                         // interrupting rating
    .replace(/\b(c\/w|w\/o?)\b.*$/i, ' ').replace(/\bw\/(?=\S)/i, ' ')                    // "c/w ..." and "w/ ..." details
    .replace(/\bper (m|ft|foot|metre|meter|each|ea|roll|box|bag)\b/gi, ' ')
    .replace(/\b\d+\s*(pcs?|pieces?)(\s*\/\s*(bag|box|pack))?\b/gi, ' ').replace(/\b\d+\s*\/\s*(box|bx|bag|pk|pack|ctn|case|roll)\b/gi, ' ')
    .replace(/\b(box|bag|pack|pkg|case|roll) of \d+\b/gi, ' ').replace(/\b\d+\s*-?\s*pack\b/gi, ' ')
    .replace(/\bnon[- ]?tamper[- ]?resistant\b|\bnon[- ]tr\b/gi, ' ')                       // the feature it does NOT have
    .replace(/\b\d+(-\d+\/\d+)?"?\s*deep\b/gi, ' ')                                        // box depth
    .replace(JF_BRANDS_, ' ').replace(JF_COLOURS_, ' ');
  var parts = s.split(/\s*[,;]\s*/), head = parts.shift(), tail = [];
  parts.forEach(function (p) { p.split(/\s+/).forEach(function (t) { if (jfRatingTok_(t)) tail.push(t); }); });   // after a comma only ratings and sizes survive
  var toks = (head + ' ' + tail.join(' ')).split(/\s+/).filter(Boolean).map(function (t) {
    var bare = t.replace(/[.:]+$/, '');
    if (/^\d{4,}([\/-]\d+)*$/.test(bare) || /^\d+(-\d+){2,}$/.test(bare)) return '';                       // part numbers
    if (/[a-z]/i.test(bare) && /\d/.test(bare) && bare.length >= 4 && !jfRatingTok_(bare) && !JF_ACRO_.test(bare)
        && !/^\d+-[a-z]+(-[a-z]+)*$/i.test(bare)) return '';                                // catalogue codes (THQL1115, BC52171-K), not 3-way or 12-inch
    var ab = JF_ABBR_[bare.toLowerCase()]; if (ab && bare.toUpperCase() === bare) return ab;
    if (JF_ACRO_.test(bare) || jfRatingTok_(bare)) return bare.length <= 6 && /^[a-z]+$/i.test(bare) ? bare.toUpperCase() : bare;
    if (/^[A-Z][A-Z\-]{2,}$/.test(bare) || /^[A-Z][a-z]+(-[A-Za-z]+)*$/.test(bare)) return bare.toLowerCase();   // supplier shouting, Title Case
    return bare;
  }).filter(Boolean);
  // ratings and sizes at the end go in front: "plug-in breaker 20A" -> "20A plug-in breaker"
  var lead = []; while (toks.length > 1 && jfRatingTok_(toks[toks.length - 1]) && !/^x$/i.test(toks[toks.length - 2] || '')) lead.unshift(toks.pop());
  toks = lead.concat(toks);
  var out = toks.join(' ').replace(/\s+-\s+|\s*&\s*$/g, ' ').replace(/^[\s\-&,.]+|[\s\-&,.]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!/[a-z]{3}/i.test(out)) out = jfPlain_(raw.replace(/\([^)]*\)/g, ' ').replace(JF_BRANDS_, ' ')).replace(/,/g, ' ').replace(/\s+/g, ' ').trim();   // nothing left that says what it is
  return out;
}

/* Gemini writes the customer's words for each part and sorts out the bulk consumables (Misc.) and the tools
 * the electrician keeps (never billed on the spot). Kept 6 hours per name. A number that was not in the part's
 * name, or words sharing nothing with it, and that part gets the plain cleanup instead (jfCustName_). */
var JF_NAME_PROMPT_ = [
  'You write the parts line of an electrician\'s invoice for the customer (a homeowner or a business owner).',
  'For EACH numbered input line, return its plain-English name ("n") and its kind ("k").',
  'Rules for "n":',
  '- Say what it is, with the electrical rating and trade size in front: "15A single-pole breaker", "20A tamper-resistant self-test GFCI receptacle", "3/4\\" PVC conduit elbow", "14/2 copper wire", "6\\" LED wafer pot light", "4\\" square box", "metal device box".',
  '- Leave out: brand, maker and product-line names; catalogue, SKU and part numbers; colours and finishes; packaging (25/box, per m, bag of 100, 12 pack); box depth; purchase lengths and coil sizes; supplier abbreviations; anything in brackets.',
  '- Keep: ratings (amps, volts, watts, poles), trade sizes, capacity, and features that cost more (tamper-resistant, weatherproof, in-use, self-test, explosion-proof, dimmable, liquid-tight).',
  '- Write out shorthand: BRKR = breaker, REC/RECEPT = receptacle, SW = switch, TOG = toggle, TR = tamper-resistant, WP = weatherproof, 1P/2P = single-pole/two-pole, 1G/2G = 1-gang/2-gang, JUNC BX = junction box.',
  '- Lower case except acronyms and ratings (GFCI, AFCI, LED, EMT, PVC, TECK, 20A, 125V). One item, singular. No commas, no counts, no prices.',
  '- Never add a word or a number that is not in the input. If you cannot tell what it is, give the input words without the brand, the codes and the colour.',
  'Rules for "k":',
  '- "misc": only bulk consumables used up doing the work: electrical tape, wire nuts and marrettes, bulk wire connectors, staples, cable straps and clips, screws, bolts, nuts, washers, anchors, cable ties, sealant, silicone, duct seal, PVC cement, primer and glue, pulling lube, fish tape, labels, sandpaper, rags, blades, drill bits, anti-oxidant compound.',
  '- "tool": tools and equipment the electrician keeps: ladders, testers and meters, tool kits and tool boxes, screwdrivers, drills, saws, augers, vacuums, safety gear.',
  '- "part": everything else, including boxes, fittings, locknuts, bushings, connectors, wire, cable, conduit, devices, breakers, fixtures and lumber that is installed. When in doubt, "part".',
  'Answer with JSON only: {"items":[{"i":1,"n":"...","k":"part"}]} with exactly one entry per input line, "i" being the input line\'s number.'
].join('\n');
var JF_TOOL_ = /\b(ladder|tester|multimeter|manometer|tool ?(kit|box|set|bag)|packout|screwdriver|flashlight|vacuum|respirator|safety glasses|hard hat|impact driver|hammer drill|drill driver|tone (&|and) probe|clamp meter|drain auger)\b/i;
var JF_NEVER_MISC_ = /\b(receptacles?|switch(es)?|dimmers?|plates?|box(es)?|breakers?|panels?|load ?cent(re|er)s?|disconnects?|fixtures?|lights?|lamps?|conduit|gfci|afci|alarms?|detectors?|thermostats?|timers?|sensors?|meters?|ground rods?|transformers?|drivers?|contactors?|relays?|cable(?! (ties?|straps?|clips?|staples?))|wire(?! (nuts?|connectors?|ties?)))\b/i;
function jfIsTool_(s) { return JF_TOOL_.test(String(s || '')); }
function jfHash_(s) {
  s = String(s); var a = 5381, b = 0;
  for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = ((a << 5) + a + c) | 0; b = (c + (b << 6) + (b << 16) - b) | 0; }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36) + s.length.toString(36);
}
function jfAiOk_(input, n) {
  n = String(n || '').replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!n || n.length > 90 || /[$\n]/.test(n)) return '';
  var have = String(input).match(/\d+/g) || [], all = have.join(' '), nums = n.match(/\d+/g) || [];
  if (nums.some(function (x) { return have.indexOf(x) < 0 && all.indexOf(x) < 0; })) return '';          // a number that was not there
  var stop = { the: 1, and: 1, with: 1, for: 1, per: 1, set: 1 }, words = function (t) { return (lc_(t).match(/[a-z]{3,}/g) || []).filter(function (w) { return !stop[w]; }); };
  var inW = words(input), shared = words(n).some(function (w) { return inW.some(function (v) { return v.indexOf(w.slice(0, 4)) === 0 || w.indexOf(v.slice(0, 4)) === 0; }); });
  if (!shared && !(nums.length && nums.every(function (x) { return have.indexOf(x) >= 0; }))) return '';   // shares nothing with the part
  return n.replace(JF_BRANDS_, ' ').replace(/\s+/g, ' ').trim();
}
/* One question to Gemini: {name: {n, k}} for the names it answered in a way that passes the checks (jfAiOk_). */
function jfAiAsk_(need) {
  var r = geminiGenerate_({ contents: [{ parts: [{ text: JF_NAME_PROMPT_ + '\n\nINPUT:\n' + need.map(function (n, i) { return (i + 1) + '. ' + n; }).join('\n') }] }],
                            generationConfig: { temperature: 0, responseMimeType: 'application/json' } });
  var c = r && r.candidates && r.candidates[0], parts = (c && c.content && c.content.parts) || [];
  // v157 - every text part but a "thought" (a model may answer in more than one part), and only the JSON in it
  var txt = parts.filter(function (p) { return p && !p.thought && typeof p.text === 'string'; }).map(function (p) { return p.text; }).join('');
  var a = txt.indexOf('{'), b = txt.lastIndexOf('}'), arr = [], out = {};
  if (a >= 0 && b > a) arr = (JSON.parse(txt.slice(a, b + 1)) || {}).items || [];
  arr.forEach(function (x) {
    var i = Number(x && x.i) - 1, n = need[i]; if (!n || out[n]) return;
    var nm = jfAiOk_(n, x.n); if (!nm) return;
    out[n] = { n: nm, k: /^(part|misc|tool)$/.test(x.k) ? x.k : 'part' };
  });
  return out;
}
function jfAiNames_(names) {
  var out = {}, need = [], cache = null, keyOf = {};
  try { cache = CacheService.getScriptCache(); } catch (e) {}
  names.forEach(function (n) { keyOf[n] = 'jfnm_' + jfHash_(n); });
  var got = {}; try { if (cache && names.length) got = cache.getAll(names.map(function (n) { return keyOf[n]; })) || {}; } catch (e) {}
  names.forEach(function (n) { var v = got[keyOf[n]]; if (v) { try { out[n] = JSON.parse(v); return; } catch (e) {} } if (need.indexOf(n) < 0) need.push(n); });
  if (!need.length) return out;
  var ans = {}; try { ans = jfAiAsk_(need); } catch (e) {}
  // v157 - nothing back at all (R26172 on 28 Nov: the plain cleanup's words, a second try gave the AI's): once more
  if (!Object.keys(ans).length) { try { Utilities.sleep(800); } catch (e) {} try { ans = jfAiAsk_(need); } catch (e) {} }
  var put = {};
  Object.keys(ans).forEach(function (n) { out[n] = ans[n]; put[keyOf[n]] = JSON.stringify(ans[n]); });
  try { if (cache && Object.keys(put).length) cache.putAll(put, 21600); } catch (e) {}
  return out;
}

/* a part's kind on the invoice: "tool" (left off, Paul told), "misc" (into Misc.), or "part" */
function jfKind_(raw, names) {
  var ai = (names || {})[raw], nm = ai ? ai.n : jfCustName_(raw);
  if ((ai && ai.k === 'tool') || jfIsTool_(raw)) return 'tool';
  if (jfIsMisc_(raw) || jfIsMisc_(nm) || (ai && ai.k === 'misc' && !JF_NEVER_MISC_.test(nm))) return 'misc';
  return 'part';
}

/* ---------------- the materials line ---------------- */
var JF_NOUNS_ = ['box','breaker','receptacle','switch','connector','plate','cover','fixture','light','lamp','bulb','fitting','coupling','clamp',
  'fuse','plug','cord','bushing','locknut','elbow','body','ring','rod','panel','disconnect','timer','sensor','detector','alarm','fan','heater',
  'outlet','adapter','adaptor','bracket','hanger','cap','lug','terminal','block','relay','contactor','transformer','driver','ballast','tube',
  'pot','strip','channel','hub','nipple','reducer','gland','enclosure','socket','dimmer','thermostat','meter','base','post','pole','stake','tie'];
function jfPlural_(name) {
  var words = name.split(' ');
  for (var i = words.length - 1; i >= 0; i--) {
    var w = words[i], m = /^([A-Za-z]+)([^A-Za-z]*)$/.exec(w); if (!m) continue;
    var low = m[1].toLowerCase(); if (JF_NOUNS_.indexOf(low) < 0) continue;
    var pl = /(x|s|ch|sh)$/.test(low) ? m[1] + 'es' : /[^aeiou]y$/.test(low) ? m[1].slice(0, -1) + 'ies' : m[1] + 's';
    words[i] = pl + m[2]; return words.join(' ');
  }
  return name;
}
function jfIsMisc_(s) { return /\b(tape|wire ?nuts?|marrettes?|staples?|straps?|screws?|anchors?|sealant|silicone|cement|lube|lubricant|zip ?ties?|cable ties?|wire ties?|tie wraps?)\b/i.test(s); }
var JF_FITTING_ = /\b(box|boxes|fitting|connector|coupling|ring|bushing|locknut|clamp|elbow|gland|hub|nipple|reducer|bracket|hanger|strap|cover)s?\b/i;
function jfByLength_(uom, s) {
  var u = String(uom || '').trim();
  if (/^(m|ft|lf|feet|foot|metres?|meters?|rolls?|coils?|spools?)$/i.test(u)) return true;
  if (u) return false;                                              // counted (ea, pkg ...): the noun takes its plural
  return /\b(cable|wire|conduit|teck|nmd90|nmwu|acwu|emt|loomex|romex)\b/i.test(s) && !JF_FITTING_.test(s);
}
function jfRank_(s) {
  s = String(s || '').replace(/\b\d+-(wire|pole|gang|way|conductor|phase)\b/gi, ' ');   // "3-pole 4-wire receptacle" is a device, not wire
  if (/\b(panel|load ?cent(re|er)|breaker|disconnect|meter|main|service|transformer)\b/i.test(s)) return 0;
  if (/\b(box|boxes|fitting|connector|coupling|ring|bushing|locknut|clamp|elbow|gland|hub|nipple|reducer|bracket|hanger)s?\b/i.test(s)) return 2;   // a cable connector is a fitting
  if (/\b(cable|wire|conduit|teck|nmd90|nmwu|acwu|emt|pvc|loomex|romex)\b/i.test(s)) return 1;
  if (/\b(receptacle|switch|gfci|dimmer|plug|plate|cover|outlet|timer|thermostat)\b/i.test(s)) return 3;
  if (/\b(light|fixture|lamp|fan|heater|detector|alarm|pot|wafer|bulb)\b/i.test(s)) return 4;
  return 3;
}
/* The one Materials line's words: item names only, plural when more than one, no counts or lengths, the
 * shelf bits as "Misc." last, "electrical permit" before it. */
function jfSummary_(billed, hasPermit, names) {
  var seen = {}, out = [], misc = false;
  billed.forEach(function (it) {
    var raw = String(it.name || it.desc || ''), ai = (names || {})[raw];
    var nm = String(ai ? ai.n : jfCustName_(raw)).replace(/,/g, ' ').replace(/\s+/g, ' ').trim(); if (!nm) return;
    if (jfKind_(raw, names) === 'misc') { misc = true; return; }
    var r = jfRank_(nm);                                            // ranked on the singular: "breakers" is still panel gear
    if (Number(it.qty) > 1 && !jfByLength_(it.uom, nm)) nm = jfPlural_(nm);
    var low = nm.toLowerCase(); if (seen[low]) return; seen[low] = 1;
    out.push({ s: /^[A-Z][a-z]/.test(nm) ? nm.charAt(0).toLowerCase() + nm.slice(1) : nm, r: r, i: out.length });   // capital only at the start of the line
  });
  out.sort(function (a, b) { return a.r - b.r || a.i - b.i; });
  var parts = out.map(function (o) { return o.s; });
  if (hasPermit) parts.push('electrical permit');
  if (misc) parts.push('Misc.');
  var s = parts.join(', ');
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}
function jfMaterials_(items, permits, names) {
  var billed = items.filter(function (it) { return Number(it.qty) > 0; }), cost = 0, misc = 0;
  billed.forEach(function (it) { var c = (Number(it.unit) || 0) * Number(it.qty); cost += c; if (jfKind_(String(it.name || it.desc || ''), names) === 'misc') misc += c; });
  cost = jfR2_(cost);
  var permit = jfR2_(permits.reduce(function (a, p) { return a + (Number(p.cost) || 0); }, 0));
  var tier = moneyTier_(cost), price = billed.length ? jfR2_(cost * (1 + tier)) : 0;
  return { billed: billed, cost: cost, tier: tier, pct: Math.round(tier * 100), partsPrice: price, permit: permit,
           line: jfR2_(price + permit), desc: (billed.length || permits.length) ? jfSummary_(billed, permits.length > 0, names) : '',
           miscPct: cost > 0 ? Math.round(misc / cost * 100) : 0 };
}

/* ---------------- the labour lines ---------------- */
function jfRound_(h) { return Math.floor((Number(h) || 0) * 2 + 0.5 + 1e-9) / 2; }
function jfNotes_(list) {
  var seen = {}, out = [];
  list.forEach(function (n) {
    String(n || '').split(/\s*\|\s*/).forEach(function (seg) {          // the office adds its own notes after " | "
      // v156 - its warnings ("⚠ break ... never ended", "⚠ 15h shift - check for forgotten clock-out", "forgot clock-out -
      // fixed in app") and links are for the office, never the customer's invoice
      if (/^\s*\u26a0|forgot clock-?out|fixed in app|check for forgotten|was never ended|https?:\/\//i.test(seg)) return;
      seg.split(/[\n;]+/).forEach(function (t) {
        t = t.replace(/\b[RCI]\s?-?\d{5}\b/gi, '').replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '').trim();
        if (!t || seen[t.toLowerCase()]) return; seen[t.toLowerCase()] = 1; out.push(t);
      });
    });
  });
  var s = out.map(function (t) { return t.charAt(0).toUpperCase() + t.slice(1); }).join('. ');
  return s;
}
/* v168 - THE DAYS THE HOURS WERE WORKED (Paul, 7 Dec: "if the hours are only for one day, lets put the day on
 * the invoice lines as well"). The days of every closed PRO entry with hours on this job, oldest first. */
function jfWorkDays_(po, job) {
  var seen = {}, out = [];
  (jfHoursOnFile_(po, job).entries || []).forEach(function (e) {
    if (e.open || !(Number(e.hours) > 0) || JF_.NOT_PRO[lc_(e.company)]) return;
    var d = String(e.date || '').slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && !seen[d]) { seen[d] = 1; out.push(d); }
  });
  return out.sort();
}
/* v169 - THE OFFICE FINISHES WHAT THE BUILDS LEAVE (Paul, 7 Dec 2026):
 *  - "when we build a final draft, can we make sure we edit the date as well to go on the invoice date so that the net30 is
 *    more accurate for when we sent the invoice"
 *  - "if the hours are only for one day, lets put the day on the invoice lines as well"
 *  - "lets also stop putting memo on the customer box that could accidentally be sent"
 * Claude's two invoice routines are Paul's to edit, so the office does these itself, through its own QuickBooks connection,
 * the moment each draft reports in. It never touches an amount, a line's wording, the markup, an invoice that has been sent
 * or has a payment on it, or words Paul typed for the customer. Never throws: what it could not do is said in plain words. */
function jfOursOnly_(cm, po) {      // the customer message holds nothing but our job line and/or the draft warning
  var t = String(cm || '');
  if (!t.trim()) return false;
  var rest = t.split(/\r?\n/).filter(function (l) { return !jfJobRe_(po).test(l); }).join('\n')
              .replace(/initial\s+draft(\s*-\s*not\s+for\s+sending)?/ig, '').replace(/[\s\-–—.:]+/g, '');
  return !rest;
}
function jfPolish_(po, job, no, stage) {
  var out = { did: [], issue: '', inv: null };
  no = String(no || '').replace(/[^0-9A-Za-z-]/g, '');
  if (!no || !po) return out;
  var inv = null;
  try { var got = qboQuery_("select * from Invoice where DocNumber = '" + no + "'").Invoice || [];
        if (got.length !== 1) { out.issue = got.length ? 'two invoices are numbered ' + no : ''; return out; } inv = got[0]; }
  catch (e) { out.issue = 'QuickBooks could not be reached to finish it (' + String(e && e.message || e).slice(0, 120) + ')'; return out; }
  var pn = String(inv.PrivateNote || ''), cm = String((inv.CustomerMemo && inv.CustomerMemo.value) || '');
  var total = jfR2_(inv.TotalAmt), bal = inv.Balance == null ? total : jfR2_(inv.Balance);
  if (String(inv.EmailStatus || 'NotSet') === 'EmailSent' || bal < total - 0.005) return out;   // the customer has it, or has paid: as it is
  var initial = /initial draft/i.test(pn);
  if ((stage === 'final') === initial) return out;                                             // not the draft this was asked about
  var body = { Id: String(inv.Id), SyncToken: String(inv.SyncToken == null ? '0' : inv.SyncToken), sparse: true }, n0 = 3, tz = Session.getScriptTimeZone() || 'America/Edmonton';
  var ours = jfOursOnly_(cm, po);
  if (stage === 'initial') {
    // the job line moves from the customer message to the private memo, which still says INITIAL DRAFT
    if (!ours) return out;
    if (!jfJobRe_(po).test(pn)) body.PrivateNote = ('Job ' + po + ' - ' + pn).slice(0, 4000);
    body.CustomerMemo = { value: '' };
  } else {
    if (!jfJobRe_(po).test(pn) && !jfPoRe_(po).test(pn + ' ' + cm)) { out.issue = 'invoice #' + no + ' does not name job ' + po + ', so its date was left alone'; return out; }
    var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
    var tv = String((inv.SalesTermRef && inv.SalesTermRef.value) || ''), term = JF_.TERMS[tv] != null ? tv : JF_.TERM_DEFAULT, due = jfAddDays_(today, JF_.TERMS[term]);
    if (String(inv.TxnDate || '') !== today || String(inv.DueDate || '') !== due) { body.TxnDate = today; body.SalesTermRef = { value: term }; body.DueDate = due; }
    var wd = []; try { wd = jfWorkDays_(po, job); } catch (eW) {}
    var all = inv.Line || [], items = all.filter(function (l) { return l.DetailType === 'SalesItemLineDetail'; });
    var odd = all.filter(function (l) { return l.DetailType !== 'SalesItemLineDetail' && l.DetailType !== 'SubTotalLineDetail'; });
    if (wd.length === 1 && items.length && !odd.length && items.some(function (l) { return String((l.SalesItemLineDetail || {}).ServiceDate || '') !== wd[0]; })) {
      body.Line = items.map(function (l) {
        var c = JSON.parse(JSON.stringify(l)); delete c.LineNum; delete c.CustomExtensions;
        if (c.SalesItemLineDetail) { delete c.SalesItemLineDetail.ItemAccountRef; c.SalesItemLineDetail.ServiceDate = wd[0]; }
        return c; });
    }
    if (ours) body.CustomerMemo = { value: '' };
  }
  if (Object.keys(body).length <= n0) return out;
  var back = null;
  try { back = (qboApi_('post', 'invoice', body) || {}).Invoice || null; }
  catch (e) { out.issue = 'QuickBooks did not take the change (' + String(e && e.message || e).slice(0, 160) + ')'; return out; }
  if (!back) { out.issue = 'QuickBooks did not answer the change'; return out; }
  out.inv = back;
  var fmt = function (d) { var a = String(d).split('-').map(Number); return Utilities.formatDate(new Date(a[0], a[1] - 1, a[2], 12), tz, 'MMM d'); };
  if (body.TxnDate) out.did.push('dated ' + fmt(back.TxnDate || body.TxnDate) + ', due ' + fmt(back.DueDate || body.DueDate));
  if (body.Line) out.did.push('lines dated ' + fmt(body.Line[0].SalesItemLineDetail.ServiceDate) + ', the day the work was done');
  if (body.CustomerMemo) out.did.push(String((back.CustomerMemo && back.CustomerMemo.value) || '').trim() ? '' : 'the job line taken out of the customer message');
  out.did = out.did.filter(String);
  if (Math.abs(jfR2_(back.TotalAmt) - total) > 0.005) out.issue = 'its total moved from $' + total.toFixed(2) + ' to $' + jfR2_(back.TotalAmt).toFixed(2) + ' - check it in QuickBooks';
  if (body.CustomerMemo && String((back.CustomerMemo && back.CustomerMemo.value) || '').trim()) out.issue = (out.issue ? out.issue + '; ' : '') + 'QuickBooks kept the customer message';
  try { qbInvoicesPost_({ email: 'system' }, { invoices: [back], by: 'Office tidy-up' }); } catch (eQ) {}
  try { log_({ email: 'system' }, 'invoiceTidy', job, po, 'invoice #' + no + ' (' + stage + '): ' + (out.did.join('; ') || 'nothing') + (out.issue ? ' - ' + out.issue : '')); } catch (eL) {}
  return out;
}
function jfHours_(po, job) {
  var sys = jfSys_(), hf = jfHoursOnFile_(po, job), emps = {}, rates = {};
  listEmployees_(sys).employees.forEach(function (e) { emps[lc_(e.email)] = e; rates[lc_(e.email)] = Number(e.permissions && e.permissions.chargeRate) || 0; });
  var people = {}, order = [], said = [];
  (hf.entries || []).slice().reverse().forEach(function (e) {           // oldest first, for the description
    if (e.open) return;
    if (JF_.NOT_PRO[lc_(e.company)]) return;
    var em = lc_(e.email), p = people[em];
    if (!p) { var emp = emps[em] || {}; p = people[em] = { email: em, name: emp.name || e.name || em, rate: Number(emp.permissions && emp.permissions.chargeRate) || 0,
                                                            raw: 0, pending: 0, notes: [], shifts: [] }; order.push(em); }
    p.raw += Number(e.hours) || 0; if (e.status === 'pending') p.pending += Number(e.hours) || 0;
    p.shifts.push({ id: e.id, date: e.date, in: e.in, out: e.out, hours: Number(e.hours) || 0, status: e.status, breakHrs: e.breakHrs || 0,
                    notes: e.notes || '', company: e.company || '', jobSite: e.jobSite || '', po: e.po || '' });
    if (e.notes) { p.notes.push(e.notes); said.push({ em: em, n: e.notes }); }
  });
  var j = { hours: 0, notes: [], names: [] }, a = { hours: 0, notes: [], names: [] }, unknown = [], pending = 0, ppl = [], billed = {};
  order.forEach(function (em) {
    var p = people[em]; p.rounded = jfRound_(p.raw); pending += p.pending;
    ppl.push({ name: p.name, email: p.email, raw: jfR2_(p.raw), rounded: p.rounded, pending: jfR2_(p.pending), rate: p.rate, shifts: p.shifts });
    if (!(p.rounded > 0)) return;
    var t = p.rate === JF_.RATE_J ? j : p.rate === JF_.RATE_A ? a : null;
    if (!t) { unknown.push(p.name + (p.rate ? ' ($' + p.rate + '/h)' : ' (no charged rate)')); return; }
    t.hours += p.rounded; t.notes = t.notes.concat(p.notes); t.names.push(p.name); billed[em] = 1;
  });
  // The customer reads ONE description of the work: what everyone billed wrote, oldest first. The journeyman
  // line carries it when he wrote something himself; when only the apprentice did, the journeyman line is left
  // blank and the apprentice line carries the words ("say so, so Paul can choose the wording for both").
  // v155 - each role is billed the hours on its own record: no raising the journeyman to the apprentice.
  var shared = jfNotes_(said.filter(function (x) { return billed[x.em]; }).map(function (x) { return x.n; }));
  var jDesc = jfNotes_(j.notes) ? shared : '';
  var lines = [];
  if (j.hours > 0) lines.push({ role: 'journeyman', item: JF_.ITEM_J, rate: JF_.RATE_J, qty: j.hours, desc: jDesc });
  if (a.hours > 0) lines.push({ role: 'apprentice', item: JF_.ITEM_A, rate: JF_.RATE_A, qty: a.hours, desc: jDesc || shared });
  // v168 - one day of work: that day goes on the invoice's lines (ServiceDate)
  var dset = {}; order.forEach(function (em) { if (billed[em]) people[em].shifts.forEach(function (sh) { var d = String(sh.date || '').slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && sh.hours > 0) dset[d] = 1; }); });
  var days = Object.keys(dset).sort();
  return { lines: lines, open: hf.open || [], pending: jfR2_(pending), people: ppl, unknown: unknown, rates: rates,
           bare: j.hours > 0 && a.hours > 0 && !jDesc && !!shared, days: days, oneDay: days.length === 1 ? days[0] : '' };
}

/* ---------------- the customer in QuickBooks ---------------- */
function jfNorm_(s) { return lc_(s).replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(ltd|inc|corp|co|the|limited|incorporated)\b/g, ' ').replace(/\s+/g, ' ').trim(); }
function jfCustomers_() {
  var c = null; try { c = CacheService.getScriptCache().get('jfCust'); } catch (e) {}
  if (c) { try { return JSON.parse(c); } catch (e) {} }
  var list = [], start = 1;
  for (var page = 0; page < 5; page++) {
    var r = qboQuery_('select Id, DisplayName, CompanyName, PrimaryEmailAddr, PrimaryPhone, Active, Balance, SalesTermRef from Customer startposition ' + start + ' maxresults 1000');
    var got = r.Customer || [];
    got.forEach(function (x) { list.push({ id: String(x.Id), name: String(x.DisplayName || ''), company: String(x.CompanyName || ''),
      email: String((x.PrimaryEmailAddr && x.PrimaryEmailAddr.Address) || ''), phone: String((x.PrimaryPhone && x.PrimaryPhone.FreeFormNumber) || ''),
      active: x.Active !== false, balance: Number(x.Balance) || 0, terms: String((x.SalesTermRef && x.SalesTermRef.value) || '') }); });
    if (got.length < 1000) break; start += 1000;
  }
  try { CacheService.getScriptCache().put('jfCust', JSON.stringify(list), 300); } catch (e) {}
  return list;
}
/* v157 - Paul's typed answer picks a customer only by a whole name: one of this job's own candidates (named in the
 * answer, or the only one sharing a name word with it), or a customer whose whole name is the answer or sits in it as
 * whole words. "Byron" on Lana Wagstaff's job is Byron Brent; "60-space" is never "Spa", "relevant" never "Eva". */
var JF_ANS_STOP_ = { bill: 1, billed: 1, invoice: 1, the: 1, and: 1, for: 1, use: 1, pick: 1, customer: 1, owner: 1, please: 1, same: 1, job: 1,
  send: 1, one: 1, this: 1, that: 1, him: 1, her: 1, them: 1, his: 1, their: 1, name: 1, under: 1, account: 1, should: 1, goes: 1, with: 1,
  not: 1, but: 1, also: 1, put: 1, its: 1, it: 1 };
/* v159 - WHAT THE ANSWER SAYS YES TO (audit 3: "Mary Jones, not Mary Jones Farms" billed Mary Jones Farms). The answer
 * is read in clauses (split at commas, full stops, " - " and "but"); in a clause, everything from "not", "no", "never",
 * "n't", "except", "without", "instead of", "rather than" or "other than" on is what it says no to. A name counts only
 * where it stands in a "yes" part. */
var JF_NEG_ = { not: 1, no: 1, never: 1, except: 1, without: 1, nor: 1 };
function jfAnsToks_(a) {
  var toks = [];
  String(a || '').split(/[,;.!?\n]+|\s[-–—]\s|\bbut\b/i).forEach(function (cl) {
    var t = jfNorm_(cl).split(' ').filter(Boolean), neg = false;
    for (var i = 0; i < t.length; i++) {
      if (!neg && (JF_NEG_[t[i]] || (t[i] === 't' && /^(don|doesn|didn|isn|wasn|weren|aren|won|can|shouldn|wouldn|couldn|haven|hasn)$/.test(t[i - 1] || ''))
          || ((t[i] === 'instead' || t[i] === 'rather' || t[i] === 'other') && /^(of|than)$/.test(t[i + 1] || '')))) neg = true;
      toks.push({ w: t[i], neg: neg });
    }
    toks.push({ w: '|', neg: false });                               // names never run across a clause
  });
  return toks;
}
/* where a normalized name stands in the answer: [start, end) of each place, and whether every word there is a "yes" */
function jfAnsOcc_(toks, n) {
  var nt = String(n || '').split(' ').filter(Boolean), out = [];
  if (!nt.length) return out;
  for (var i = 0; i + nt.length <= toks.length; i++) {
    var ok = true, neg = false;
    for (var j = 0; j < nt.length; j++) { if (toks[i + j].w !== nt[j]) { ok = false; break; } if (toks[i + j].neg) neg = true; }
    if (ok) out.push({ s: i, e: i + nt.length, yes: !neg });
  }
  return out;
}
function jfAnswerPick_(answer, all, byId, cands) {
  var a = String(answer || '').trim(); if (!a) return null;
  if (byId[a]) return byId[a];                                       // a pick by id (the buttons on Today)
  var nA = jfNorm_(a); if (!nA) return null;
  var toks = jfAnsToks_(a), yesOf = function (name) { return jfAnsOcc_(toks, jfNorm_(name)).filter(function (o) { return o.yes; }); };
  var has = function (name) { var n = jfNorm_(name); return n && yesOf(name).length ? n.length : 0; };
  var longest = function (list, min) {                               // the longest whole name in a "yes" part; a tie is no answer
    var best = null, len = 0, tie = false;
    list.forEach(function (c) { var l = Math.max(has(c.name), has(c.company)); if (l < (min || 1)) return;
      if (l > len) { best = c; len = l; tie = false; } else if (l === len && best && best.id !== c.id) tie = true; });
    return tie ? null : best;
  };
  var inCand = longest(cands);                                       // 1. one of this job's candidates, named in full -
  if (inCand) {                                                      //    v158: unless a longer whole name in the answer holds it
    var inName = has(inCand.name) >= has(inCand.company) ? inCand.name : inCand.company, nIn = jfNorm_(inName), longer = longest(all, nIn.length + 1);
    if (longer && longer.id !== inCand.id && (' ' + jfNorm_(longer.name) + ' ' + jfNorm_(longer.company) + ' ').indexOf(' ' + nIn + ' ') >= 0) {
      // v159 - only when every place the shorter name stands is inside the longer one ("Bill Mary Jones Farms"), never when
      // it also stands on its own ("Mary Jones, not Mary Jones Farms" and "Johan, not Johan Lombard" are Mary Jones and Johan)
      var big = yesOf(longer.name).concat(yesOf(longer.company));
      var alone = yesOf(inName).some(function (o) { return !big.some(function (b) { return b.s <= o.s && o.e <= b.e; }); });
      if (!alone) return longer;
    }
    return inCand;
  }
  var words = toks.filter(function (t) { return !t.neg && t.w !== '|' && t.w.length >= 3 && !JF_ANS_STOP_[t.w]; }).map(function (t) { return t.w; });
  var cw = function (c) { return (jfNorm_(c.name) + ' ' + jfNorm_(c.company)).split(' '); };
  if (words.length) {                                                // 2. the one candidate holding every word of it ("Byron", "Lana")
    var all1 = cands.filter(function (c) { var w = cw(c); return words.every(function (x) { return w.indexOf(x) >= 0; }); });
    if (all1.length === 1) return all1[0];
  }
  var exact = all.filter(function (c) { return jfNorm_(c.name) === nA; });
  if (exact.length === 1) return exact[0];                           // 3. a customer's whole name, exactly
  if (words.length) {                                                // 4. the one candidate sharing a word with it ("byron pays")
    var hits = cands.filter(function (c) { var w = cw(c); return words.some(function (x) { return w.indexOf(x) >= 0; }); });
    if (hits.length === 1) return hits[0];
  }
  return longest(all, 5);                                            // 5. any customer's whole name in it (5 letters or more)
}
/* {id, name, email} for the bill-to, or {ask, choices} when Paul has to pick, or {create: true}. */
function jfCustomer_(J, answer, opt) {
  opt = opt || {};
  var all = jfCustomers_().filter(function (c) { return c.active && !JF_.NEVER[c.id]; }), byId = {};
  all.forEach(function (c) { byId[c.id] = c; });
  var paren = /\(([^)]*)\)/.exec(J.company + ' ' + J.contact), billName = '';
  if (paren && /invoice to|bill to/i.test(paren[1])) billName = (J.company.indexOf(paren[0]) >= 0 ? J.company : J.contact).replace(paren[0], '').trim();
  // v157 - a note in brackets on the PO Log ("Byron Brent (owner)", "Felix Gomes (job contact Siya Gomes)") is not the name
  var bare = function (s) { return String(s || '').replace(/\s*\([^)]*\)\s*/g, ' ').trim(); };
  var nContact = jfNorm_(bare(J.contact)), nCompany = jfNorm_(bare(J.company)), em = lc_(J.email), cand = {}, add = function (c) { cand[c.id] = c; };
  all.forEach(function (c) {
    var nn = jfNorm_(c.name), nc = jfNorm_(c.company);
    if (nContact && (nn === nContact)) add(c);
    if (nCompany && (nn === nCompany || nc === nCompany)) add(c);
    if (em && lc_(c.email) === em) add(c);
  });
  var bn = billName ? all.filter(function (c) { return jfNorm_(c.name) === jfNorm_(billName); }) : [], al = null;
  for (var i = 0; i < JF_.ALIAS.length; i++) if (JF_.ALIAS[i][0].test(J.company + ' ' + J.job) && byId[JF_.ALIAS[i][1]]) { al = byId[JF_.ALIAS[i][1]]; break; }
  var list = Object.keys(cand).map(function (k) { return cand[k]; });
  var choiceOf = function (c) { return { id: c.id, name: c.name + (c.company && c.company !== c.name ? ' (' + c.company + ')' : '') }; };
  if (answer) {                                                      // Paul picked one (Today, or the earlier build's answer box)
    // v159 - only Paul's own tap makes a NEW customer (audit 3: a kept answer "New: <name>" did it on the crew's tap)
    var a = String(answer).trim(), mNew = opt.typed ? /^new:\s*(.+)$/i.exec(a) : null;
    // v158 - "Make it a new customer" on Today: the name Paul typed (the one customer with exactly that name, if one has it)
    if (mNew) {
      var nm = mNew[1].replace(/\s+/g, ' ').trim().slice(0, 100), same = all.filter(function (c) { return jfNorm_(c.name) === jfNorm_(nm); });
      if (same.length === 1) return Object.assign({}, same[0], { byAnswer: true });
      if (nm) return { create: true, name: nm };
    }
    var ansList = list.slice(); bn.concat(al ? [al] : []).forEach(function (c) { if (!cand[c.id]) ansList.push(c); });
    var picked = jfAnswerPick_(a, all, byId, ansList);
    if (picked) return Object.assign({}, picked, { byAnswer: true });
    // v158 - a name Paul typed that no customer has (audit 2: the same question came back and said nothing): said so,
    // with the job's own candidates and the name itself as a new customer
    if (opt.typed && !byId[a]) {
      var nmT = a.replace(/\s+/g, ' ').slice(0, 100), ch = list.slice(0, 3).map(choiceOf);
      ch.push({ id: 'new:' + nmT, name: 'Make "' + nmT + '" a new customer' });
      return { ask: 'Which QuickBooks customer should this invoice go to?', choices: ch, notFound: nmT };
    }
  }
  if (bn.length === 1) return bn[0];
  if (al) return al;
  var askAll = JF_.ASK.some(function (re) { return re.test(J.company + ' ' + J.contact) || list.some(function (c) { return re.test(c.name + ' ' + c.company); }); });
  if (list.length === 1 && !askAll) return list[0];
  if (!list.length && !askAll) return { create: true };
  var choices = list.slice(0, 4).map(choiceOf);
  if (!choices.length) choices = all.filter(function (c) { return JF_.ASK.some(function (re) { return re.test(c.name + ' ' + c.company) && (re.test(J.company + ' ' + J.contact)); }); })
    .slice(0, 4).map(function (c) { return { id: c.id, name: c.name }; });
  return { ask: 'Which QuickBooks customer should this invoice go to?', choices: choices };
}

function jfCreateCustomer_(J, nameIn) {
  // v158 - nameIn: the name Paul typed on Today ("Make it a new customer"); else the PO Log's
  var name = String(nameIn || J.contact || J.company || J.job).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  var body = { DisplayName: name.slice(0, 100), Notes: 'Created from PO ' + J.po + ' by the timesheet app (invoice on the spot)' + (nameIn ? ', named by Paul' : '') + '.' };
  if (!nameIn && J.company && jfNorm_(J.company) !== jfNorm_(name)) body.CompanyName = J.company.replace(/\s*\([^)]*\)\s*/g, ' ').trim().slice(0, 100);
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(J.email)) body.PrimaryEmailAddr = { Address: J.email };
  if (J.phone) body.PrimaryPhone = { FreeFormNumber: J.phone.slice(0, 30) };
  if (J.address) body.BillAddr = { Line1: J.address.slice(0, 500) };
  var r; try { r = qboApi_('post', 'customer', body); } finally { try { CacheService.getScriptCache().remove('jfCust'); } catch (e) {} }
  var c = r && r.Customer; if (!c || !c.Id) throw new Error('QuickBooks did not return the new customer.');
  return { id: String(c.Id), name: String(c.DisplayName || name), email: J.email, created: true };
}

/* ---------------- the invoice number ---------------- */
/* v157 - is the invoice that holds the job's number THIS job's? Yes when its memo names the job, or (nothing saying
 * otherwise) it is the same customer's. No when its memo names another job, when another job on the PO Log carries that
 * number, or when it is another customer's. (v152 also said yes for any word the names shared: an invoice of Chris
 * Johnson's would have stopped a job for a new "Chris Baker" as "already invoiced".) */
function jfWhose_(inv, J, custId, claimed) {
  var memo = String((inv.CustomerMemo && inv.CustomerMemo.value) || '') + ' ' + String(inv.PrivateNote || ''), me = poKeyV_(J.po), doc = String(inv.DocNumber || '').trim();
  if (me && jfPoRe_(J.po).test(memo)) return { mine: true };
  var other = /(^|[^A-Za-z0-9])([RCIM])\s?-?(\d{5,})(?![0-9])/i.exec(memo);
  if (other && poKeyV_(other[2] + other[3]) !== me) return { mine: false, why: 'invoice ' + doc + ' is for job ' + other[2].toUpperCase() + other[3] };
  var by = (claimed || {})[doc]; if (by && by !== me) return { mine: false, why: 'invoice ' + doc + ' is job ' + by + '\'s on the PO Log' };
  if (custId && inv.CustomerRef && String(inv.CustomerRef.value) === String(custId)) return { mine: true };
  return { mine: false, why: 'invoice ' + doc + ' belongs to another customer' };
}
function jfSameJob_(inv, J, custId) { return jfWhose_(inv, J, custId, jfLog_().claimed).mine; }

function jfNumber_(J, custId) {
  var want = String(J.po || '').replace(/\D/g, '').slice(-3), why = '';
  // Every invoice is read once - v158: always, not only when the number is taken (audit 2: with the job's own number
  // free, an invoice already made for it under another number - by hand, a milestone, an earlier tap whose answer never
  // came back - was never looked for, and a second one was built). Its memo or note naming the job is the evidence.
  // v159 - the evidence is a memo that STARTS with the job ("Job R26213 - ..."), as every builder writes it. A memo that
  // only mentions the job somewhere (audit 3: Paul's answer "same as his other job R26220", quoted in #213's memo, made
  // R26220 read "already invoiced #213" and wrote 213 on its PO Log row) is only a question for Paul (weak) - nothing written.
  var max = 0, start = 1, re = J.po ? jfPoRe_(J.po) : null, reJob = J.po ? jfJobRe_(J.po) : null, earlier = null, weak = null, hit = [];
  for (var page = 0; page < 10; page++) {
    var got = (qboQuery_('select Id, DocNumber, CustomerRef, TxnDate, CustomerMemo, PrivateNote from Invoice startposition ' + start + ' maxresults 1000').Invoice || []);
    got.forEach(function (i) {
      var d = String(i.DocNumber || '').trim(), cm = String((i.CustomerMemo && i.CustomerMemo.value) || ''), pn = String(i.PrivateNote || '');
      if (/^\d{3}$/.test(d) && Number(d) > max) max = Number(d);     // ordinary numbers only: one old "2301" made it 2302
      if (reJob && !earlier && (reJob.test(cm) || reJob.test(pn))) earlier = i;
      else if (re && !weak && re.test(cm + ' ' + pn)) weak = i;
      if (want && d === want) hit.push(i);
    });
    if (got.length < 1000) break; start += 1000;
  }
  if (earlier) return { existing: earlier };
  if (want && !hit.length) return { doc: want, weak: weak };
  // The number is taken. Whose it is, and where a moved one goes, need the PO Log: not read, no guess (v158).
  var LOG = jfLog_();
  if (LOG.err) return { fail: 'The PO Log could not be read just now, so the next free invoice number could not be worked out. Try again in a minute.' };
  for (var h = 0; h < hit.length; h++) { var w = jfWhose_(hit[h], J, custId, LOG.claimed); if (w.mine) return { existing: hit[h] }; if (!why) why = w.why; }
  // past the highest invoice AND the highest job on the PO Log, so a waiting job's own number is never taken (and a new
  // job's number skips it - Code.gs poSeqFree_, v158)
  var n = Math.max(max, LOG.maxSeq) + 1;
  return { doc: n < 1000 ? ('00' + n).slice(-3) : String(n), drifted: want, why: want ? (why || 'invoice ' + want + ' is taken') : 'the job number has no digits', weak: weak };
}


/* ---------------- what the crew see ---------------- */
function jfCrew_(r) {
  var o = { po: r.po, jobSite: r.jobSite, customer: r.customer || '' };
  // v158 - the crew never got the phone or the email: they only showed the total. v159 (Paul, 30 Nov: "the crew can show or
  // text/email the customer the breakdown (labor and combined materials with Mark up) final invoice to justify the total. As
  // long as the office gets a copy too") - the breakdown (bill: the invoice's own lines, never a cost or the markup), the
  // customer's phone and email to send it to, and what was sent already. forPaul, so the phone can say it was sent to Paul.
  ['built', 'already', 'stopped', 'busy', 'off', 'open', 'inv', 'total', 'reason', 'pay', 'at', 'by', 'balance', 'paid', 'voided', 'changed',
   'forPaul', 'paulOnly', 'retry', 'bill', 'phone', 'email', 'sent', 'gone',
   'checkedAt', 'unchecked'].forEach(function (k) { if (r[k] !== undefined) o[k] = r[k]; });   // v162 - when QuickBooks was read, and that it could not be (audit 5)
  if (r.crewReason) o.reason = r.crewReason;                        // a rate or an office error stays with Paul
  return o;
}
/* v159 - what this person gets back: Paul all of it, the crew jfCrew_; for a built invoice both get the breakdown as a text
 * and as an email (msg), signed by them, and the office's address for the email's copy. */
function jfView_(user, r) {
  if (!r) return r;
  var o = user.role === 'admin' ? Object.assign({}, r) : jfCrew_(r);
  if (o.built && !o.voided && o.bill) { try { o.msg = jfMsg_(o, user.name || user.email); } catch (e) {} o.officeCopy = JF_.OFFICE_COPY; }
  return o;
}
/* v159 - THE BREAKDOWN THE CUSTOMER MAY SEE: the invoice's own lines as QuickBooks has them - each labour line (hours x rate),
 * the ONE Materials line (the markup already in it, never shown apart), anything Paul added in his check, the subtotal, GST
 * and total. Never a cost, the markup, a supplier or a part's price. */
function jfBill_(inv) {
  if (!inv || !Array.isArray(inv.Line)) return null;
  var names = {}; names[JF_.ITEM_J] = 'Journeyman'; names[JF_.ITEM_A] = 'Apprentice'; names[JF_.ITEM_MAT] = 'Materials';
  var lines = [];
  inv.Line.forEach(function (l) {
    if (!l || l.DetailType === 'SubTotalLineDetail' || l.Amount == null || l.Amount === '') return;
    var d = l.SalesItemLineDetail || null, amt = jfR2_(l.Amount);
    if (l.DetailType === 'SalesItemLineDetail' && d) {
      var id = String((d.ItemRef && d.ItemRef.value) || ''), lab = id === JF_.ITEM_J || id === JF_.ITEM_A;
      var nm = names[id] || String((d.ItemRef && d.ItemRef.name) || 'Other').split(':').pop().trim() || 'Other';
      lines.push({ name: nm, labour: lab, qty: Number(d.Qty) || 0, rate: jfR2_(d.UnitPrice), amount: amt, desc: String(l.Description || '').trim().slice(0, 600) });
    } else if (l.DetailType === 'DiscountLineDetail') lines.push({ name: 'Discount', labour: false, qty: 1, rate: -Math.abs(amt), amount: -Math.abs(amt), desc: '' });
    else lines.push({ name: 'Other', labour: false, qty: 1, rate: amt, amount: amt, desc: String(l.Description || '').trim().slice(0, 600) });
  });
  var total = jfR2_(inv.TotalAmt), gst = jfR2_(inv.TxnTaxDetail && inv.TxnTaxDetail.TotalTax);
  return { lines: lines, sub: jfR2_(total - gst), gst: gst, total: total };
}
function jfShort_(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 3).replace(/\s+\S*$/, '') + '...' : s; }   // plain characters: a text message
function jfMoney_(n) { var v = Math.round((Number(n) || 0) * 100) / 100; return (v < 0 ? '-$' : '$') + Math.abs(v).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
/* v159 - the breakdown as a text and as an email: the lines, the totals, how to pay (what is still owing), and that the office
 * checks it and sends the invoice. Plain characters only (a text message). */
function jfMsg_(r, signer) {
  var b = r.bill || { lines: [] }, $ = jfMoney_, co = 'PRO Electrical Services', inv = String(r.inv || ''), pay = r.pay || {};
  var total = Number(b.total != null ? b.total : r.total) || 0, bal = Number(r.balance);
  var owe = (r.balance != null && isFinite(bal) && bal >= 0 && bal < total - 0.005) ? bal : total, paid = !!r.paid;
  var head = function (l) { return l.labour ? l.name + ' ' + jfQ_(l.qty) + ' h x ' + $(l.rate) : (Math.abs((Number(l.qty) || 1) - 1) > 1e-6 ? l.name + ' ' + jfQ_(l.qty) + ' x ' + $(l.rate) : l.name); };
  var after = 'The office checks it and sends you the invoice.';
  var payS = paid ? 'It is paid. Thank you!' : 'To pay now: e-transfer ' + $(owe) + ' to ' + pay.etransfer + ' with "invoice ' + inv + '" as the message'
    + (pay.card ? ', or by card at ' + pay.card + ' (enter invoice ' + inv + ' and ' + $(owe) + ')' : '') + '.';
  // a line's words once: not again on the next line when it has the same words (both labour lines carry the one description)
  var words = function (l, i) { var pv = i > 0 ? (b.lines || [])[i - 1] : null; return l.desc && !(pv && pv.desc === l.desc) ? l.desc : ''; };
  var sms = [co + ' - invoice #' + inv + (r.po ? ', job ' + r.po : '')]
    .concat((b.lines || []).map(function (l, i) { var w = words(l, i); return head(l) + ': ' + $(l.amount) + (w ? ' (' + jfShort_(w, 160) + ')' : ''); }))
    .concat(['Subtotal ' + $(b.sub) + ' + GST ' + $(b.gst) + ' = ' + $(total) + (paid ? '' : owe < total - 0.005 ? ' (still owing ' + $(owe) + ')' : ''), payS, after]).join('\n');
  var email = ['Hello' + (r.customer ? ' ' + r.customer : '') + ',', '', 'Here is the breakdown of invoice #' + inv + (r.po ? ' for job ' + r.po : '') + '.', '']
    .concat((b.lines || []).map(function (l, i) { var w = words(l, i); return head(l) + ': ' + $(l.amount) + (w ? '\n    ' + w : ''); }))
    .concat(['', 'Subtotal: ' + $(b.sub), 'GST: ' + $(b.gst), 'Total: ' + $(total) + (!paid && owe < total - 0.005 ? ' (still owing ' + $(owe) + ')' : ''), '',
      paid ? 'It is paid. Thank you!' : 'To pay now:\n- e-transfer ' + $(owe) + ' to ' + pay.etransfer + ', with "invoice ' + inv + '" as the message'
        + (pay.card ? '\n- or by card: ' + pay.card + ' (enter invoice ' + inv + ' and ' + $(owe) + ')' : ''),
      '', after, '', 'Thank you,', (signer ? signer + '\n' : '') + co]).join('\n');
  // v160 - the words that go WITH the picture of the breakdown (Paul, 30 Nov: "instead of the text, can we use like a picture
  // style ... and maybe a link for helcim if they're paying through it"): the card link first, since a picture cannot be tapped
  var share = paid ? co + ' - invoice #' + inv + ': ' + $(total) + ', GST included. It is paid. Thank you!'
    : [co + ' - invoice #' + inv + ': ' + $(owe) + (owe < total - 0.005 ? ' still owing' : ', GST included') + '.',
       pay.card ? 'Pay by card here: ' + pay.card + ' (enter invoice ' + inv + ' and ' + $(owe) + ')' : '',
       (pay.card ? 'Or e-transfer to ' : 'E-transfer to ') + pay.etransfer + ' with "invoice ' + inv + '" as the message.',
       after].filter(Boolean).join('\n');
  return { sms: sms, subject: 'Invoice #' + inv + ' from ' + co + ' - ' + $(total), email: email, share: share, shareTitle: 'Invoice #' + inv + ' from ' + co };
}
/* v163 - "not yours": the one answer that makes a phone forget its copy of the invoice (audit 6: a Google Sheets error, Google's
 * "server error" and the update notice made it forget too). The office sends the code with the error. */
function jfNotYours_() { var e = new Error('Only the crew on this job, or Paul, can finish it.'); e.code = 'denied'; return e; }
function jfMayFinish_(user, po, job) {
  if (user.role === 'admin') return true;
  try { return (jfHoursOnFile_(po, job).entries || []).some(function (e) { return lc_(e.email) === lc_(user.email); }); } catch (e) { return false; }
}

/* action "jobFinishList": the job's parts as the crew may see them, and whether the invoice can be built now. */
function jobFinishList_(user, p) {
  JF_HF_ = {}; JF_LOG_ = null;
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  if (!po && !job) throw new Error('No job given.');
  // v161 - AN INVOICE BUILT ALREADY OPENS AT ONCE (audit 4: opening it again first gathered the parts and the hours, which
  // that screen never shows - about 20 seconds with the customer waiting). Paul, or anyone with hours on the job when it was
  // built (kept with it), sees it straight away; anyone else gets the usual check. Gone from QuickBooks: the usual way below.
  var kept = jfDoneGet_(po, job);
  if (kept && kept.built) {
    var mineK = user.role === 'admin' || (Array.isArray(kept.crew) && kept.crew.indexOf(lc_(user.email)) >= 0) || jfMayFinish_(user, po, job);
    if (!mineK) throw jfNotYours_();
    var outK = { po: po, jobSite: job || kept.jobSite, customer: kept.customer || job || kept.jobSite, on: jfOn_(), now: new Date().toISOString() };   // v163 - the office's time (audit 6)
    if (po && jfPaulOnly_(po)) { outK.paulOnly = true; if (user.role !== 'admin') return outK; }
    var liveK = jfLive_(po, job, kept);
    if (liveK) { outK.done = jfView_(user, liveK); outK.quick = true; return outK; }
  }
  if (!jfMayFinish_(user, po, job)) throw jfNotYours_();
  var J = jfJob_(po, job), out = { po: po, jobSite: job || J.job, customer: J.contact || J.company || J.job, on: jfOn_(), now: new Date().toISOString() };   // v163
  // v158 - a job Paul invoices himself (milestones, R26172): never built on the spot - the crew are told only that
  if (po && jfPaulOnly_(po)) { out.paulOnly = true; if (user.role !== 'admin') return out; }
  if (!po) out.noPo = true;
  else if (!J.onLog) { if (J.logErr) out.logErr = true; else out.noLog = true; }      // v157 - Paul finishes these (jfBuild_); v158 - a failed read is not "not on the log"
  else if (jfClosedSt_(J.status)) out.closedLog = J.status;                          // v158 - Closed, Invoiced or Cancelled on the PO Log: Paul's
  var prev = jfWaitGet_(po, job);
  if (prev) out.waiting = user.role === 'admin' ? { at: prev.at, by: prev.by, reason: prev.reason, question: prev.question || '', choices: prev.choices || [], items: prev.items || [], added: prev.added || [] }
                                                : { at: prev.at, reason: prev.crewReason || 'Paul will finish this invoice.' };
  var done = jfLive_(po, job, jfDoneGet_(po, job)); if (done) out.done = jfView_(user, done);   // v157 - as QuickBooks has it now; v159 - with its breakdown
  if (J.qb && !done) { out.already = { inv: J.qb };
    // v162 - an invoice built on the spot that was deleted (or voided) in QuickBooks is not "already invoiced" (audit 5)
    var goneL = ''; try { goneL = jfQbGone_(po, job, J.qb); } catch (eG) {} if (goneL) out.already.gone = goneL; }
  var parts = jfParts_(po, job);
  out.items = jfPublic_(parts.items); out.permit = parts.permits.length > 0;
  if (parts.dups.length) out.dupWarn = true;                          // v157 - a receipt that may be on file twice: Paul answers it first
  // v158 - a customer only Paul picks (C26205 Rick Findlay, R26213 Byron Brent): the crew are told before they tap
  if (out.on && po && J.onLog && !out.closedLog && !out.already && !done) { try { if (jfCustomer_(J, jfAnsFor_(po, job)).ask) out.paulPicks = true; } catch (e) {} }
  try { var hf = jfHoursOnFile_(po, job); out.open = (hf.open || []).map(function (o) { return { name: o.name, email: o.email, since: o.since, entryId: o.entryId }; }); } catch (e) { out.open = []; }
  try { out.hours = jfHoursView_(user, jfHours_(po, job)); } catch (e) { out.hours = { people: [], lines: [], error: String(e && e.message || e).slice(0, 200) }; }
  if (canSeePrices_(user)) out.costs = parts.items.map(function (it) { return { k: it.k, unit: jfR2_(it.unit) }; });
  return out;
}

/* v155 - THE HOURS, CHECKED WITH THE PARTS (Paul, 28 Nov: "for instant invoices, crew should be able to see and double
 * check their hours along with the materials"). Everyone's hours on the job as they go on the invoice (each person
 * rounded to the half hour, what is still waiting for approval) and the lines per role; the crew get their own
 * shifts to fix, Paul everyone's. Never a rate or a dollar. */
function jfHoursView_(user, H) {
  var admin = user.role === 'admin', me = lc_(user.email);
  return {
    people: H.people.map(function (p) {
      var mine = lc_(p.email) === me;
      return { name: p.name, email: p.email, me: mine, role: jfRole_(p.rate),
               raw: p.raw, billed: p.rounded, pending: p.pending, shifts: (mine || admin) ? p.shifts : undefined };
    }),
    lines: H.lines.map(function (l) { return { role: l.role, qty: l.qty }; }),
    noRate: H.unknown.length > 0,
    myRole: jfRole_((H.rates || {})[me])        // v157 - so the phone can put the shift just closed in the right line at once
  };
}
/* v156 - THE ONE CLOSING THE JOB CLOCKS OUT THE CREW (Paul, 29 Nov: "whoever is closing the job has the option to
 * clock out everyone at a certain time appropriate for them but by default everyone will have the same preset as his
 * time unless he changes theirs depending on the situation"). Action "jobFinishClockOut": shifts still open on THIS
 * job only, each closed at the time given - later today is a clock-out set ahead, as on the person's own phone (the
 * office sees it on Today; a clock-in before then cuts it short). Breaks they tracked are kept. Nothing goes in their
 * notes (no word of it can reach an invoice); the Edit Log and the Activity Log say who closed it. Answers with the
 * job's hours read again, so the screen shows them at once. Your own shift is closed with Clock Out, never here. */
function jobFinishClockOut_(user, p) {
  JF_HF_ = {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  if (!po && !job) throw new Error('No job given.');
  if (!jfOn_()) return { po: po, jobSite: job, off: true, reason: 'Invoices on the spot are switched off.' };
  if (!jfMayFinish_(user, po, job)) throw new Error('Only the crew on this job, or Paul, can close it.');
  var tap = p.tapAt ? clientTime_(p.tapAt) : new Date(); if (!tap || isNaN(tap)) tap = new Date();
  var openNow = {}; (jfHoursOnFile_(po, job).open || []).forEach(function (o) { openNow[String(o.entryId)] = o; });
  var emps = {}; listEmployees_(jfSys_()).employees.forEach(function (e) { emps[lc_(e.email)] = e; });
  var done = [];
  (Array.isArray(p.people) ? p.people : []).slice(0, 12).forEach(function (q) {
    var id = String(q && q.entryId || ''), o = openNow[id];
    if (!o) { done.push({ entryId: id, name: String(q && q.name || q && q.email || ''), ok: false, error: 'not on the clock on this job any more' }); return; }
    if (lc_(o.email) === lc_(user.email)) { done.push({ entryId: id, name: o.name, ok: false, error: 'clock yourself out with Clock Out' }); return; }
    var at = new Date(q.at); if (isNaN(at)) { done.push({ entryId: id, name: o.name, ok: false, error: 'no finish time' }); return; }
    var emp = emps[lc_(o.email)] || {};
    var target = { email: lc_(o.email), name: emp.name || o.name, role: emp.role || 'employee', permissions: emp.permissions || {} };
    var pp = { entryId: id, at: at.toISOString(), ahead: at.getTime() > tap.getTime(), tapAt: tap.toISOString() };
    try {
      // v157 - the shift says who closed it (Last Edited By, the office's Clocked out ahead notice), not the person
      var r = punchLock_(target, 'clockOut', pp, function () { CO_BY_ = { email: lc_(user.email), name: user.name || user.email }; try { return clockOut_(target, pp); } finally { CO_BY_ = null; } });
      try { editLogSheet_().appendRow([newId_(), new Date().toISOString(), id, target.email, user.email,
          'clocked out at Job finished by ' + (user.name || user.email), 'Clock out', 'on the clock', editShow_(at.toISOString(), 'time')]); } catch (eL) {}
      done.push({ entryId: id, name: target.name, ok: true, hours: Number(r && r.hours) || 0, to: at.toISOString() });
    } catch (e) { done.push({ entryId: id, name: target.name, ok: false, error: String(e && e.message || e).slice(0, 200) }); }
  });
  try { log_(user, 'jobFinishClockOut', job, po, done.map(function (d) { return d.name + (d.ok ? ' clocked out to ' + editShow_(d.to, 'time') + ' (' + d.hours + ' h)' : ': ' + d.error); }).join('; ')); } catch (e) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  JF_HF_ = {};
  var out = { po: po, jobSite: job, done: done };
  try { var hf = jfHoursOnFile_(po, job); out.open = (hf.open || []).map(function (o) { return { name: o.name, email: o.email, since: o.since, entryId: o.entryId }; }); } catch (e) { out.open = []; }
  try { out.hours = jfHoursView_(user, jfHours_(po, job)); } catch (e) {}
  return out;
}

/* action "jobFinishHold": the crew say the hours need checking. Nothing is built; Paul gets it on Today with their
 * note and their part quantities, fixes the hours and taps Build it now. */
function jobFinishHold_(user, p) {
  JF_HF_ = {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  if (!po && !job) throw new Error('No job given.');
  if (!jfOn_()) return jfCrew_({ po: po, jobSite: job, off: true, reason: 'Invoices on the spot are switched off. Paul builds this one.' });
  if (!jfMayFinish_(user, po, job)) throw jfNotYours_();
  var note = String(p.note || '').replace(/\s+/g, ' ').trim().slice(0, 500), J = jfJob_(po, job);
  var res = { po: po, jobSite: job || J.job, customer: J.contact || J.company || job, stopped: true, forPaul: true, held: true,
    crewReason: 'Sent to Paul. He checks the hours and finishes the invoice.',
    reason: (user.name || user.email) + ' says the hours need checking' + (note ? ': "' + note + '"' : '.'),
    question: 'Fix the hours on the job, then tap Build it now.' };
  jfWaitSet_(po, job, user, p, res);
  try { log_(user, 'jobFinishHold', job, po, 'hours to check' + (note ? ': ' + note : '')); } catch (e) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  return jfView_(user, res);
}

/* action "jobFinish": build the final invoice now. p: { po, jobSite, items:[{k, qty, was}], added:[{sku, qty}], reqId,
 * customerId (Paul's pick, admins only) }. Answers what the crew may see; admins also get the figures. */
function jobFinish_(user, p) {
  JF_HF_ = {}; JF_LOG_ = null;
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim(), reqId = String(p.reqId || '').slice(0, 60);
  if (!po && !job) throw new Error('No job given.');
  if (!jfOn_()) return jfCrew_({ po: po, jobSite: job, off: true, reason: 'Invoices on the spot are switched off. Paul builds this one.' });
  // v157 - a shift with no job number ("Shop", "New one") is not a customer's job: nothing to bill on the spot
  if (!po) return jfCrew_({ po: po, jobSite: job, stopped: true, reason: 'This shift has no job number, so it can\'t be invoiced on the spot. Paul invoices it.' });
  // v158 - a job Paul invoices himself (milestones, R26172): never built on the spot, by anyone - he takes the mark off
  // in Job details first
  if (jfPaulOnly_(po)) return jfCrew_({ po: po, jobSite: job, stopped: true, paulOnly: true, reason: 'Paul invoices this job himself, so it is not invoiced on the spot.' });
  if (!jfMayFinish_(user, po, job)) throw jfNotYours_();
  // v159 - a crew tap whose parts carry no "was" comes from an app older than v191 (doPost turns those away by their appV;
  // this is the second lock): its numbers would bill a receipt on file twice (audit 3)
  if (user.role !== 'admin' && Array.isArray(p.items) && p.items.length && !p.items.some(function (x) { return x && x.was != null && x.was !== ''; }))
    return jfCrew_({ po: po, jobSite: job, stopped: true, retry: true, reason: JF_.OLD_APP });
  var cache = CacheService.getScriptCache();
  if (reqId) { var was = cache.get('jfReq_' + reqId); if (was) { var w = JSON.parse(was); return jfView_(user, w); } }
  var done = jfLive_(po, job, jfDoneGet_(po, job));
  if (done) return jfView_(user, done);
  var busyKey = 'jfBusy_' + fdKey_(po, job), mine = false;
  withLock_(function () { if (!cache.get(busyKey)) { cache.put(busyKey, String(Date.now()), JF_.BUSY_SECS); mine = true; } });
  if (!mine) return jfCrew_({ po: po, jobSite: job, busy: true, reason: 'The invoice for this job is being built right now. Give it a few seconds.' });
  var res;
  try { res = jfBuild_(user, po, job, p); }
  catch (e) {
    res = { po: po, jobSite: job, stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice. The office could not build it just now.',
            reason: 'The invoice was not finished - check QuickBooks before building it again: ' + String(e && e.message || e).slice(0, 300) };
    try { log_(user, 'jobFinish', job, po, 'FAILED: ' + String(e && e.message || e).slice(0, 300)); } catch (eL) {}
  } finally { try { cache.remove(busyKey); } catch (e) {} }
  if (res.stopped && res.forPaul) jfWaitSet_(po, job, user, p, res);
  if (reqId && (res.built || res.already)) { try { cache.put('jfReq_' + reqId, JSON.stringify(res), JF_.REQ_SECS); } catch (e) {} }
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  return jfView_(user, res);
}

function jfBuild_(user, po, job, p) {
  var J = jfJob_(po, job), crewName = user.name || user.email, me = lc_(user.email), admin = user.role === 'admin';
  job = job || J.job;
  var base = { po: po, jobSite: job, customer: J.contact || J.company || job };
  if (J.qb) {
    // v162 - one built on the spot and since voided or deleted in QuickBooks is said so (audit 5: "already has invoice #503" for
    // an invoice that was gone). Paul invoices it again: nothing is built here.
    var goneB = ''; try { goneB = jfQbGone_(po, job, J.qb); } catch (eG) {}
    var lastNo = String(J.qb).split(/[^0-9A-Za-z-]+/).filter(String).pop() || J.qb;
    return Object.assign(base, { already: true, inv: J.qb, gone: goneB || undefined,
      reason: goneB ? 'Invoice #' + lastNo + ' for this job was ' + goneB + ' in QuickBooks. Paul will invoice it again.' : 'This job already has invoice #' + J.qb + ' in QuickBooks. Paul will finish it.' });
  }
  // 0. v157 - a job not on the PO Log has no customer to bill: the name typed on the shift became a QuickBooks customer
  if (!J.onLog) {
    // v158 - unless the PO Log could not be read just now: said so, for them to try again (audit 2)
    if (J.logErr) return Object.assign(base, { stopped: true, retry: true, reason: 'The PO Log could not be read just now. Try again in a minute.' });
    return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: this job is not on the PO Log yet.',
      reason: 'Job ' + po + ' is not on the PO Log, so there is no customer to bill' + (job ? ' (the shift says "' + job + '")' : '') + '.',
      question: 'Put ' + po + ' on the PO Log, or fix the job number on the shift, then tap Build it now.' });
  }
  // v158 - Closed (paid), Invoiced or Cancelled on the PO Log, with no invoice number on its row: Paul's (audit 2: C26010
  // and R26159 were invoiced by hand, C26188 is cancelled - each would have been billed again)
  if (jfClosedSt_(J.status)) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: the PO Log has this job as ' + J.status + '.',
    reason: 'Job ' + po + ' is marked ' + J.status + ' on the PO Log' + (/^cancel/i.test(J.status) ? '.' : ', so it may be invoiced already.'),
    question: 'Check QuickBooks. If it still needs an invoice, set the job back to In progress on the PO Log, then tap Build it now.' });
  // 1. hours: nobody still on the clock
  var H = jfHours_(po, job);
  if (H.open.length) {
    var mineOpen = H.open.some(function (o) { return lc_(o.email) === me; }), others = H.open.filter(function (o) { return lc_(o.email) !== me; }).map(function (o) { return o.name; });
    return Object.assign(base, { stopped: true, open: H.open.map(function (o) { return o.name; }),
      reason: !others.length ? 'You are still clocked in on this job. Clock out on the Clock screen first, then build it.'      // v157 - your own shift is closed there
        : mineOpen ? 'You and ' + others.join(' and ') + ' are still clocked in on this job. Clock yourself out on the Clock screen and ' + (others.length > 1 ? 'them' : String(others[0]).split(' ')[0]) + ' at the top of the Job finished screen, then build it.'
        : others.join(' and ') + (others.length > 1 ? ' are' : ' is') + ' still clocked in on this job. Clock them out at the top of the Job finished screen, then build it.' });
  }
  if (H.unknown.length) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: a billed rate needs setting first.',
    reason: H.unknown.join(', ') + ' has no billed rate that matches QuickBooks.', question: 'Set a charged rate on Team for ' + H.unknown.join(', ') + ', then tap Build it now.' });
  // 2. parts: the crew's quantities over the office's own list (costs never come from the phone)
  var P = jfParts_(po, job), byK = {};
  // v157 - a purchase that may be on file twice would be billed twice: Paul answers it in Job details first
  if (P.dups.length) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: a receipt on this job may be on file twice.',
    reason: 'A receipt on this job may be on file twice (' + P.dups.slice(0, 2).map(function (d) { return jmDocTxt_(d.keep || {}) + ' and ' + jmDocTxt_(d.drop || {}); }).join('; ') + '), so its parts would be billed twice.',   // v158 - named (audit 2: "[object Object]")
    question: 'Open Job details, answer whether they are one purchase, then tap Build it now.' });
  P.items.forEach(function (it) { byK[it.k] = it; });
  // v158 - THE CREW'S CHANGES, AND ONLY THEIRS (audit 2). The phone says what each row showed when its screen opened
  // (was) and what it was left at (qty). Only a real change is applied, on top of the office's list as it is NOW: a
  // receipt on file twice that Paul has answered since, or one filed while the screen was open, is billed as it stands,
  // and nobody is said to have changed what they left alone. (A phone from before v191 sends no "was": its number is
  // compared with the office's own, as before.) Whose a change is: the crew's on their own tap and on Build it now
  // (fromWait); on Paul's own screen, the crew's when it is the number they sent, else his.
  var crewWho = !admin ? crewName : (p.fromWait ? String(p.by || '') : ''), crewCh = {}, crewAdd = {}, crewBy = '';
  if (admin && !p.fromWait) {
    var W0 = jfWaitGet_(po, job);
    if (W0 && lc_(W0.byEmail || '') !== me) {                       // v159 - his own earlier tap is not the crew's
      crewBy = String(W0.by || '');
      (W0.items || []).forEach(function (x) { if (x && x.k != null && x.was != null && Math.abs((Number(x.qty) || 0) - (Number(x.was) || 0)) > 1e-6) crewCh[x.k] = Math.max(0, Number(x.qty) || 0); });
      (W0.added || []).forEach(function (x) { var k = String(x && x.sku || '').trim().toUpperCase(); if (k) crewAdd[k] = Math.max(0, Number(x.qty) || 0); });
    }
  }
  var changes = [], sentK = {}, moved = [], anyWas = false;
  if (Array.isArray(p.items)) {
    var sent = {}; p.items.forEach(function (x) { if (x && byK[x.k]) { sent[x.k] = x; sentK[x.k] = 1; }
      if (x && x.was != null && x.was !== '' && isFinite(Number(x.was))) anyWas = true; });
    P.items.forEach(function (it) {
      var x = sent[it.k];
      // v159 - a row the screen never had (a receipt filed while it was open): billed as it stands - and now Paul is told
      // (audit 3: 20 m more wire and 50 wire nuts went on with no word)
      if (!x) { if (anyWas && Number(it.qty) > 0) moved.push('+' + jfQ_(it.qty) + (it.uom ? ' ' + it.uom : '') + ' ' + jfPlain_(it.name || it.desc)); return; }
      var now = Math.max(0, Number(x.qty) || 0), hasWas = x.was != null && x.was !== '' && isFinite(Number(x.was));
      var was = hasWas ? Math.max(0, Number(x.was)) : (Number(it.start) || 0);
      if (Math.abs(now - was) <= 1e-6) {                              // left as the screen showed it: the office's number stands -
        if (hasWas && Math.abs(was - (Number(it.start) || 0)) > 1e-6)  // v159: and when that moved since the screen opened, Paul is told
          moved.push(jfPlain_(it.name || it.desc) + ' ' + jfQ_(was) + ' \u2192 ' + jfQ_(it.start) + (it.uom ? ' ' + it.uom : ''));
        return;
      }
      it.qty = now;
      // a part the crew added that is on the office's list by now: Paul's screen shows it in its row, at their count
      var cA = crewAdd[String(it.k).toUpperCase()], theirCh = crewCh[it.k] != null && Math.abs(crewCh[it.k] - now) <= 1e-6,
          theirAdd = !theirCh && cA != null && Math.abs(cA - now) <= 1e-6;
      var who = crewWho || (theirCh || theirAdd ? crewBy : '');
      if (who) changes.push({ by: who, s: theirAdd ? 'added ' + jfQ_(now) + (it.uom ? ' ' + it.uom : '') + ' ' + jfPlain_(it.name || it.desc) + (was > 0 ? ' (' + jfQ_(was) + ' on file: billed ' + jfQ_(now) + ')' : '')
                                                 : jfChange_(it, was, now) });
    });
  }
  (p.added || []).forEach(function (a) {
    var sku = String(a && a.sku || '').trim(); if (!sku) return;
    var q = Math.max(0, Number(a.qty) || 0), skuU = sku.toUpperCase();
    var who = crewWho || (crewAdd[skuU] != null && Math.abs(crewAdd[skuU] - q) <= 1e-6 ? crewBy : '');
    // v158 - a part added by hand that the office's list carries by now (the parts the screen said were "still on their
    // way" landed meanwhile): the count added IS that part's count, never a second one (audit 2: the breaker, billed twice)
    var on = byK[skuU];
    if (on && !sentK[skuU]) {
      var had = Number(on.qty) || 0; on.qty = q;
      if (who) changes.push({ by: who, s: 'added ' + jfQ_(q) + (on.uom ? ' ' + on.uom : '') + ' ' + jfPlain_(on.name || on.desc) + (had > 0 ? ' (' + jfQ_(had) + ' on file: billed ' + jfQ_(q) + ')' : '') });
      return;
    }
    var row = null; try { matRows_().rows.some(function (r) { if (String(r[M_SKU - 1] || '').trim().toUpperCase() === skuU) { row = r; return true; } return false; }); } catch (e) {}
    var it = row ? { k: 'A:' + sku, sku: sku, desc: String(row[M_DESC - 1] || ''), name: String(row[M_DESC - 1] || ''), uom: String(row[M_UNIT - 1] || ''), unit: Number(row[M_PRICE - 1]) || 0 }
                 : { k: 'A:' + sku, sku: sku, desc: String(a.name || sku).slice(0, 200), name: String(a.name || sku).slice(0, 200), uom: String(a.uom || '').slice(0, 20), unit: 0 };   // not on the price list: never dropped quietly - Paul prices it
    it.qty = q; it.from = 'added'; it.sups = []; it.invs = []; it.start = 0;
    P.items.push(it);
    if (it.qty > 0 && who) changes.push({ by: who, s: 'added ' + jfQ_(it.qty) + (it.uom ? ' ' + it.uom : '') + ' ' + jfPlain_(it.name || it.desc) });
  });
  var NM = jfInvoiceNames_(P.items), toolsOff = jfToolsOff_(P.items, NM);
  var M = jfMaterials_(P.items, P.permits, NM);
  var noCost = M.billed.filter(function (it) { return !(Number(it.unit) > 0); });
  if (noCost.length) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: a part has no price on file yet.',
    reason: noCost.length + (noCost.length === 1 ? ' part has' : ' parts have') + ' no price on file.',
    question: 'No price on file for ' + noCost.map(function (it) { return jfPlain_(it.name || it.desc); }).slice(0, 3).join(', ') + '. Add the price on the price list, then tap Build it now.' });
  if (!H.lines.length && !M.billed.length && !P.permits.length) return Object.assign(base, { stopped: true, reason: 'There are no hours and no parts on this job yet, so there is nothing to bill.' });
  // 3. the customer: Paul's pick, else his answer kept with the job - only one he gave to a question about the customer (v158)
  var typed = (admin && p.customerId) ? String(p.customerId) : '', ansKept = typed ? '' : jfAnsFor_(po, job);
  var C = jfCustomer_(J, typed || ansKept, { typed: !!typed });
  if (C.ask) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: he picks which QuickBooks customer it goes to.',
    reason: C.notFound ? 'No QuickBooks customer is called "' + C.notFound + '".' : C.choices.length > 1 ? 'More than one QuickBooks customer could be this job.' : 'This is a customer you always pick yourself.',
    question: C.ask, choices: C.choices });
  // 4. the number, and never a second invoice for the job
  var N = jfNumber_(J, C.create ? '' : C.id);
  if (N.fail) return Object.assign(base, { stopped: true, retry: true, reason: N.fail });
  if (N.existing) {
    try { jobInvoicedCore_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: String(N.existing.DocNumber), draft: true }); } catch (e) {}
    return Object.assign(base, { already: true, inv: String(N.existing.DocNumber), reason: 'This job already has invoice #' + N.existing.DocNumber + ' in QuickBooks. Paul will finish it.' });
  }
  // v159 - another invoice only MENTIONS this job in its memo: Paul looks at it first. His Build it now after that question
  // builds (weakOk: the invoice he was shown), and Today keeps it on his check list.
  var weakNo = N.weak ? String(N.weak.DocNumber || N.weak.Id || '') : '';
  if (weakNo && weakNo !== String(p.weakOk || '')) return Object.assign(base, { stopped: true, forPaul: true, weakInv: weakNo,
    crewReason: 'Paul will finish this invoice: another invoice in QuickBooks mentions this job.',
    reason: 'Invoice #' + weakNo + ' in QuickBooks mentions job ' + po + ' in its memo, so this job may be invoiced already.',
    question: 'Check invoice #' + weakNo + ' in QuickBooks. If it is this job\'s invoice, tap I\'ll invoice it myself. If not, tap Build it now.' });
  if (C.create) C = jfCreateCustomer_(J, C.name);
  // 5. the invoice
  var tz = Session.getScriptTimeZone() || 'America/Edmonton', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var line = function (item, qty, rate, amount, desc) {
    var l = { DetailType: 'SalesItemLineDetail', Amount: jfR2_(amount), SalesItemLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: rate, TaxCodeRef: { value: JF_.TAX } } };
    if (desc) l.Description = String(desc).slice(0, 4000);
    if (H.oneDay) l.SalesItemLineDetail.ServiceDate = H.oneDay;   // v168 - all the hours on one day: that day on every line
    return l;
  };
  var lines = H.lines.map(function (l) { return line(l.item, l.qty, l.rate, l.qty * l.rate, l.desc); });
  if (M.billed.length || P.permits.length) lines.push(line(JF_.ITEM_MAT, 1, M.line, M.line, M.desc));
  var flags = [];
  // v157/v158 - Paul is told what the crew changed, by name: a quantity raised or cut, a part he had at 0 put back,
  // parts added. His own changes are his to know.
  var byWho = {}, whoOrder = [];
  changes.forEach(function (c) { if (!byWho[c.by]) { byWho[c.by] = []; whoOrder.push(c.by); } byWho[c.by].push(c.s); });
  whoOrder.forEach(function (who) { var ch = byWho[who];
    flags.push('quantities changed by ' + who + ': ' + ch.slice(0, 10).join('; ') + (ch.length > 10 ? '; and ' + (ch.length - 10) + ' more' : '')); });
  if (moved.length) flags.push('the parts list changed after ' + (!admin ? crewName + '\'s' : p.fromWait ? (String(p.by || '').trim() || 'the crew') + '\'s' : 'your')
    + ' screen opened - billed as it is now: ' + moved.slice(0, 8).join('; ') + (moved.length > 8 ? '; and ' + (moved.length - 8) + ' more' : ''));   // v159
  if (ansKept && C.byAnswer) flags.push('customer picked by your answer kept on the job: "' + ansKept.slice(0, 80) + '"');
  if (H.pending > 0) flags.push(jfR2_(H.pending) + ' h not approved yet');
  if (N.drifted !== undefined && N.why) flags.push('number ' + N.doc + ' (' + N.why + ')');
  if (weakNo) flags.push('invoice #' + weakNo + '\'s memo also mentions this job - built because you said so');   // v159
  if (C.created) flags.push('new QuickBooks customer ' + C.name);
  if (toolsOff.length) flags.push('not billed: ' + toolsOff.join(', ') + ' (tool' + (toolsOff.length > 1 ? 's' : '') + ') - add it in QuickBooks if the customer pays for it');
  if (M.miscPct > 15) flags.push('Misc. is ' + M.miscPct + '% of the parts cost - check nothing real got swept in');
  if (H.bare) flags.push('journeyman line left without words - choose the wording for both labour lines');
  var plainN = M.billed.filter(function (it) { return !NM[String(it.name || it.desc || '')]; }).length;   // v157 - the AI did not word them
  if (plainN) flags.push(plainN + ' part name' + (plainN > 1 ? 's were' : ' was') + ' worded without the AI - check the parts line');
  var cust = jfCustomers_().filter(function (c) { return c.id === C.id; })[0] || {};
  var email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cust.email || '') ? cust.email : (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(J.email) ? J.email : '');
  if (!email) flags.push('no email for the customer - add it before sending');
  // v157 - payment terms, as on every invoice in the books: the customer's own terms in QuickBooks, else Net 30
  var term = JF_.TERMS[String(cust.terms || '')] != null ? String(cust.terms) : JF_.TERM_DEFAULT, due = jfAddDays_(today, JF_.TERMS[term]);
  var body = { CustomerRef: { value: C.id }, DocNumber: N.doc, TxnDate: today, SalesTermRef: { value: term }, DueDate: due, Line: lines, GlobalTaxCalculation: 'TaxExcluded',
    // v168 (Paul, 7 Dec: "lets also stop putting memo on the customer box that could accidentally be sent") - nothing in
    // the customer message (CustomerMemo). The job line lives in the private memo only, which still starts "Job <PO>" so
    // the final-draft task and the "already invoiced" check find it.
    // v159 - the memo prints on customer statements (Intuit) and is read by the final-draft task and the "already invoiced"
    // check (audit 3): the job and the day only. What to check stays in the app (Final drafts row, Activity Log, Today).
    PrivateNote: ('Job ' + po + (J.address ? ' - ' + J.address : '') + ' - built on the spot ' + today).slice(0, 4000) };
  if (email) body.BillEmail = { Address: email };
  var made = qboApi_('post', 'invoice', body), inv = made && made.Invoice;
  if (!inv || !inv.Id) throw new Error('QuickBooks did not return the new invoice.');
  // 6. read it back (never trust the write's own answer) and check it. From here on the invoice is real:
  //    nothing below may throw, or the crew would be told it was not built.
  var checks = [], back = inv;
  try { back = (qboQuery_("select * from Invoice where Id = '" + inv.Id + "'").Invoice || [])[0] || inv; } catch (eB) { checks.push('could not read it back from QuickBooks'); }
  var sub = jfR2_(lines.reduce(function (a, l) { return a + l.Amount; }, 0)), total = Number(back.TotalAmt) || 0, gst = back.TxnTaxDetail ? Number(back.TxnTaxDetail.TotalTax) || 0 : 0;
  if (String(back.EmailStatus || 'NotSet') !== 'NotSet') checks.push('it reads ' + back.EmailStatus);
  if (Math.abs((total - gst) - sub) > 0.011) checks.push('QuickBooks subtotal ' + jfR2_(total - gst) + ' vs ' + sub);
  if (Math.abs(gst - jfR2_(sub * 0.05)) > 0.05) checks.push('GST ' + gst + ' vs ' + jfR2_(sub * 0.05));
  if (back.DueDate && String(back.DueDate) !== due) checks.push('due ' + back.DueDate + ', not ' + due);
  // 7. on the record: the PO Log number, the Final drafts row Today reads, the breakdown, QuickBooks' copy
  var note = 'Built on the spot by ' + crewName + (flags.length ? ' · ' + flags.join(' · ') : '') + (checks.length ? ' · CHECK: ' + checks.join('; ') : '');
  var fdRow = null;
  try {
    withLock_(function () {
      var sh = fdTab_();
      sh.appendRow([Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'), po, txt_(job), txt_(String(back.DocNumber || N.doc)), 'built', M.cost, M.billed.length ? M.pct : '',
        M.line || '', jfR2_(total - gst), gst, total, today, note, txt_(String(p.reqId || ''))]);
      fdRow = sh.getLastRow();
    });
  } catch (e) {}
  try { jobInvoicedCore_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: String(back.DocNumber || N.doc), draft: true }); } catch (e) {}
  try { if (M.billed.length || P.permits.length) materialsInvoicedSave_(user, po, job, M.billed.map(function (it) {
          return { sku: it.sku, desc: jfPlain_(it.name || it.desc), qty: it.qty, unit: jfR2_(it.unit), uom: it.uom, supplier: (it.sups || []).join(', '), invoice: (it.invs || []).join(', ') }; })
        .concat(P.permits.map(function (pm) { return { sku: PERMIT_SKU_, desc: pm.desc || 'Electrical permit', qty: 1, unit: pm.cost, uom: 'ea', supplier: pm.supplier, invoice: pm.invoice }; }))); } catch (e) {}
  try { qbInvoicesPost_({ email: 'system' }, { invoices: [back], by: 'invoice on the spot' }); } catch (e) {}
  try { buildAnsDrop_(po, job); } catch (e) {}
  jfWaitDrop_(po, job);
  try { log_(user, 'jobFinish', job, po, 'invoice #' + (back.DocNumber || N.doc) + ' built on the spot, $' + total.toFixed(2) + ' with GST' + (flags.length ? ' · ' + flags.join(' · ') : '') + (checks.length ? ' · CHECK: ' + checks.join('; ') : '')); } catch (eL) {}
  var pay = { etransfer: JF_.ETRANSFER_DEFAULT, card: JF_.CARD_DEFAULT }; try { pay = jfPay_(); } catch (eP) {}
  var res = Object.assign(base, { built: true, inv: String(back.DocNumber || N.doc), total: jfR2_(total), customer: C.name || base.customer,
    phone: J.phone || cust.phone || '', email: email, at: new Date().toISOString(), by: crewName,
    pay: { etransfer: pay.etransfer, card: pay.card }, bill: jfBill_(back), balance: back.Balance == null ? jfR2_(total) : jfR2_(back.Balance),   // v159
    // admins only (jfCrew_ drops these): the figures behind it
    sub: jfR2_(total - gst), gst: gst, labour: H.lines, people: H.people, partsCost: M.cost, pct: M.pct, materials: M.line, permit: M.permit,
    materialsDesc: M.desc, flags: flags, checks: checks, customerId: C.id, created: !!C.created, qbId: String(back.Id || inv.Id || '') });
  jfDoneSet_(po, job, res);
  return res;
}

/* v157 - one quantity the crew changed, as Paul reads it on Today: "14/2 NMD90 cable 30 -> 300 m (30 m bought)". */
function jfChange_(it, was, now) {
  var u = it.uom ? ' ' + it.uom : '', s = jfPlain_(it.name || it.desc) + ' ' + jfQ_(was) + ' \u2192 ' + jfQ_(now) + u;
  if (now > was && it.paulZero) s += ' (Paul had it at 0)';
  if (it.from === 'receipt' && Number(it.bought) > 0 && now > Number(it.bought) + 1e-6) s += ' (' + jfQ_(it.bought) + u + ' bought)';
  return s;
}
/* The customer's words for every part going on the invoice (Gemini, else the plain cleanup). */
function jfInvoiceNames_(items) {
  var names = [];
  items.forEach(function (it) { var nm = String(it.name || it.desc || ''); if (Number(it.qty) > 0 && nm && names.indexOf(nm) < 0) names.push(nm); });
  try { return jfAiNames_(names); } catch (e) { return {}; }
}
/* A tool bought on the job (a ladder, a tester) is never billed on the spot: left off, and named to Paul. */
function jfToolsOff_(items, names) {
  var off = [];
  items.forEach(function (it) { var raw = String(it.name || it.desc || '');
    if (Number(it.qty) > 0 && jfKind_(raw, names) === 'tool') { var w = (names[raw] && names[raw].n) || jfCustName_(raw); if (off.indexOf(w) < 0) off.push(w); it.qty = 0; } });
  return off;
}
/* action "jfPreview" (admins, reads only): the parts line the invoice would get now - each part's words, its kind,
 * the tools left off, the Misc. share - without building anything. */
function jfPreview_(user, p) {
  requireAdmin_(user);
  JF_HF_ = {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  var P = jfParts_(po, job), NM = jfInvoiceNames_(P.items);
  var rows = P.items.filter(function (it) { return Number(it.qty) > 0; }).map(function (it) {
    var raw = String(it.name || it.desc || ''); return { part: raw, words: (NM[raw] && NM[raw].n) || jfCustName_(raw), kind: jfKind_(raw, NM), by: NM[raw] ? 'ai' : 'plain', qty: it.qty };
  });
  var toolsOff = jfToolsOff_(P.items, NM), M = jfMaterials_(P.items, P.permits, NM);
  return { po: po, jobSite: job, desc: M.desc, partsCost: M.cost, pct: M.pct, materials: M.line, permit: M.permit, miscPct: M.miscPct, toolsOff: toolsOff, rows: rows };
}

/* ---------------- kept between taps ---------------- */
function jfDoneGet_(po, job) { try { var v = PropertiesService.getScriptProperties().getProperty('jfDone_' + fdKey_(po, job)); var o = v ? JSON.parse(v) : null;
  if (o && Date.now() - new Date(o.at).getTime() > JF_.DONE_DAYS * 86400000) { PropertiesService.getScriptProperties().deleteProperty('jfDone_' + fdKey_(po, job)); return null; } return o; } catch (e) { return null; } }
/* v161 - kept with it: who had hours on the job when it was built (crew), so opening it again needs no look at the
 * timesheets (audit 4: about 20 seconds with a customer waiting). Never sent to the crew (jfCrew_ leaves it out). */
function jfDoneSet_(po, job, res) { try {
  var crew = []; try { (jfHoursOnFile_(po, job).entries || []).forEach(function (e) { var m = lc_(e.email); if (m && crew.indexOf(m) < 0) crew.push(m); }); } catch (eH) {}
  var rec = Object.assign(jfCrew_(res), { qbId: String(res.qbId || ''), builtTotal: res.total, crew: crew.slice(0, 20) }); delete rec.unchecked; delete rec.checkedAt;
  PropertiesService.getScriptProperties().setProperty('jfDone_' + fdKey_(po, job), JSON.stringify(rec));
  if (res.qbId && res.inv) jfSpotIdSet_(po, job, res.inv, res.qbId); } catch (e) {} }
/* v163 - WHICH QUICKBOOKS INVOICE WAS BUILT ON THE SPOT, FOR GOOD (audit 6: after Paul deleted #602, the new initial draft took
 * #602 again - numbers follow the PO - and the office, telling them apart by number alone, called the at-cost draft "built on the
 * spot, the final invoice already, the markup on it"). The id is kept in its own small property, never swept (a few bytes a job). */
function jfSpotIdKey_(po, job, no) { return 'jfSpotId_' + fdKey_(po, job) + '_' + String(no || '').replace(/[^0-9A-Za-z-]/g, '').slice(0, 20); }
function jfSpotIdSet_(po, job, no, qbId) { try { PropertiesService.getScriptProperties().setProperty(jfSpotIdKey_(po, job, no), String(qbId).replace(/\D/g, '')); } catch (e) {} }
function jfSpotIdGet_(po, job, no) { try { return String(PropertiesService.getScriptProperties().getProperty(jfSpotIdKey_(po, job, no)) || ''); } catch (e) { return ''; } }
/* v163 - how an on-the-spot invoice stands now: 'ok', 'voided', 'deleted', 'replaced' (deleted, and ANOTHER invoice now has its
 * number: that one is the job's, an ordinary draft) or 'unknown'. Without its id (built before v163) by number, as before. */
function jfSpotState_(no, qbId, fresh) {
  if (!qbId) return jfInvState_(no, '', fresh);
  var st = jfInvState_(no, qbId, fresh);
  if (st !== 'deleted') return st;
  var byNo = jfInvState_(no, '', fresh);
  return byNo === 'ok' ? 'replaced' : byNo === 'unknown' ? 'unknown' : 'deleted';
}
/* v162 - ONE CHANGE AT A TIME TO A KEPT RECORD (audit 5: a copy of what was sent that came in while the office was reading
 * QuickBooks for the same job was written over, and dropped off Today's list; the Activity Log kept it). Each change reads the
 * record again under the lock and changes only its own fields, so nothing another call wrote in the meantime is lost. A
 * record that is gone stays gone. Answers the record as written, or null. */
function jfDoneEdit_(po, job, fn) {
  var key = 'jfDone_' + fdKey_(po, job), props = PropertiesService.getScriptProperties();
  try {
    return withLock_(function () {
      var v = props.getProperty(key), cur = null; try { cur = v ? JSON.parse(v) : null; } catch (eP) {}
      if (!cur) return null;
      var nxt = fn(cur);
      if (!nxt) return null;
      delete nxt.unchecked; delete nxt.checkedAt;
      props.setProperty(key, JSON.stringify(nxt));
      return nxt;
    });
  } catch (e) {
    // v163 - the lock was busy past its wait: thrown on, so the caller can say "try again" (audit 6). Anything else: as before.
    if (/lock/i.test(String(e && e.message || e))) throw e;
    return null;
  }
}
/* v162 - AN INVOICE THAT IS GONE FROM QUICKBOOKS, OR VOIDED (audit 5: Build Initial Draft was refused for invoice #503 "built on
 * the spot, so it is already the final invoice" after Paul had deleted it; Today still called it built). How QuickBooks has an
 * invoice now: 'ok', 'voided', 'deleted' (not there), or 'unknown' (QuickBooks did not answer). By its id when the office has
 * it, else by its number. Kept five minutes for Today; fresh when a button asks. */
function jfVoided_(inv) { return !!inv && !(jfR2_(inv.TotalAmt) > 0) && /void/i.test(String(inv.PrivateNote || '')); }
function jfInvState_(no, qbId, fresh) {
  var id = String(qbId || '').replace(/\D/g, ''), dn = String(no || '').replace(/[^0-9A-Za-z-]/g, '');
  if (!id && !dn) return 'unknown';
  var ck = 'jfInvSt_' + (id ? 'i' + id : 'n' + dn), c = null;
  try { c = CacheService.getScriptCache(); if (!fresh) { var was = c.get(ck); if (was) return was; } } catch (eC) {}
  var st;
  try {
    var got = qboQuery_('select Id, DocNumber, TotalAmt, Balance, PrivateNote from Invoice where ' + (id ? "Id = '" + id + "'" : "DocNumber = '" + dn + "'")).Invoice || [];
    st = !got.length ? 'deleted' : got.some(function (i) { return !jfVoided_(i); }) ? 'ok' : 'voided';
  } catch (e) { return 'unknown'; }
  try { if (c) c.put(ck, st, 300); } catch (eC2) {}
  return st;
}
/* v162 - the job's invoice number on the PO Log, when it is an invoice built on the spot that has since been voided or deleted in
 * QuickBooks: 'voided' or 'deleted', else ''. Only an on-the-spot invoice is looked up (its Final drafts row says so). */
function jfQbGone_(po, job, qb) {
  var nums = String(qb || '').split(/[^0-9A-Za-z-]+/).filter(String), no = nums.length ? nums[nums.length - 1] : '';
  if (!no) return '';
  var spot = ''; try { spot = fdSpotInv_(po, job, no); } catch (e) {}
  if (!spot) return '';
  var st = jfSpotState_(no, fdSpotQbId_(po, job, no), false);   // v163 - by its kept id; 'replaced' is the job's new invoice
  return st === 'voided' || st === 'deleted' ? st : '';
}
/* v161 - THE KEPT RECORDS ARE SWEPT (audit 4: one per job built on the spot stayed in the office's storage for good once the
 * job left Today). Once a day, from the five-minute timer: anything past JF_.DONE_DAYS goes. */
function jfDoneSweep_() {
  var c = CacheService.getScriptCache(); if (c.get('jfDoneSweep')) return 0;
  c.put('jfDoneSweep', '1', 43200);
  var props = PropertiesService.getScriptProperties(), all = props.getProperties(), n = 0;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('jfDone_') !== 0) return;
    var o = null; try { o = JSON.parse(all[k]); } catch (e) {}
    var t = o && o.at ? new Date(o.at).getTime() : NaN;
    if (!o || isNaN(t) || Date.now() - t > JF_.DONE_DAYS * 86400000) { try { props.deleteProperty(k); n++; } catch (e) {} }
  });
  return n;
}
/* v157 - the built invoice as QuickBooks has it NOW: Paul may have changed it during his check, the customer may have
 * paid. The crew show the customer this total. Gone from QuickBooks -> forgotten here (the PO Log keeps its number, so
 * the job reads "already invoiced"); QuickBooks not answering -> as it was kept. */
function jfLive_(po, job, done) {
  if (!done || !done.built || !done.qbId) return done;
  var inv = null;
  try { inv = (qboQuery_("select * from Invoice where Id = '" + String(done.qbId).replace(/\D/g, '') + "'").Invoice || [])[0] || null; }
  // v162 - QuickBooks did not answer: the kept invoice, SAID to be unchecked, with when QuickBooks was last read (audit 5: the
  // phone showed it as checked, and it could be sent)
  catch (e) { return Object.assign({}, done, { unchecked: true, checkedAt: String(done.liveAt || done.at || '') }); }
  if (!inv) { try { PropertiesService.getScriptProperties().deleteProperty('jfDone_' + fdKey_(po, job)); } catch (e) {} return null; }
  var total = jfR2_(inv.TotalAmt), bal = inv.Balance == null ? total : jfR2_(inv.Balance), built = done.builtTotal != null ? Number(done.builtTotal) : Number(done.total);
  var live = { inv: String(inv.DocNumber || done.inv), total: total, balance: bal, paid: total > 0 && bal <= 0.005,
    voided: jfVoided_(inv), changed: Math.abs(total - built) > 0.005, builtTotal: built,
    bill: jfBill_(inv) || done.bill || null,   // v159 - the breakdown as QuickBooks has it now (Paul may have changed it in his check)
    liveAt: new Date().toISOString(), txnDate: String(inv.TxnDate || '') };   // v161 - when QuickBooks was read, and the date it gave
  // v162 - only these fields change, on the record as it is NOW (audit 5: a copy filed during the read was written over)
  var saved = null; try { saved = jfDoneEdit_(po, job, function (cur) { return Object.assign(cur, live); }); } catch (eL) {}   // v163 - busy: shown, saved next time
  return Object.assign({}, saved || done, live, { checkedAt: live.liveAt });
}
function jfWaitGet_(po, job) { try { var v = PropertiesService.getScriptProperties().getProperty(jfKey_(po, job)); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function jfWaitDrop_(po, job) { try { PropertiesService.getScriptProperties().deleteProperty(jfKey_(po, job)); } catch (e) {} }
function jfWaitSet_(po, job, user, p, res) {
  try {
    var o = { at: new Date().toISOString(), po: po, jobSite: job || res.jobSite, by: (user.role === 'admin' && p.by) ? String(p.by) : (user.name || user.email), byEmail: user.email,
      items: (p.items || []).slice(0, 300), added: (p.added || []).slice(0, 100), reason: res.reason, question: res.question || '', choices: res.choices || [],
      crewReason: 'Paul will finish this invoice.' };
    if (res.weakInv) o.weakInv = String(res.weakInv);                // v159 - the invoice Paul is asked to look at
    // v158 - Paul's own tap that stopped again keeps what the crew sent, when, and who sent it: their changes stay theirs
    var prev = user.role === 'admin' ? jfWaitGet_(po, job) : null;
    if (prev && lc_(prev.byEmail) !== lc_(user.email)) { o.at = prev.at; o.by = prev.by; o.byEmail = prev.byEmail; o.items = prev.items || []; o.added = prev.added || []; if (prev.cut) o.cut = true;
      // v159 - and keeps HIS screen too (audit 3: he put the wire back to 30 m, the build stopped again, he answered from
      // Today and the crew's 300 m was built): Today's Build it now builds what his screen showed
      if (Array.isArray(p.items) && !p.fromWait) o.paul = { at: new Date().toISOString(), items: p.items.slice(0, 300).map(function (x) { return { k: x.k, qty: x.qty, was: x.was }; }),
        added: (p.added || []).slice(0, 100).map(function (a) { return { sku: a.sku, qty: a.qty, name: a.name, uom: a.uom }; }) };
      else if (prev.paul) o.paul = prev.paul;
    }
    var s = JSON.stringify(o);
    // v159 - too big to keep both: his screen goes first, and Today says to open his parts screen to build it
    if (s.length > 7500 && o.paul) { delete o.paul; o.paulCut = true; s = JSON.stringify(o); }
    // v157 - a property holds about 9 KB: a record cut short could not be read back, and the job never showed on Today
    if (s.length > 7500) { o.items = []; o.added = []; o.cut = true; o.reason = String(o.reason || '') + ' (The crew\'s part quantities were too many to keep: check the parts before you build it.)'; s = JSON.stringify(o); }
    if (s.length > 7500) { o.reason = String(o.reason || '').slice(0, 1500); o.question = String(o.question || '').slice(0, 600); o.choices = (o.choices || []).slice(0, 4); s = JSON.stringify(o); }
    PropertiesService.getScriptProperties().setProperty(jfKey_(po, job), s);
  } catch (e) {}
}

/* For Today: the on-the-spot invoices waiting for Paul (a customer to pick, a rate or a price to set). */
function jfWaiting_() {
  var props = PropertiesService.getScriptProperties().getProperties(), out = [];
  Object.keys(props).forEach(function (k) {
    if (k.indexOf('jf_') !== 0) return;
    try { var o = JSON.parse(props[k]); if (Date.now() - new Date(o.at).getTime() > JF_.WAIT_DAYS * 86400000) return;
      if (o.po && jfPaulOnly_(o.po)) return;                          // v159 - marked "I invoice it myself" since: not on Today (kept, if he takes the mark off)
      out.push({ po: o.po, jobSite: o.jobSite, at: o.at, by: o.by, reason: o.reason, question: o.question, choices: o.choices || [],
        paul: !!(o.paul && Array.isArray(o.paul.items)), paulCut: !!o.paulCut }); } catch (e) {}
  });
  return out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
}
/* action "jobFinishAnswer" (admins): build a stopped one now - with the customer Paul picked, or again after he
 * set the missing rate or price - from the quantities the crew confirmed. "drop" lets it go (he will invoice it
 * himself). */
function jobFinishAnswer_(user, p) {
  requireAdmin_(user);
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim(), w = jfWaitGet_(po, job);
  if (p.drop) { jfWaitDrop_(po, job); log_(user, 'jobFinishDrop', job, po, 'left for Paul to invoice himself'); try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {} return { dropped: true }; }
  if (!w) throw new Error('Nothing is waiting for this job.');
  // v158 - from Paul's own parts screen, what it shows goes with his answer (audit 2: the card's buttons built the crew's
  // numbers and left his corrections behind); from Today, the crew's own tap as they sent it (fromWait)
  // v159 - from Today, HIS last screen when the build he tapped himself stopped again (it is the crew's changes he kept plus
  // his own), else the crew's tap as they sent it
  var screen = Array.isArray(p.items), own = !screen && lc_(w.byEmail || '') === lc_(user.email), his = !screen && !own && w.paul && Array.isArray(w.paul.items);
  return jobFinish_(user, { po: po, jobSite: job || w.jobSite, items: screen ? p.items : his ? w.paul.items : w.items,
    added: screen ? (p.added || []) : his ? (w.paul.added || []) : w.added, fromWait: !screen && !his && !own,
    customerId: p.customerId || '', by: w.by || '', weakOk: w.weakInv || '', reqId: 'ans' + Utilities.getUuid().slice(0, 8) });
}
/* action "jfSettings" (admins): read, or set, the switch and the pay details the crew show. */
function jfSettings_(user, p) {
  requireAdmin_(user);
  var props = PropertiesService.getScriptProperties(), ch = [];
  if (p && p.on !== undefined) { props.setProperty(JF_.ON, p.on ? '1' : '0'); ch.push(p.on ? 'switched ON' : 'switched off'); }
  if (p && p.etransfer !== undefined) {
    var e = String(p.etransfer || '').trim(); if (e && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new Error('That e-transfer address does not look like an email.');
    props.setProperty(JF_.ETRANSFER, e || JF_.ETRANSFER_DEFAULT); ch.push('e-transfer ' + (e || JF_.ETRANSFER_DEFAULT));
  }
  if (p && p.card !== undefined) {
    var c = String(p.card || '').trim(); if (c && !/^https:\/\/[^\s]+$/.test(c)) throw new Error('The card payment page must be an https:// link.');
    props.setProperty(JF_.CARD, c || JF_.CARD_DEFAULT); ch.push('card page set');
  }
  if (ch.length) log_(user, 'jfSettings', '', '', ch.join(' · '));
  var pay = jfPay_();
  return { on: jfOn_(), etransfer: pay.etransfer, card: pay.card, phones: jfSeenAll_(), minApp: JF_.MIN_APP };
}
/* v161 - WHICH COPY OF THE APP EACH PERSON'S PHONE RUNS (audit 4: the office was told on every call and kept none of it, so
 * nobody could say whether a phone had updated before the switch goes on). One line a person, written when it changes and
 * at most once an hour otherwise (the cache says when it was written last). */
function jfSeen_(user, appV) {
  var v = Number(appV) || 0; if (!v || !user || !user.email || user.email === 'system') return;
  var c = CacheService.getScriptCache(), ck = 'appSeen_' + jfHash_(lc_(user.email));
  if (c.get(ck) === String(v)) return;
  PropertiesService.getScriptProperties().setProperty('APPV_' + lc_(user.email).slice(0, 80), JSON.stringify({ v: v, at: new Date().toISOString(), name: String(user.name || '').slice(0, 60) }));
  c.put(ck, String(v), 3600);
}
function jfSeenAll_() {
  var all = PropertiesService.getScriptProperties().getProperties(), out = [];
  Object.keys(all).forEach(function (k) {
    if (k.indexOf('APPV_') !== 0) return;
    try { var o = JSON.parse(all[k]); out.push({ email: k.slice(5), name: o.name || '', v: Number(o.v) || 0, at: o.at || '', ok: (Number(o.v) || 0) >= JF_.MIN_APP }); } catch (e) {}
  });
  return out.sort(function (a, b) { return a.at < b.at ? 1 : -1; });
}

/* v159 - action "jfSent" { po, jobSite, how: 'text' | 'email' | 'picture', to, at, shown, copied } - the breakdown went to the
 * customer from this person's own phone (Paul, 30 Nov: "the crew can show or text/email the customer the breakdown ... As long
 * as the office gets a copy too and ensure that everything was done properly"). Nothing is sent from here.
 * v161 (audit 4) - WHAT THE PHONE SHOWED, AS IT SHOWED IT. The office used to write its copy from its own last read of the
 * invoice, so a change Paul made after the crew showed it went into the log as what the customer saw. The phone now sends
 * the total, the lines and the very words (shown); an older copy of the app sends none, and then the office's own lines are
 * kept and said to be. The time is when it was sent (at), and a copy that came late says so. A copy is never turned away for
 * want of the job's record, nor because the shift moved off the job: it goes into the Activity Log whatever (audit 4: a
 * refused copy was dropped from the phone with no word to anyone). For a picture the person picks who it goes to on their
 * phone, so who got it cannot be known: the customer's cell copied for them to paste (copied) is said instead. */
function jfShownIn_(s) {
  if (!s || typeof s !== 'object') return null;
  var t = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, n); };
  var num = function (v) { if (v === '' || v == null) return null; var x = Number(v); return isFinite(x) ? jfR2_(x) : null; };
  var lines = (Array.isArray(s.lines) ? s.lines : []).slice(0, 40).map(function (l) { l = l || {}; return { head: t(l.head, 160), amount: num(l.amount), desc: t(l.desc, 700) }; });
  var ca = t(s.checkedAt, 40), caD = ca && !isNaN(new Date(ca)) ? new Date(ca) : null;   // v162 - when QuickBooks had it so (audit 5)
  return { inv: t(s.inv, 20), total: num(s.total), owe: num(s.owe), paid: !!s.paid, sub: num(s.sub), gst: num(s.gst), lines: lines, words: t(s.words, 6000),
           checkedAt: caD && caD.getTime() <= Date.now() + 600000 ? caD.toISOString() : '' };
}
function jfSent_(user, p) {
  p = p || {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  if (!po && !job) throw new Error('No job given.');
  // v163 - A COPY THAT WAITED ON A SHARED PHONE (audit 6: signed out with no signal, it went out on the next person's sign-in and
  // was filed as theirs). The phone says who sent it; it is filed under them, and the log says whose sign-in brought it in.
  var by = lc_(String(p.by || '').trim()), filedBy = '';
  if (by && by !== lc_(user.email) && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(by)) {
    var rec0 = null; try { rec0 = getEmployeeRecordCached_(by); } catch (eR) {}
    filedBy = user.name || user.email;
    user = { email: by, name: (rec0 && rec0.name) || String(p.byName || by).slice(0, 80), role: rec0 && rec0.role === 'admin' ? 'admin' : 'employee' };
  }
  var onJob = jfMayFinish_(user, po, job), done = jfDoneGet_(po, job), sh = jfShownIn_(p.shown);
  var how = p.how === 'email' ? 'email' : p.how === 'picture' ? 'picture' : 'text', to = String(p.to || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  var copied = String(p.copied || '').replace(/[^0-9+()\-.\s]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  var atD = (p.at && !isNaN(new Date(p.at))) ? new Date(p.at) : new Date();
  if (atD.getTime() > Date.now() + 600000) atD = new Date();                    // a phone clock far ahead: now
  var at = atD.toISOString(), who = user.name || user.email;
  // the same copy told again (no signal the first time): kept once
  var cache = null, dupKey = 'jfSent_' + jfHash_(lc_(user.email) + '|' + poKeyV_(po || job) + '|' + at + '|' + how + '|' + to);
  try { cache = CacheService.getScriptCache(); if (cache.get(dupKey)) return { sent: (done && done.sent) || [], repeat: true }; } catch (e) {}
  var list = done && Array.isArray(done.sent) ? done.sent : [];
  if (list.some(function (x) { return x.at === at && x.how === how && x.to === to && x.by === who; })) return { sent: list, repeat: true };
  var $ = jfMoney_, invNo = String((sh && sh.inv) || (done && done.inv) || ''), shownTotal = sh && sh.total != null ? sh.total : (done ? done.total : null);
  var kept = !!(done && done.built && onJob);
  if (kept) {
    var ent = { how: how, to: to, at: at, by: who, inv: invNo, total: shownTotal };
    if (copied) ent.copied = copied;
    // v162 - onto the record as it is NOW, under the lock (audit 5: a QuickBooks read of the same job wrote this copy over)
    var dupe = false;
    var saved = jfDoneEdit_(po, job, function (cur) {
      if (!cur.built) return null;
      var l = Array.isArray(cur.sent) ? cur.sent : [];
      if (l.some(function (x) { return x.at === at && x.how === how && x.to === to && x.by === who; })) { dupe = true; return null; }
      cur.sent = l.concat([ent]).slice(-10); return cur; });
    if (dupe) { var again = jfDoneGet_(po, job); return { sent: (again && again.sent) || list, repeat: true }; }
    if (saved) done = saved; else kept = false;
  }
  var body = '';
  if (sh) {
    var shownLines = sh.lines.map(function (l) { return l.head + ': ' + $(l.amount) + (l.desc ? '\n    ' + l.desc : ''); });
    var tot = 'Subtotal ' + $(sh.sub) + ', GST ' + $(sh.gst) + ', total ' + $(sh.total)
      + (sh.paid ? ', paid' : (sh.owe != null && sh.total != null && sh.owe < sh.total - 0.005 ? ', still owing ' + $(sh.owe) : ''));
    body = how === 'picture' ? 'The picture showed:\n' + shownLines.concat([tot]).join('\n') + '\nThe words sent with it:\n' + sh.words : 'The words:\n' + sh.words;
  } else {
    // an older copy of the app said nothing of what it showed: the office's own lines for the invoice, said to be
    var m = null; try { m = done && done.bill ? jfMsg_(done, who) : null; } catch (e) {}
    var pic = how === 'picture' && done && done.bill ? (done.bill.lines || []).map(function (l) { return l.name + (l.labour ? ' ' + jfQ_(l.qty) + ' h x ' + jfMoney_(l.rate) : '') + ': ' + jfMoney_(l.amount); })
        .concat(['Subtotal ' + jfMoney_(done.bill.sub) + ', GST ' + jfMoney_(done.bill.gst) + ', total ' + jfMoney_(done.bill.total)]).join('\n') : '';
    body = m ? (how === 'email' ? 'The words:\nSubject: ' + m.subject + '\n' + m.email : how === 'picture' ? 'The picture showed:\n' + pic + '\nThe words sent with it:\n' + m.share : 'The words:\n' + m.sms) : '';
    body += (body ? '\n' : '') + '(This copy of the app did not say what it showed: these are the office\'s own lines for the invoice when the copy came in.)';
  }
  var head = how === 'picture'
    ? 'shared a picture of the breakdown of invoice #' + invNo + ' (' + $(shownTotal) + ') from their phone. They pick who it goes to on the phone, so the app cannot see who got it'
      + (copied ? '; the customer\'s cell, ' + copied + ', was copied for them to paste' : '') + '.'
    : (how === 'email' ? 'emailed' : 'texted') + ' the breakdown of invoice #' + invNo + ' (' + $(shownTotal) + ') to '
      + (to || (how === 'email' ? 'an address typed on the phone' : 'a number typed on the phone')) + (how === 'email' ? ', with a copy to ' + JF_.OFFICE_COPY : '') + '.';
  var notes = [], tz = Session.getScriptTimeZone() || 'America/Edmonton', lag = Date.now() - atD.getTime();
  if (lag > 120000) notes.push('Sent ' + Utilities.formatDate(atD, tz, 'MMM d \'at\' h:mm a') + '; this copy reached the office ' + Utilities.formatDate(new Date(), tz, 'MMM d \'at\' h:mm a') + ', when the phone had signal.');
  // v162 - when each side read it, never a guess at when it changed (audit 5: a phone with no signal showed its own older copy,
  // and the note said the invoice "changed after this phone showed it" when it had changed before)
  if (sh && done && done.total != null && shownTotal != null && Math.abs(Number(done.total) - shownTotal) > 0.005) {
    var whenD = function (iso) { var d = iso ? new Date(iso) : null; return d && !isNaN(d) ? Utilities.formatDate(d, tz, 'MMM d \'at\' h:mm a') : ''; };
    notes.push('QuickBooks read ' + $(done.total) + ' for this invoice when the office last looked' + (whenD(done.liveAt) ? ' (' + whenD(done.liveAt) + ')' : '')
      + '; the phone showed ' + $(shownTotal) + (whenD(sh.checkedAt) ? ', as QuickBooks had it on ' + whenD(sh.checkedAt) : '') + '.');
  }
  if (filedBy) notes.push('It waited on a shared phone, and reached the office from ' + filedBy + '\'s sign-in.');   // v163
  if (!onJob) notes.push('This person has no hours on this job.');
  if (!done || !done.built) notes.push('The office no longer keeps this job\'s on-the-spot record, so this copy is in the Activity Log only.');
  try { log_(user, 'jfSent', job || (done && done.jobSite) || '', po, head + ' ' + body + (notes.length ? '\n(' + notes.join(' ') + ')' : '')); } catch (e) {}
  try { if (cache) cache.put(dupKey, '1', 21600); } catch (e) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  return { sent: kept ? done.sent : list, kept: kept };
}

/* v161 - TODAY KEEPS THE NEW DATE (audit 4: after a reload the card said "dated Nov 28, the day it was built" again and offered
 * the button again). Every place Today reads the date from says it: the invoice's Final drafts row, the office's copy of the
 * QuickBooks invoices (read fresh here), and the kept record with when QuickBooks was read. */
function jfDateRow_(po, job, no, inv, done) {
  var date = String((inv && inv.TxnDate) || ''); if (!date) return;
  try { qbInvoicesPost_({ email: 'system' }, { invoices: [inv], by: 'Date it today' }); } catch (eQ) {}
  try { var sh = null; fdRows_().forEach(function (x) { if (fdFinal_(x) && String(x.inv) === String(no) && (!po || poKeyV_(x.po) === poKeyV_(po)) && x.invDate !== date) { sh = sh || fdTab_(); sh.getRange(x.row, 12).setValue(date); } }); } catch (eFd) {}
  if (done) { try { var tot = jfR2_(inv.TotalAmt);
    jfDoneEdit_(po, job, function (cur) {   // v162 - on the record as it is now (audit 5)
      cur.txnDate = date; cur.liveAt = new Date().toISOString(); if (tot > 0) { cur.total = tot; cur.balance = inv.Balance == null ? tot : jfR2_(inv.Balance); }
      return cur; }); } catch (eD) {} }
}
/* v159 - action "jfDateToday" (admins) { po, jobSite, inv } - Paul's rule (Oct 2026): an invoice is dated the day it is
 * actually sent. One built on the spot carries the day it was built, and the office sends it after checking it - so right
 * before he sends it, this dates it today and moves the due date with it (the customer's terms, else Net 30). Never once
 * QuickBooks says it was sent, nor once anything is paid on it: its date stays then. */
function jfDateToday_(user, p) {
  requireAdmin_(user);
  p = p || {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim(), done = jfDoneGet_(po, job), inv = null;
  var id = done && done.qbId ? String(done.qbId).replace(/\D/g, '') : '';
  if (id) inv = (qboQuery_("select * from Invoice where Id = '" + id + "'").Invoice || [])[0] || null;
  var dn = String(p.inv || (done && done.inv) || '').replace(/[^0-9A-Za-z-]/g, '');
  if (!inv && dn) inv = (qboQuery_("select * from Invoice where DocNumber = '" + dn + "'").Invoice || [])[0] || null;
  if (!inv) throw new Error('That invoice could not be found in QuickBooks.');
  var no = String(inv.DocNumber || dn), total = jfR2_(inv.TotalAmt), bal = inv.Balance == null ? total : jfR2_(inv.Balance);
  if (String(inv.EmailStatus || 'NotSet') === 'EmailSent') throw new Error('QuickBooks says invoice #' + no + ' was sent already, so its date stays.');
  if (bal < total - 0.005) throw new Error('Invoice #' + no + ' has a payment on it, so its date stays.');
  var tz = Session.getScriptTimeZone() || 'America/Edmonton', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  if (String(inv.TxnDate || '') === today) { jfDateRow_(po, job, no, inv, done); return { inv: no, date: today, same: true }; }
  var tv = String((inv.SalesTermRef && inv.SalesTermRef.value) || ''), term = JF_.TERMS[tv] != null ? tv : JF_.TERM_DEFAULT, due = jfAddDays_(today, JF_.TERMS[term]);
  var r = qboApi_('post', 'invoice', { Id: String(inv.Id), SyncToken: String(inv.SyncToken == null ? '0' : inv.SyncToken), sparse: true, TxnDate: today, DueDate: due });
  var back = (r && r.Invoice) || {};
  jfDateRow_(po, job, no, back.Id ? back : Object.assign({}, inv, { TxnDate: today, DueDate: due }), done);
  try { log_(user, 'jfDateToday', job, po, 'invoice #' + no + ' dated ' + today + ' (was ' + (inv.TxnDate || '?') + '), due ' + due); } catch (e) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  return { inv: no, date: String(back.TxnDate || today), was: String(inv.TxnDate || ''), due: String(back.DueDate || due) };
}
