/* =====================================================================================================================
 * v170 - THE OFFICE WATCHES EVERY INVOICE ITSELF  (audit 7; Paul, 7 Dec 2026: "Audit all these mistakes and make sure
 * they never happen again. for any future invoices." ... "Fix it all")
 *
 * What went wrong on Dec 7: Claude's report of a draft (jobInvoiced) had not reached the app on any of the 10 builds since
 * Nov 19, so the markup step waited (Christina Parkinson, #210); the builder wrote its working notes - the cost and the
 * supplier - in the QuickBooks memo, which prints on customer statements, and our job line in the customer message, which
 * prints on the invoice; and a draft finished by hand kept "INITIAL DRAFT" in its memo - the words the final-draft task
 * reads as "the markup is not on yet".
 *
 * Now the office reads QuickBooks itself every 5 minutes (keepWarm -> fdSweep_ -> iwSweep_), every invoice changed since
 * its last look, and treats each the same way whoever built or finished it - Claude, the hourly backup, or Paul by hand:
 *  - the job: the memo or the customer message STARTS with "Job <PO>", or the PO Log carries the number (same customer);
 *  - the memo: the job line and, on a draft at cost, "INITIAL DRAFT - NOT FOR SENDING" - nothing else. Anything more
 *    (costs, suppliers, notes on the hours) is first saved on the job ("Invoice notes" tab of the price list, shown to
 *    the office on the job sheet), then taken out;
 *  - the customer message: our own lines (the job line, INITIAL DRAFT wording) come out; words Paul typed stay;
 *  - a draft whose parts already carry the markup (finished by hand) loses "INITIAL DRAFT", so nothing marks it up again;
 *  - a draft that became final is dated today on its terms, once, and its lines carry the day when the hours were one day;
 *  - the first half of "Build final draft now" is handed to the final draft the moment it is in QuickBooks, and a plain
 *    Build Initial Draft is answered on the Final drafts tab ("initial built") with its number on the PO Log;
 *  - every invoice gets a ready-to-send check for the job sheet; one that goes out with a warning open goes to Neo.
 * It never changes an amount, a line's wording or the markup, never touches an invoice with a payment on it, and on its
 * own timer never writes to an invoice made more than 14 days ago. A sent invoice only ever has its memo cleaned, in the
 * 3 days after it went out. A save someone else made a moment before (QuickBooks' version check) is never reported as a
 * failure: the invoice is simply looked at again on the next round.
 * ===================================================================================================================== */
var IW_ = {
  SINCE: 'IW_SINCE', LIVE: 'IW_LIVE_AT', PRUNED: 'IW_PRUNED', STATE: 'iwInv_',
  NOTES_TAB: 'Invoice notes', NOTES_HEADERS: ['Saved at', 'PO', 'Job', 'Invoice', 'From', 'Note'],
  FIRST_HOURS: 48, TREAT_DAYS: 14, SENT_DAYS: 3, KEEP_DAYS: 45, MARGIN_MIN: 10, BUDGET_MS: 200000,
  ITEM_J: '23', ITEM_A: '85'
};
var IW_RUN_ = { hours: {}, mi: {} };   // read once per execution
var IW_JOB_RE_ = /^\s*job\s*(?:no\.?\s*|#\s*)?:?\s*([RCIM])\s?-?(\d{5,})(?![0-9A-Za-z])/i;

function iwTz_() { return Session.getScriptTimeZone() || 'America/Edmonton'; }
function iwToday_() { return Utilities.formatDate(new Date(), iwTz_(), 'yyyy-MM-dd'); }
function iwNow_() { return Utilities.formatDate(new Date(), iwTz_(), 'yyyy-MM-dd HH:mm'); }
function iwMs_(iso) { var t = new Date(String(iso || '')).getTime(); return isNaN(t) ? 0 : t; }
function iwNear_(a, b, tol) {
  if (a == null || b == null || a === '' || b === '') return false;
  var x = Number(a), y = Number(b);
  return !isNaN(x) && !isNaN(y) && Math.abs(x - y) <= (tol == null ? 0.011 : tol);
}
function iwShort_(ymd) {
  var a = String(ymd || '').split('-').map(Number);
  return a.length === 3 && a[0] ? Utilities.formatDate(new Date(a[0], a[1] - 1, a[2], 12), iwTz_(), 'MMM d') : String(ymd || '');
}
function iwMoney_(n) { return '$' + jfR2_(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
function iwCm_(inv) { return String((inv && inv.CustomerMemo && inv.CustomerMemo.value) || ''); }
function iwSent_(inv) { return String(inv.EmailStatus || 'NotSet') === 'EmailSent' || !!(inv.DeliveryInfo && inv.DeliveryInfo.DeliveryTime); }
function iwPaid_(inv) { var t = jfR2_(inv.TotalAmt), b = inv.Balance == null ? t : jfR2_(inv.Balance); return b < t - 0.005; }
function iwVoid_(inv) { return jfR2_(inv.TotalAmt) === 0 && /\bvoid/i.test(String(inv.PrivateNote || '')); }
function iwCreated_(inv) { return iwMs_(inv && inv.MetaData && inv.MetaData.CreateTime); }
function iwUpd_(inv) { return String((inv && inv.MetaData && inv.MetaData.LastUpdatedTime) || ''); }
function iwInitialMemo_(pn) { return /initial\s+draft/i.test(String(pn || '')); }
function iwPermitWords_(mk) { return mk && mk.permit > 0 ? ', and the ' + iwMoney_(mk.permit) + ' permit at cost' : ''; }   // v172

/* ---------------- which job an invoice is ---------------- */
function iwRow_(po) {
  var map = {}; try { map = poFillMap_() || {}; } catch (e) { return null; }
  var k = String(po || '').trim().toUpperCase();
  if (map[k]) return map[k];
  var want = poKeyV_(po), hit = null;
  Object.keys(map).some(function (x) { if (poKeyV_(x) === want) { hit = map[x]; return true; } return false; });
  return hit;
}
function iwWords_(s) {
  var STOP = { the: 1, and: 1, inc: 1, ltd: 1, company: 1, services: 1, service: 1, corp: 1, electric: 1, electrical: 1, owner: 1 };
  return lc_(String(s || '').replace(/\([^)]*\)/g, ' ')).split(/[^a-z0-9]+/).filter(function (w) { return w.length >= 3 && !STOP[w]; });
}
function iwSameCust_(inv, row) {
  var cw = iwWords_(inv && inv.CustomerRef && inv.CustomerRef.name), rw = iwWords_(String(row.contact || '') + ' ' + String(row.company || ''));
  return cw.some(function (w) { return rw.indexOf(w) >= 0; });
}
/* { po, how } - the memo or the customer message STARTS with the job (every builder writes it so), or the PO Log carries
 * this number for one job whose customer is this invoice's. An invoice that only MENTIONS a job is not that job's (audit
 * 7, gap 5: #214 for C26214 noting "Paul was on R26210 that afternoon" would have been taken for R26210's). */
function iwPoOf_(inv) {
  var m = IW_JOB_RE_.exec(String(inv.PrivateNote || '')) || IW_JOB_RE_.exec(iwCm_(inv));
  if (m) return { po: (m[1] + m[2]).toUpperCase(), how: 'memo' };
  var doc = String(inv.DocNumber || '').trim(), by = '';
  try { by = (jfLog_().claimed || {})[doc] || ''; } catch (e) {}
  if (by) { var row = iwRow_(by); if (row && iwSameCust_(inv, row)) return { po: poKeyV_(by), how: 'log' }; }
  return null;
}

/* ---------------- what is on it ---------------- */
function iwLines_(inv) {
  var out = { labour: [], parts: [], permits: [], odd: [], items: [] };
  (inv.Line || []).forEach(function (l) {
    if (l.DetailType === 'SubTotalLineDetail') return;
    if (l.DetailType !== 'SalesItemLineDetail') { out.odd.push(l); return; }
    out.items.push(l);
    var d = l.SalesItemLineDetail || {}, ir = d.ItemRef || {}, id = String(ir.value || ''), nm = String(ir.name || '');
    if (id === IW_.ITEM_J || id === IW_.ITEM_A || /\blabou?r\b|apprentice|journeyman/i.test(nm)) out.labour.push(l);
    else if (/^\s*(electrical\s+)?permit\b/i.test(String(l.Description || ''))) out.permits.push(l);
    else out.parts.push(l);
  });
  return out;
}
/* The job's parts as the app worked them out at the tap (the "Materials invoiced" tab): each part's unit cost and its
 * price with the markup, the tier, and the permit at cost. null when none was saved. */
function iwMi_(po, job) {
  var k = invlKey_(po, job);
  if (IW_RUN_.mi[k] !== undefined) return IW_RUN_.mi[k];
  var out = null, num = function (x) { return x === '' || x == null || isNaN(Number(x)) ? null : Number(x); };
  try {
    var sh = plTab_(MI_TAB, MI_HEADERS), last = sh.getLastRow();
    if (last >= 2) sh.getRange(2, 1, last - 1, MI_HEADERS.length).getValues().forEach(function (r) {
      if (invlKey_(String(r[1] || '').trim(), String(r[2] || '')) !== k) return;
      out = out || { lines: [], cost: 0, price: 0, permits: 0, tier: null };
      if (isPermitSku_(r[6])) { out.permits += num(r[10]) || 0; return; }
      out.lines.push({ qty: Number(r[3]) || 0, desc: String(r[5] || ''), uc: num(r[9]), lc: num(r[10]), up: num(r[12]), lp: num(r[13]) });
      out.cost += num(r[10]) || 0; out.price += num(r[13]) || 0;
      if (out.tier == null && num(r[11]) != null) out.tier = num(r[11]);
    });
  } catch (e) { out = null; }
  if (out) { out.cost = jfR2_(out.cost); out.price = jfR2_(out.price); out.permits = jfR2_(out.permits); }
  IW_RUN_.mi[k] = out;
  return out;
}
/* Is the markup on the parts? Each parts line's unit price against the costs saved at the tap:
 *  none (no parts) | unknown (nothing saved to compare) | cost (every part at cost) | marked (every part carries the
 *  markup, or the final draft's one materials line) | partly (some do, some do not) | twice (marked up twice) |
 *  unclear (prices changed since the list: Paul's corrections - the final draft marks them up as they stand). */
function iwMarkup_(L, mi) {
  if (!L.parts.length) return { state: 'none' };
  if (!mi || !mi.lines.length) return { state: 'unknown' };
  var t = (mi.tier != null ? Number(mi.tier) : 43) / 100, now = 0;
  L.parts.forEach(function (l) { now += jfR2_(l.Amount); });
  // v172 - several lines that add up to the saved cost ARE at cost, whatever each line holds: the office's initial draft puts the
  // consumables on one Misc. line, which matches no single part on the list. The same for a total that is the cost with the markup.
  if (L.parts.length > 1 && mi.cost > 0) {
    if (iwNear_(now, mi.cost, 0.02)) return { state: 'cost', cost: mi.cost, price: jfR2_(now), tier: Math.round(t * 100) };
    var tol = Math.max(0.05, 0.006 * L.parts.length);
    if (iwNear_(now, jfR2_(mi.cost * (1 + t)), tol) || iwNear_(now, mi.price, tol)) return { state: 'marked', cost: mi.cost, price: jfR2_(now), tier: Math.round(t * 100) };
  }
  if (L.parts.length === 1) {
    var p0 = L.parts[0], a0 = jfR2_(p0.Amount), q0 = Number((p0.SalesItemLineDetail || {}).Qty) || 0;
    var all = jfR2_(jfR2_(mi.cost * (1 + t)) + mi.permits);
    if (q0 === 1 && (iwNear_(a0, all, 0.05) || iwNear_(a0, jfR2_(mi.price + mi.permits), 0.05) || iwNear_(a0, mi.price, 0.05)) && !iwNear_(a0, mi.cost, 0.05)) {
      // v172 - the permit fee sits inside the one Materials line at cost: said apart, so $452.64 -> $1,000.36 does not read as a 121 % markup
      var inPermit = mi.permits > 0 && !iwNear_(a0, mi.price, 0.05) ? mi.permits : 0;
      return { state: 'marked', cost: mi.cost, price: jfR2_(a0 - inPermit), permit: inPermit, tier: Math.round(t * 100), one: true };
    }
  }
  var kinds = L.parts.map(function (l) {
    var d = l.SalesItemLineDetail || {}, q = Number(d.Qty) || 0, amt = jfR2_(l.Amount);
    var u = (d.UnitPrice != null && d.UnitPrice !== '') ? Number(d.UnitPrice) : (q ? amt / q : amt);
    var c = false, m = false, w = false;
    mi.lines.forEach(function (x) {
      if (x.uc != null) {
        if (iwNear_(u, x.uc)) c = true;
        if (iwNear_(u, x.uc * (1 + t))) m = true;
        if (iwNear_(u, x.uc * (1 + t) * (1 + t), 0.02)) w = true;
      }
      if (x.up != null && iwNear_(u, x.up)) m = true;
      if (q && Math.abs(q - x.qty) < 1e-6) { if (iwNear_(amt, x.lc, 0.02)) c = true; if (iwNear_(amt, x.lp, 0.02)) m = true; }
    });
    return c && !m ? 'cost' : m && !c ? 'marked' : (w && !c && !m) ? 'twice' : 'other';
  });
  var n = function (k) { return kinds.filter(function (x) { return x === k; }).length; };
  var st = n('twice') ? 'twice' : n('marked') === kinds.length ? 'marked' : n('marked') ? 'partly' : n('cost') === kinds.length ? 'cost' : 'unclear';
  return { state: st, cost: mi.cost, price: jfR2_(now), tier: Math.round(t * 100), kinds: kinds };
}
/* The hours on file for the line dates and the labour check (each person's own, rounded, as the builder bills them). */
function iwHours_(po, job) {
  var k = poKeyV_(po) || lc_(job);
  if (IW_RUN_.hours[k] !== undefined) return IW_RUN_.hours[k];
  var out = null, cache = null;
  try { cache = CacheService.getScriptCache(); var c = cache.get('iwH_' + k); if (c) out = JSON.parse(c); } catch (e) {}
  if (!out) {
    try {
      var H = jfHours_(po, job), j = 0, a = 0;
      (H.lines || []).forEach(function (l) { if (l.role === 'journeyman') j += Number(l.qty) || 0; else if (l.role === 'apprentice') a += Number(l.qty) || 0; });
      out = { days: H.days || [], oneDay: H.oneDay || '', j: j, a: a, pending: Number(H.pending) || 0, open: (H.open || []).length };
      try { if (cache) cache.put('iwH_' + k, JSON.stringify(out), 600); } catch (e2) {}
    } catch (e) { out = null; }
  }
  IW_RUN_.hours[k] = out;
  return out;
}

/* ---------------- the memo and the customer message ---------------- */
/* What the memo holds besides what is ours (the job line, its address, the draft wording, "final draft built <date>",
 * "built on the spot <date>"). '' = nothing else. */
function iwMemoRest_(pn, po, row) {
  var t = ' ' + String(pn || '') + ' ';
  if (po) t = t.replace(new RegExp('^\\s*job\\s*(?:no\\.?\\s*|#\\s*)?:?\\s*' + jfPoPat_(po) + '(?![A-Za-z0-9])', 'i'), ' ');
  var addr = String((row && row.address) || '').replace(/\s+/g, ' ').trim();
  if (addr) t = t.split(addr).join(' ');
  t = t.replace(/initial\s+draft(\s*[-–—]*\s*not\s+for\s+sending)?/ig, ' ')
       .replace(/final\s+draft\s+built\s+[A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}/ig, ' ')
       .replace(/built\s+on\s+the\s+spot\s+\d{4}-\d{2}-\d{2}/ig, ' ');
  return t.replace(/\s+/g, ' ').replace(/^[\s\-–—.:,;|]+|[\s\-–—.:,;|]+$/g, '').trim();
}
function iwMemoFor_(po, row, initial) {
  if (initial) return 'Job ' + po + ' - INITIAL DRAFT - NOT FOR SENDING';
  var addr = String((row && row.address) || '').replace(/\s+/g, ' ').trim();
  return 'Job ' + po + (addr ? ' - ' + addr : '');
}
/* The customer message, line by line: ours (a job line, the draft wording) and Paul's (everything else, kept as typed). */
function iwCmSplit_(cm) {
  var keep = [], ours = [];
  String(cm || '').split(/\r?\n/).forEach(function (l) {
    var t = l.trim();
    if (!t) { keep.push(''); return; }
    var job = IW_JOB_RE_.test(t) && t.length <= 140 && !/[!?]/.test(t);
    var draft = /^[\s\-–—.:]*initial\s+draft(\s*[-–—]*\s*not\s+for\s+sending)?[\s\-–—.:]*$/i.test(t);
    if (job || draft) ours.push(t); else keep.push(l);
  });
  return { kept: keep.join('\n').replace(/\n{3,}/g, '\n\n').replace(/^\s+|\s+$/g, ''), ours: ours };
}

/* ---------------- the notes taken out of a memo ---------------- */
function iwNotesTab_() { return plTab_(IW_.NOTES_TAB, IW_.NOTES_HEADERS); }
function iwNoteSave_(po, job, doc, from, note) {
  iwNotesTab_().appendRow([iwNow_(), String(po || ''), txt_(String(job || '')), String(doc || ''), String(from || ''), txt_(String(note || '').slice(0, 5000))]);
}
function iwNotesFor_(po) {
  var want = poKeyV_(po), out = [];
  if (!want) return out;
  try {
    var sh = iwNotesTab_(), last = sh.getLastRow(), tz = fdTz_(sh);
    if (last >= 2) sh.getRange(2, 1, last - 1, IW_.NOTES_HEADERS.length).getValues().forEach(function (r) {
      if (poKeyV_(r[1]) === want) out.push({ at: fdText_(r[0], tz), inv: String(r[3] || ''), from: String(r[4] || ''), note: String(r[5] || '') });
    });
  } catch (e) {}
  return out.slice(-6);
}

/* ---------------- the treatment ---------------- */
/* o: { po, job, row, why: timer | report | built | tap, dateIt (true: date it now if it is final), prev (its state) }
 * Returns { did:[], issue, stale, inv (as QuickBooks now has it), mk, L, sent, paid, initial, hand, finalNow, saved } */
function iwTreat_(inv, o) {
  o = o || {};
  var out = { did: [], issue: '', stale: false, inv: inv, saved: '' };
  if (!inv || !inv.Id || iwVoid_(inv)) return out;
  var po = o.po, row = o.row || iwRow_(po) || {}, job = o.job || row.company || row.contact || po;
  var pn = String(inv.PrivateNote || ''), cm = iwCm_(inv), sent = iwSent_(inv), paid = iwPaid_(inv);
  var L = iwLines_(inv), mi = iwMi_(po, job), mk = iwMarkup_(L, mi), initial = iwInitialMemo_(pn), hand = initial && mk.state === 'marked';
  var finalNow = !initial || hand, prev = o.prev || null, today = iwToday_();
  Object.assign(out, { mk: mk, L: L, mi: mi, sent: sent, paid: paid, initial: initial, hand: hand, finalNow: finalNow });
  var ageDays = (Date.now() - iwCreated_(inv)) / 86400000;
  var may = !paid && (o.why !== 'timer' || ageDays <= IW_.TREAT_DAYS);
  if (!may) return out;
  var body = { Id: String(inv.Id), SyncToken: String(inv.SyncToken == null ? '0' : inv.SyncToken), sparse: true }, n0 = 3, notes = [];
  var dateIt = false;
  if (!sent) {
    // the memo
    var rest = iwMemoRest_(pn, po, row), want = null;
    if (hand) want = iwMemoFor_(po, row, false);
    else if (rest) want = iwMemoFor_(po, row, initial);
    else if (initial && !IW_JOB_RE_.test(pn)) want = iwMemoFor_(po, row, true);
    if (want && want !== pn.trim()) { body.PrivateNote = want; if (rest) notes.push(rest); }
    // the customer message
    var sp = iwCmSplit_(cm);
    if (sp.ours.length) body.CustomerMemo = { value: sp.kept };
    // the date and the day of work: once, when it became final (Paul, 7 Dec: "edit the date as well to go on the invoice
    // date so that the net30 is more accurate"; "if the hours are only for one day, lets put the day on the invoice lines")
    var became = hand || (prev && prev.stage === 'initial') || (!prev && /final\s+draft\s+built/i.test(pn) && iwUpd_(inv).slice(0, 10) >= jfAddDays_(today, -1));
    dateIt = finalNow && !(prev && prev.dated) && (o.dateIt === true || (o.dateIt !== false && became));
    if (dateIt) {
      var tv = String((inv.SalesTermRef && inv.SalesTermRef.value) || ''), term = JF_.TERMS[tv] != null ? tv : JF_.TERM_DEFAULT, due = jfAddDays_(today, JF_.TERMS[term]);
      if (String(inv.TxnDate || '') !== today || String(inv.DueDate || '') !== due) { body.TxnDate = today; body.SalesTermRef = { value: term }; body.DueDate = due; }
      var H = iwHours_(po, job);
      if (H && H.oneDay && L.items.length && !L.odd.length && L.items.some(function (l) { return String((l.SalesItemLineDetail || {}).ServiceDate || '') !== H.oneDay; })) {
        body.Line = L.items.map(function (l) {
          var c = JSON.parse(JSON.stringify(l)); delete c.LineNum; delete c.CustomExtensions;
          if (c.SalesItemLineDetail) { delete c.SalesItemLineDetail.ItemAccountRef; c.SalesItemLineDetail.ServiceDate = H.oneDay; }
          return c;
        });
      }
    }
  } else {
    // sent: only the memo, and only in the days right after it went out (it prints on statements)
    var sentAt = iwMs_(inv.DeliveryInfo && inv.DeliveryInfo.DeliveryTime) || iwMs_(iwUpd_(inv));
    if ((Date.now() - sentAt) / 86400000 <= IW_.SENT_DAYS) {
      var rest2 = iwMemoRest_(pn, po, row);
      if (rest2 || initial) { var w2 = iwMemoFor_(po, row, false); if (w2 !== pn.trim()) { body.PrivateNote = w2; if (rest2) notes.push(rest2); } }
    }
  }
  // the words come off the invoice only once they are kept on the job
  if (notes.length && body.PrivateNote) {
    try { iwNoteSave_(po, job, String(inv.DocNumber || ''), sent ? 'statement memo (sent invoice)' : 'statement memo', notes.join(' | ')); out.saved = notes.join(' | '); }
    catch (eN) { delete body.PrivateNote; out.issue = 'its memo was left as it is: the notes in it could not be saved on the job first (' + String(eN && eN.message || eN).slice(0, 80) + ')'; }
  }
  if (Object.keys(body).length <= n0) return out;
  var back = null, total = jfR2_(inv.TotalAmt);
  var post = function (b) { return (qboApi_('post', 'invoice', b) || {}).Invoice || null; };
  try { back = post(body); }
  catch (e) {
    var m = String(e && e.message || e);
    if (/stale|synctoken|another user|working on the same/i.test(m)) { out.stale = true; return out; }   // someone saved it a moment ago
    if (body.CustomerMemo) {           // QuickBooks would not take the emptied customer message: the rest still goes in (gap 4)
      delete body.CustomerMemo;
      out.issue = 'QuickBooks would not empty the customer message - take the job line out of it by hand';
      if (Object.keys(body).length > n0) {
        try { back = post(body); }
        catch (e2) { var m2 = String(e2 && e2.message || e2); if (/stale|synctoken|another user|working on the same/i.test(m2)) { out.stale = true; out.issue = ''; return out; }
          out.issue = 'QuickBooks did not take the change (' + m2.slice(0, 160) + ')'; }
      }
    } else out.issue = 'QuickBooks did not take the change (' + m.slice(0, 160) + ')';
  }
  if (!back) return out;
  out.inv = back;
  if (body.TxnDate) out.did.push('dated ' + iwShort_(back.TxnDate || body.TxnDate) + ', due ' + iwShort_(back.DueDate || body.DueDate));
  if (body.Line) out.did.push('lines dated ' + iwShort_(body.Line[0].SalesItemLineDetail.ServiceDate) + ', the day the work was done');
  if (body.CustomerMemo && !iwCmSplit_(iwCm_(back)).ours.length) out.did.push('our job line taken out of the customer message');
  if (body.PrivateNote) out.did.push(hand ? 'INITIAL DRAFT taken out of its memo (the parts already carry the markup)' + (notes.length ? ', its notes kept on the job' : '') : notes.length ? 'statement memo cleaned (the notes are kept on the job)' : 'job line put in its memo');
  if (Math.abs(jfR2_(back.TotalAmt) - total) > 0.005) out.issue = (out.issue ? out.issue + '; ' : '') + 'its total moved from ' + iwMoney_(total) + ' to ' + iwMoney_(back.TotalAmt) + ' - check it in QuickBooks';
  if (body.CustomerMemo && iwCmSplit_(iwCm_(back)).ours.length) out.issue = (out.issue ? out.issue + '; ' : '') + 'QuickBooks kept the job line in the customer message';
  out.dated = !!body.TxnDate || (dateIt && String(back.TxnDate || '') === today);
  try { qbInvoicesPost_({ email: 'system' }, { invoices: [back], by: 'Office invoice watch' }); } catch (eQ) {}
  try { log_({ email: 'system' }, 'invoiceWatch', job, po, 'invoice #' + String(inv.DocNumber || '') + ' (' + (o.why || 'timer') + '): ' + (out.did.join('; ') || 'nothing') + (out.issue ? ' - ' + out.issue : '')); } catch (eL) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (eT) {}
  return out;
}

/* ---------------- ready to send? ---------------- */
/* Each line: ok true (✓) | false (⚠) | null (ⓘ, for information); stop = never right on an invoice that goes out (Neo is
 * told when one goes out with it); fix 'date' = the app offers Date it today. Labour against the hours on file and a rate
 * that is not the usual are Paul's call (4 h for Kate was right; $155 is his to charge), so they are never a stop. */
function iwCheck_(inv, t) {
  var items = [], add = function (ok, stop, txt, fix) { items.push({ ok: ok, stop: !!stop, t: txt, fix: fix || '' }); };
  var po = t.po, pn = String(inv.PrivateNote || ''), initial = iwInitialMemo_(pn), sent = iwSent_(inv), L = iwLines_(inv);
  var mk = iwMarkup_(L, t.mi), hand = initial && mk.state === 'marked', H = t.H || null;
  if (mk.state === 'marked') add(true, false, 'Markup on the parts, once' + (mk.cost ? ' (' + iwMoney_(mk.cost) + ' at cost → ' + iwMoney_(mk.price) + iwPermitWords_(mk) + ')' : ''));
  else if (mk.state === 'cost') add(false, true, initial ? 'Parts are still at cost - tap Build Final Draft for the markup' : 'Parts are at cost and the memo no longer says INITIAL DRAFT, so the markup would never go on');
  else if (mk.state === 'twice') add(false, true, 'Parts look marked up twice - check their prices');
  else if (mk.state === 'partly') add(false, true, 'Some parts are at cost and some already carry the markup');
  else if (mk.state === 'unclear') add(null, false, initial ? 'Part prices were changed after the parts list: the final draft marks them up as they stand' : 'Part prices differ from the parts list - check the markup');
  else if (mk.state === 'unknown') add(null, false, 'No saved parts cost to check the markup against');
  // labour, against each person's own hours on file
  var jb = 0, ab = 0, rateJ = null, other = false;
  L.labour.forEach(function (l) {
    var d = l.SalesItemLineDetail || {}, id = String((d.ItemRef && d.ItemRef.value) || ''), q = Number(d.Qty) || 0;
    if (id === IW_.ITEM_J) { jb += q; if (Number(d.UnitPrice) && Number(d.UnitPrice) !== JF_.RATE_J) rateJ = Number(d.UnitPrice); }
    else if (id === IW_.ITEM_A) ab += q; else other = true;
  });
  if (H && L.labour.length && !other) {
    var same = Math.abs(jb - H.j) < 0.01 && Math.abs(ab - H.a) < 0.01, f = function (n) { return String(Math.round(n * 100) / 100); };
    add(same ? true : null, false, same ? 'Labour matches the hours on file (' + [jb ? f(jb) + ' h journeyman' : '', ab ? f(ab) + ' h apprentice' : ''].filter(String).join(', ') + ')'
      : 'Labour billed: ' + f(jb) + ' h journeyman' + (ab || H.a ? ', ' + f(ab) + ' h apprentice' : '') + '. On file: ' + f(H.j) + ' h' + (ab || H.a ? ' and ' + f(H.a) + ' h' : '') + '. Fine if you meant it');
  }
  if (rateJ) add(null, false, 'Journeyman at ' + iwMoney_(rateJ) + '/h (the usual is $105)');
  if (H && H.pending > 0) add(null, false, String(Math.round(H.pending * 100) / 100) + ' h on this job still wait for approval (not billed)');
  // the date: a draft at cost gets it at the final draft
  if (!sent && (!initial || hand)) {
    var d = String(inv.TxnDate || ''), today = iwToday_(), tv = String((inv.SalesTermRef && inv.SalesTermRef.value) || ''), term = JF_.TERMS[tv] != null ? tv : JF_.TERM_DEFAULT;
    if (d === today) add(true, false, 'Dated today, due ' + iwShort_(inv.DueDate || jfAddDays_(d, JF_.TERMS[term])));
    else add(false, false, 'Dated ' + iwShort_(d) + ': your rule dates an invoice the day it goes out', 'date');
    if (d && inv.DueDate && String(inv.DueDate) !== jfAddDays_(d, JF_.TERMS[term])) add(false, false, 'Due ' + iwShort_(inv.DueDate) + ' does not match its terms (' + iwShort_(jfAddDays_(d, JF_.TERMS[term])) + ')', 'date');
  }
  // the customer message
  var sp = iwCmSplit_(iwCm_(inv));
  if (sp.ours.length) add(false, true, 'Our job line is in the customer message, which prints on the invoice');
  else add(true, false, sp.kept ? 'Customer message: your own words only' : 'Customer message empty');
  // the memo
  var rest = iwMemoRest_(pn, po, t.row);
  if (hand) add(false, true, 'Memo still says INITIAL DRAFT, but the parts carry the markup');
  else if (initial && sent) add(false, true, 'Memo still says INITIAL DRAFT - it prints on statements');
  else if (rest) add(false, true, 'Statement memo holds notes ("' + rest.slice(0, 50) + (rest.length > 50 ? '…' : '') + '") - it prints on statements');
  else add(true, false, initial ? 'Memo says INITIAL DRAFT - what stops a second markup' : 'Statement memo clean');
  // the day of work
  if (!initial && H && H.oneDay && L.items.length) {
    var dated = L.items.every(function (l) { return String((l.SalesItemLineDetail || {}).ServiceDate || '') === H.oneDay; });
    add(dated ? true : false, false, dated ? 'Lines dated ' + iwShort_(H.oneDay) + ', the one day worked' : 'Lines are not dated ' + iwShort_(H.oneDay) + ', the one day worked');
  }
  return { items: items, stops: items.filter(function (x) { return x.stop && x.ok === false; }).map(function (x) { return x.t; }) };
}

/* ---------------- what the office keeps about each invoice ---------------- */
function iwStateGet_(id) { try { var v = PropertiesService.getScriptProperties().getProperty(IW_.STATE + id); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function iwStatePut_(id, o) { try { PropertiesService.getScriptProperties().setProperty(IW_.STATE + id, JSON.stringify(o)); } catch (e) {} }
/* Treat one invoice, check it and keep what was found. Returns the treatment (with .check). */
function iwOne_(inv, who, why, opt) {
  opt = opt || {};
  var po = who.po, row = iwRow_(po) || {}, job = row.company || row.contact || po, prev = iwStateGet_(inv.Id);
  var lockKey = 'iwLock_' + inv.Id, cache = null;
  try { cache = CacheService.getScriptCache(); if (cache.get(lockKey) && !opt.force) return { did: [], issue: '', busy: true, inv: inv }; cache.put(lockKey, '1', 60); } catch (e) {}
  var t;
  try {
    t = iwTreat_(inv, { po: po, job: job, row: row, why: why, dateIt: opt.dateIt, prev: prev });
    if (t.stale) return t;
    var now = t.inv, H = iwPaid_(now) ? null : iwHours_(po, job);
    var chk = iwCheck_(now, { po: po, row: row, mi: t.mi, H: H });
    t.check = chk;
    var sent = iwSent_(now), st = {
      id: String(now.Id), doc: String(now.DocNumber || ''), po: po, job: job, upd: iwUpd_(now), at: iwNow_(),
      stage: (!iwInitialMemo_(now.PrivateNote)) ? 'final' : 'initial', sent: sent, paid: iwPaid_(now), total: jfR2_(now.TotalAmt),
      date: String(now.TxnDate || ''), check: chk.items, dated: (prev && prev.dated) || (t.dated ? iwToday_() : ''), neo: !!(prev && prev.neo)
    };
    // it went out with a warning open: Neo tells Paul (only for what went out after this watch was switched on)
    if (sent && !(prev && prev.sent) && chk.stops.length && !st.neo) {
      var live = Number(PropertiesService.getScriptProperties().getProperty(IW_.LIVE)) || 0;
      var sentAt = iwMs_(now.DeliveryInfo && now.DeliveryInfo.DeliveryTime) || Date.now();
      if (live && sentAt > live) st.neo = iwNeo_(now, po, job, chk.stops);
    }
    iwStatePut_(now.Id, st);
  } finally { try { if (cache) cache.remove(lockKey); } catch (e) {} }
  return t;
}
function iwNeo_(inv, po, job, stops) {
  try {
    var sh = fdCosSheet_(); if (!sh) return false;
    var doc = String(inv.DocNumber || ''), cust = String((inv.CustomerRef && inv.CustomerRef.name) || job);
    var when = iwMs_(inv.DeliveryInfo && inv.DeliveryInfo.DeliveryTime);
    sh.appendRow([iwToday_(), 'invoicing', 'Invoice #' + doc + ' (' + cust + ', ' + po + ') went out with: ' + stops.join('; '),
      iwMoney_(inv.TotalAmt) + ' with GST' + (when ? ', sent ' + Utilities.formatDate(new Date(when), iwTz_(), 'MMM d h:mm a') : '') + '. The timesheet app\'s ready-to-send check showed this before it went out.',
      '', 'Open #' + doc + ' in QuickBooks and decide whether the customer needs a corrected copy.', 'open', '', '']);
    return true;
  } catch (e) { return false; }
}
/* The job sheet's view of its invoice: the newest one the office has looked at for this PO. */
function iwForJob_(po) {
  var want = poKeyV_(po); if (!want) return null;
  var best = null, all = {};
  try { all = PropertiesService.getScriptProperties().getProperties(); } catch (e) { return null; }
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(IW_.STATE) !== 0) return;
    var o = null; try { o = JSON.parse(all[k]); } catch (e) { return; }
    if (o && poKeyV_(o.po) === want && (!best || String(o.upd) > String(best.upd))) best = o;
  });
  var notes = iwNotesFor_(po);
  if (!best && !notes.length) return null;
  return best ? { inv: best.doc, sent: !!best.sent, paid: !!best.paid, stage: best.stage, total: best.total, date: best.date, at: best.at, items: best.check || [], notes: notes }
              : { inv: '', items: [], notes: notes };
}

/* ---------------- what a build is waiting on ---------------- */
function iwWaiting_() {
  var out = {}, all = {};
  try { all = PropertiesService.getScriptProperties().getProperties(); } catch (e) { return out; }
  Object.keys(all).forEach(function (k) {
    var skip = k.indexOf('fdSkip_') === 0, init = k.indexOf('fdInit_') === 0;
    if (!skip && !init) return;
    var o = null; try { o = JSON.parse(all[k]); } catch (e) { return; }
    if (!o || !o.at || Date.now() - o.at > FD_WATCH_SECS * 1000) return;
    var key = k.slice(7), po = poKeyV_(skip ? (o.po || key) : key);
    if (!/^[RCIM]\d{5,}$/.test(po)) return;
    if (skip) { if (!o.skip || o.stage === 'final' || !o.id) return; (out[po] = out[po] || {}).skip = { key: key, rec: o }; }
    else (out[po] = out[po] || {}).init = { key: key, rec: o };
  });
  return out;
}
function iwRowFor_(rows, id) { return !!id && rows.some(function (r) { return r.req === id; }); }
function iwFdRow_(po, job, inv, result, note, reqId) {
  var mi = null; try { mi = iwMi_(po, job); } catch (e) {}
  var tax = (inv.TxnTaxDetail && inv.TxnTaxDetail.TotalTax != null) ? jfR2_(inv.TxnTaxDetail.TotalTax) : '', tot = jfR2_(inv.TotalAmt);
  fdTab_().appendRow([iwNow_(), String(po || ''), String(job || ''), String(inv.DocNumber || ''), result,
    result === 'initial built' && mi ? mi.cost : '', '', '', tax === '' ? '' : jfR2_(tot - tax), tax, tot, String(inv.TxnDate || ''), String(note || ''), String(reqId || '')]);
}
/* The first half of "Build final draft now" is in QuickBooks: the markup next - unless it was sent or finished meanwhile. */
function iwSkipFound_(po, job, inv, t, w) {
  var rec = w.skip.rec, doc = String(t.inv.DocNumber || inv.DocNumber || '');
  if (iwSent_(t.inv)) {   // gap 7: said at once, not after 30 minutes of "Step 1 of 2"
    fdStopRow_(po, job, doc, 'Invoice #' + doc + ' was sent from QuickBooks before the markup step started, so nothing was changed on it. Check its prices in QuickBooks', rec.id);
    return 'sent';
  }
  if (t.hand) {
    iwFdRow_(po, job, t.inv, 'already final', 'Finished by hand in QuickBooks: its parts already carry the markup, so it was not marked up again.' + (t.did.length ? ' The office ' + t.did.join(', ') + '.' : ''), rec.id);
    return 'hand';
  }
  if (t.mk && (t.mk.state === 'partly' || t.mk.state === 'twice')) {
    fdStopRow_(po, job, doc, 'Invoice #' + doc + (t.mk.state === 'twice' ? ' has parts that look marked up twice' : ' has some parts at cost and some already marked up') + ', so the markup was not put on. Put every part back at cost in QuickBooks, then tap Build Final Draft', rec.id);
    return 'stopped';
  }
  try { withLock_(function () { return jobInvoicedCore_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: doc, draft: true }); }); } catch (eR) {}
  var jr = { draft: true };
  try { fdAfterInvoiced_({ email: 'claude-task', role: 'admin', permissions: {} }, { po: po, jobSite: job, invoiceNo: doc, thenFinal: rec.id }, jr); } catch (eF) { jr.thenFinal = { fired: false, note: String(eF && eF.message || eF) }; }
  try { log_({ email: 'system' }, 'invoiceSkipFound', job, po, 'initial draft #' + doc + ' found in QuickBooks by the office · ' +
    (jr.thenFinal && jr.thenFinal.fired ? 'final draft started' : 'final draft not started: ' + ((jr.thenFinal && (jr.thenFinal.note || (jr.thenFinal.already ? 'already started' : ''))) || '?'))); } catch (eL) {}
  return jr.thenFinal && jr.thenFinal.fired ? 'fired' : 'notfired';
}
/* A plain Build Initial Draft is in QuickBooks: answered on the Final drafts tab, its number on the PO Log. */
function iwInitFound_(po, job, inv, t, w) {
  var rec = w.init.rec, doc = String(t.inv.DocNumber || inv.DocNumber || '');
  var note = 'Found in QuickBooks by the office.' + (t.saved ? ' Notes from the build: ' + t.saved : '');
  iwFdRow_(po, job, t.inv, 'initial built', note, rec.id || ('init' + rec.at));
  var payload = { po: po, jobSite: job, invoiceNo: doc, draft: true };
  try { var end = fdEndDateIfBlank_(po); if (end) payload.endDate = end; } catch (eE) {}
  try { if (!String(poFacts_(po).qb || '').trim()) withLock_(function () { return jobInvoicedCore_({ email: 'system' }, payload); }); } catch (eR) {}
  try { fdAfterInvoiced_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: doc }, null); } catch (eF) {}
  try { log_({ email: 'system' }, 'invoiceInitialFound', job, po, 'initial draft #' + doc + ' found in QuickBooks by the office (Claude\'s own report had not come)'); } catch (eL) {}
  return 'answered';
}

/* ---------------- the look ---------------- */
/* opt: { po (one job only), why, force } - from keepWarm every 5 minutes (all invoices changed since the last look), and
 * from finalStatus for one job while a build waits. Returns what it did. */
function iwSweep_(opt) {
  opt = opt || {};
  var out = { looked: 0, treated: 0, handed: 0, answered: 0 };
  try { if (!qboVaultGet_('QBO_REALM')) return out; } catch (e) { return out; }
  var cache = null, runKey = opt.po ? 'iw_run_' + poKeyV_(opt.po) : 'iw_run';
  try { cache = CacheService.getScriptCache(); if (!opt.force) { if (cache.get(runKey)) return out; cache.put(runKey, '1', opt.po ? 40 : 240); } } catch (e) {}
  var props = PropertiesService.getScriptProperties(), started = Date.now();
  if (!props.getProperty(IW_.LIVE)) props.setProperty(IW_.LIVE, String(started));
  var sinceMs = opt.po ? started - 6 * 3600000 : ((Number(props.getProperty(IW_.SINCE)) || 0) ? Number(props.getProperty(IW_.SINCE)) - IW_.MARGIN_MIN * 60000 : started - IW_.FIRST_HOURS * 3600000);
  var since = Utilities.formatDate(new Date(sinceMs), 'UTC', "yyyy-MM-dd'T'HH:mm:ss'-00:00'");
  var got = [];
  try { got = qboQuery_("select * from Invoice where MetaData.LastUpdatedTime >= '" + since + "' orderby MetaData.LastUpdatedTime maxresults 300").Invoice || []; }
  catch (eQ) { try { if (cache) cache.remove(runKey); } catch (e2) {} return out; }   // QuickBooks did not answer: the next look starts from the same point
  var waiting = iwWaiting_(), rows = null, byPo = {}, mark = started, cut = false;
  try { rows = fdRows_(); } catch (eR) { rows = []; }
  var want = opt.po ? poKeyV_(opt.po) : '';
  var list = [], seenInv = [];   // v172 - seenInv: what the office's copy of QuickBooks' invoices is brought up to date with
  got.forEach(function (inv) {
    if (!inv || !inv.Id || iwVoid_(inv)) return;
    var who = iwPoOf_(inv); if (!who) return;
    if (want && who.po !== want) return;
    list.push({ inv: inv, who: who });
    var w = waiting[who.po];
    if (w) {
      var created = iwCreated_(inv);
      if (w.skip && created >= w.skip.rec.at - 120000) ((byPo[who.po] = byPo[who.po] || {}).skip = byPo[who.po].skip || []).push(inv.Id);
      if (w.init && created >= w.init.rec.at - 120000) ((byPo[who.po] = byPo[who.po] || {}).init = byPo[who.po].init || []).push(inv.Id);
    }
  });
  list.forEach(function (x) {
    if (cut) return;
    if (Date.now() - started > IW_.BUDGET_MS) { cut = true; mark = iwMs_(iwUpd_(x.inv)) || mark; return; }   // the rest on the next look
    var inv = x.inv, po = x.who.po, prev = iwStateGet_(inv.Id), w = waiting[po], b = byPo[po] || {};
    var forSkip = !!(w && w.skip && b.skip && b.skip.length === 1 && b.skip[0] === inv.Id && !iwRowFor_(rows, w.skip.rec.id));
    var forInit = !!(w && w.init && b.init && b.init.length === 1 && b.init[0] === inv.Id && !iwRowFor_(rows, w.init.rec.id) && !forSkip);
    if (prev && prev.upd === iwUpd_(inv) && !forSkip && !forInit && !opt.force) return;   // nothing new since the office last looked
    out.looked++;
    var t = iwOne_(inv, x.who, opt.why || 'timer', {});
    if (t.busy || t.stale) return;
    if (!(t.did && t.did.length)) seenInv.push(t.inv || inv);   // a treated one was posted by iwTreat_ already
    if (t.did && t.did.length) out.treated++;
    var row = iwRow_(po) || {}, job = row.company || row.contact || po;
    if (forSkip) { var r1 = iwSkipFound_(po, job, inv, t, w); if (r1 === 'fired') out.handed++; else out.answered++; }
    else if (forInit) { iwInitFound_(po, job, inv, t, w); out.answered++; }
  });
  if (seenInv.length) { try { qbInvoicesPost_({ email: 'system' }, { invoices: seenInv, by: 'Office invoice watch' }); } catch (eQp) {} }
  if (!opt.po) {
    props.setProperty(IW_.SINCE, String(cut ? mark : started));
    try { iwPrune_(props); } catch (eP) {}
  }
  return out;
}
/* Once a day: forget invoices the office has not had to look at for 45 days. */
function iwPrune_(props) {
  var day = iwToday_(); if (props.getProperty(IW_.PRUNED) === day) return;
  props.setProperty(IW_.PRUNED, day);
  var all = props.getProperties(), cutoff = Date.now() - IW_.KEEP_DAYS * 86400000;
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(IW_.STATE) !== 0) return;
    var o = null; try { o = JSON.parse(all[k]); } catch (e) { props.deleteProperty(k); return; }
    if (!o || iwMs_(o.upd) < cutoff) props.deleteProperty(k);
  });
}

/* ---------------- one invoice, by its number ---------------- */
function iwByDoc_(doc) {
  doc = String(doc || '').replace(/[^0-9A-Za-z-]/g, '');
  if (!doc) return { inv: null, why: 'no number' };
  var got = qboQuery_("select * from Invoice where DocNumber = '" + doc + "'").Invoice || [];
  if (got.length !== 1) return { inv: null, why: got.length ? 'two invoices are numbered ' + doc : 'no invoice numbered ' + doc };
  return { inv: got[0] };
}
/* The job's own invoice? Its memo or customer message starts with the job, or the PO Log has the number, or (nothing of
 * another job on it) the customer is the job's. */
function iwIsJobs_(inv, po) {
  var who = iwPoOf_(inv); if (who) return who.po === poKeyV_(po);
  var row = iwRow_(po); return !!row && iwSameCust_(inv, row);
}
/* A final draft just reported built (fdCloseOut_): dated today, its day of work on its lines, memo and customer message
 * clean - the same treatment, said in the close-out note. Two callers at once: the second one waits for the next look
 * instead of reporting a failure that did not happen (gap 8). */
function iwAfterBuilt_(po, job, doc) {
  var r = { did: [], issue: '', inv: null };
  var f = null; try { f = iwByDoc_(doc); } catch (e) { r.issue = 'QuickBooks could not be reached to finish it (' + String(e && e.message || e).slice(0, 120) + ')'; return r; }
  if (!f.inv) { if (/two invoices/.test(f.why)) r.issue = f.why; return r; }
  if (!iwIsJobs_(f.inv, po)) { r.issue = 'invoice #' + doc + ' does not name job ' + po + ', so its date was left alone'; return r; }
  var t = iwOne_(f.inv, { po: poKeyV_(po), how: 'built' }, 'built', { dateIt: true });
  r.did = t.did || []; r.issue = t.stale || t.busy ? '' : (t.issue || ''); r.inv = t.inv || f.inv;
  return r;
}
/* A draft reported in (jobInvoiced): its memo and customer message are put right at once. */
function iwAfterReport_(po, job, doc) {
  var r = { did: [], issue: '' };
  try { if (!qboVaultGet_('QBO_REALM')) return r; } catch (e0) { return r; }
  try {
    var f = iwByDoc_(doc); if (!f.inv || !iwIsJobs_(f.inv, po)) return r;
    var t = iwOne_(f.inv, { po: poKeyV_(po), how: 'report' }, 'report', {});   // dated only if it became final (finished by hand)
    r.did = t.did || []; r.issue = t.stale || t.busy ? '' : (t.issue || '');
  } catch (e) { r.issue = 'QuickBooks could not be reached (' + String(e && e.message || e).slice(0, 100) + ')'; }
  return r;
}

/* ---------------- before a final draft starts (audit 7, fix 6) ---------------- */
/* { go: true } - start it; or { go: false, why, doc, note } - say why not. A draft finished by hand (its parts already
 * carry the markup) is never marked up again: its memo loses INITIAL DRAFT here, it is dated, and the answer says so. A
 * draft at cost whose memo lost INITIAL DRAFT (cleared by hand) gets the words back, so the markup does go on. */
function iwFinalGuard_(po, job, docIn) {
  var g = { go: true };
  try { if (!qboVaultGet_('QBO_REALM')) return g; } catch (e) { return g; }
  var doc = String(docIn || '').replace(/[^0-9A-Za-z-]/g, '');
  if (!doc) { try { doc = String(poFacts_(po).qb || ''); } catch (e) {} doc = doc.split(/[^0-9A-Za-z-]+/).filter(String).pop() || String(po || '').replace(/\D/g, '').slice(-3); }
  var f = null; try { f = iwByDoc_(doc); } catch (e) { return g; }   // QuickBooks did not answer: the final task's own guards decide
  if (!f.inv || !iwIsJobs_(f.inv, po)) return g;                       // the final task says what is wrong with it
  var inv = f.inv, n = String(inv.DocNumber || doc);
  if (iwSent_(inv)) return { go: false, why: 'sent', doc: n, note: 'Invoice #' + n + ' has already been sent to the customer, so a final draft would change an invoice they have. Nothing was changed' };
  if (iwPaid_(inv)) return { go: false, why: 'paid', doc: n, note: 'Invoice #' + n + ' already has a payment on it, so nothing was changed' };
  var row = iwRow_(po) || {}, jb = job || row.company || row.contact || po, L = iwLines_(inv), mk = iwMarkup_(L, iwMi_(po, jb)), initial = iwInitialMemo_(inv.PrivateNote);
  if (mk.state === 'marked') {
    var t = iwOne_(inv, { po: poKeyV_(po), how: 'tap' }, 'tap', { dateIt: true, force: true });
    // v172 - 'hand': finished by hand while its memo still said INITIAL DRAFT; 'final': it is simply the final draft already
    return { go: false, why: initial ? 'hand' : 'final', doc: n, did: t.did || [],
      note: 'Invoice #' + n + ' already has the markup on its parts (' + iwMoney_(mk.cost) + ' at cost, ' + iwMoney_(mk.price) + ' on the invoice' + iwPermitWords_(mk) + '), so it was not marked up again' +
        ((t.did || []).length ? '. The office ' + t.did.join(', ') : '') };
  }
  if (mk.state === 'twice') return { go: false, why: 'twice', doc: n, note: 'Invoice #' + n + ' has parts that look marked up twice. Put every part back at cost in QuickBooks, then tap Build Final Draft again' };
  if (mk.state === 'partly') return { go: false, why: 'partly', doc: n, note: 'Invoice #' + n + ' has some parts at cost and some already marked up. Put every part back at cost in QuickBooks (or finish it by hand), then tap again' };
  if (!initial && mk.state === 'cost') {
    try {
      var putBack = qboApi_('post', 'invoice', { Id: String(inv.Id), SyncToken: String(inv.SyncToken == null ? '0' : inv.SyncToken), sparse: true, PrivateNote: iwMemoFor_(poKeyV_(po), row, true) });
      if (putBack && putBack.Invoice && putBack.Invoice.Id) inv = putBack.Invoice;   // v172 - as QuickBooks has it now
      try { log_({ email: 'system' }, 'invoiceWatch', jb, po, 'invoice #' + n + ': INITIAL DRAFT put back in its memo before the final draft (its parts were still at cost)'); } catch (eL) {}
      g.note = 'Its memo had lost INITIAL DRAFT while every part was still at cost: the words were put back so the markup goes on';
    } catch (eP) { return { go: false, why: 'memo', doc: n, note: 'Invoice #' + n + '\'s parts are at cost but its memo no longer says INITIAL DRAFT, so the final draft would leave them at cost. Type INITIAL DRAFT in its memo in QuickBooks, then tap again' }; }
  }
  g.inv = inv;   // v172 - read a moment ago: the office's own final draft starts from it
  return g;
}

/* ---------------- the customer, settled before Claude starts (audit 7, fix 5) ---------------- */
/* null - let the builder find it as before; { id, name, how } - bill this customer; { create: true } - no customer
 * matches; { ask: true, question, choices } - Paul picks, with a button for each. pick = the id Paul tapped: kept with
 * the job as his answer, so the question is never asked again. */
function ivBillTo_(po, job, pick, user) {
  if (!po) return null;
  try { if (!qboVaultGet_('QBO_REALM')) return null; } catch (e) { return null; }
  var J = jfJob_(po, job);
  if (!J.onLog) return null;
  if (pick) {
    var c = null; jfCustomers_().forEach(function (x) { if (String(x.id) === String(pick)) c = x; });
    if (!c) throw new Error('That QuickBooks customer could not be found. Tap Build again.');
    var o = { a: c.name + ' #' + c.id, q: 'Which QuickBooks customer should the invoice for ' + po + ' go to?', stage: 'initial', at: new Date().toISOString(), by: (user && user.email) || '' };
    PropertiesService.getScriptProperties().setProperty(buildAnsKey_(po, job), JSON.stringify(o));
    try { fdAnsCell_(po, job, o.a); } catch (eC) {}
    try { log_(user || { email: 'system' }, 'buildAnswer', job, po, 'customer picked at the tap: ' + c.name + ' #' + c.id); } catch (e) {}
    return { id: String(c.id), name: c.name, how: 'Paul picked it' };
  }
  var C = jfCustomer_(J, jfAnsFor_(po, job), {});
  if (C.ask) {
    var ch = (C.choices || []).filter(function (x) { return !/^new:/.test(String(x.id)); }).slice(0, 4);
    if (ch.length < 2) return null;
    var nm = function (x) { return String(x.name || '').replace(/\s*\([^)]*\)\s*/g, ' ').replace(/[(),]/g, ' ').replace(/\s+/g, ' ').trim(); };
    return { ask: true, choices: ch.map(function (x) { return { id: String(x.id), name: String(x.name || '') }; }),
      question: (ch.length === 2 ? 'Two' : String(ch.length)) + ' QuickBooks customers could be billed for ' + po + '. Which customer should this invoice go to? (' +
        ch.map(function (x) { return nm(x) + ' #' + x.id; }).join(' or ') + ')' };
  }
  if (C.create) return { create: true, name: C.name || '' };
  return { id: String(C.id), name: String(C.name || ''), how: C.byAnswer ? 'Paul\'s answer' : 'the one QuickBooks customer matching the PO Log row' };
}
function ivBillToLine_(bt) {
  if (!bt) return '';
  if (bt.create) return '\nBILL TO: no QuickBooks customer matches this job - create one from the PO Log row' + (bt.name ? ' ("' + irSafe_(bt.name) + '")' : '') + '.';
  return '\nBILL TO: QuickBooks customer Id ' + irSafe_(bt.id) + ' "' + irSafe_(bt.name) + '" (' + irSafe_(bt.how || '') + ').';
}
/* Paul's answer typed beside the question on the Final drafts tab (column Q), when the app's answer box was not used:
 * the latest row for the job, while it is still a stop. */
function fdTabAns_(po, job) {
  var key = fdKey_(po, job), last = null;
  try { fdRows_().forEach(function (r) { if (fdKey_(r.po, r.job) === key) last = r; }); } catch (e) { return null; }
  if (!last || last.result !== 'stopped' || !last.answer) return null;
  return { a: String(last.answer).slice(0, 500), q: last.note, stage: /^init/.test(String(last.req || '')) ? 'initial' : 'final',
           at: String(last.at || '').replace(' ', 'T'), by: 'the Final drafts tab', tab: true };
}
