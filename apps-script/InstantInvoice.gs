/**
 * InstantInvoice.gs - PCW/PRO Timesheet backend (v152)
 *
 * INVOICE ON THE SPOT (Paul, 28 Nov 2026: "find ways so we can build the invoices as instant as possible as
 * the crew finishes the job, invoices should be quickly accessible for them so that we could give them the
 * option to pay up"). He chose: the crew tap Job finished and confirm the part quantities (no prices shown);
 * the office builds the FINAL invoice straight in QuickBooks through its own connection (QboVault.gs, Code.gs
 * qboApi_); the crew's phone shows the invoice number and total with e-transfer, card (Helcim) and Text it.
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
 *   number   the PO's last three digits; taken by another customer -> the highest number in use + 1.
 *   customer the PO Log's contact / company / email matched to QuickBooks; none -> created; two or more,
 *            or one of the names Paul always picks himself -> a question for Paul on Today (one tap).
 * Never sent (EmailStatus is never written), never a second invoice for a job, never a cost, markup or
 * supplier in front of the crew. A job that already has an invoice is left to Paul.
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
  BUSY_SECS: 240, REQ_SECS: 21600, WAIT_DAYS: 14
};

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

/* ---------------- the job ---------------- */
function jfJob_(po, job) {
  var row = null;
  try { row = poFillMap_()[String(po || '').trim().toUpperCase()] || null; } catch (e) {}
  var f = {}; try { f = poFacts_(po) || {}; } catch (e) {}
  row = row || {};
  return { po: String(po || '').trim(), job: String(job || row.company || row.contact || '').trim(),
           contact: String(row.contact || '').trim(), company: String(row.company || '').trim(), email: String(row.email || f.email || '').trim(),
           phone: String(row.phone || '').trim(), address: String(row.address || '').trim(), status: String(row.status || '').trim(),
           qb: String(f.qb || '').trim() };
}

/* ---------------- the parts (with costs; never sent to the crew as they are) ----------------
 * One row per part: the job's supplier receipts grouped by our SKU (else the description), their quantities
 * added and their cost averaged by quantity; then parts logged off the shelf for this job that no receipt
 * carries, at the price they were logged at. A permit fee is kept apart (at cost, never a crew line).
 * When Paul saved a parts list for the job (Build initial draft), its quantities are the starting point. */
function jfParts_(po, job) {
  var sys = jfSys_(), m = jobMaterials_(sys, { jobSite: job, poNumber: po }), map = {}, order = [], permits = [];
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
    var sq = {}, extra = [];
    (saved.items || []).forEach(function (x) {
      if (isPermitSku_(x.sku)) return;
      var isPo = !!(x.supplier || x.invoice) || x.bought != null;
      var k = keyOf(x.sku, x.desc);
      if (isPo && map[k]) sq[k] = (sq[k] || 0) + (Number(x.qty) || 0);
      else extra.push(x);
    });
    (saved.zeros || []).forEach(function (z) { var k = keyOf(z.sku, z.desc); if (z.bought !== null && map[k] && sq[k] == null) sq[k] = 0; });
    items.forEach(function (it) { if (sq[it.k] != null) it.qty = Math.max(0, sq[it.k]); });
    extra.forEach(function (x, i) {
      var nm = names[String(x.sku || '').trim().toUpperCase()];
      items.push({ k: 'S' + i + ':' + keyOf(x.sku, x.desc), sku: String(x.sku || ''), desc: String(x.desc || ''), name: nm && nm.name ? nm.name : String(x.desc || ''),
                   uom: String(x.uom || (nm && nm.unit) || ''), bought: 0, unit: x.unit == null ? (nm ? nm.price : 0) : Number(x.unit), qty: Number(x.qty) || 0, from: 'saved', sups: [], invs: [] });
    });
  }
  return { items: items, permits: permits, savedAt: saved && saved.found ? saved.savedAt : '' };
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
function jfAiNames_(names) {
  var out = {}, need = [], cache = null, keyOf = {};
  try { cache = CacheService.getScriptCache(); } catch (e) {}
  names.forEach(function (n) { keyOf[n] = 'jfnm_' + jfHash_(n); });
  var got = {}; try { if (cache && names.length) got = cache.getAll(names.map(function (n) { return keyOf[n]; })) || {}; } catch (e) {}
  names.forEach(function (n) { var v = got[keyOf[n]]; if (v) { try { out[n] = JSON.parse(v); return; } catch (e) {} } if (need.indexOf(n) < 0) need.push(n); });
  if (!need.length) return out;
  try {
    var r = geminiGenerate_({ contents: [{ parts: [{ text: JF_NAME_PROMPT_ + '\n\nINPUT:\n' + need.map(function (n, i) { return (i + 1) + '. ' + n; }).join('\n') }] }],
                              generationConfig: { temperature: 0, responseMimeType: 'application/json' } });
    var c = r && r.candidates && r.candidates[0], txt = c && c.content && c.content.parts && c.content.parts[0] && c.content.parts[0].text;
    var arr = (JSON.parse(String(txt || '{}').replace(/^```(json)?|```$/g, '')) || {}).items || [], put = {};
    arr.forEach(function (a) {
      var i = Number(a && a.i) - 1, n = need[i]; if (!n || out[n]) return;
      var nm = jfAiOk_(n, a.n); if (!nm) return;
      out[n] = { n: nm, k: /^(part|misc|tool)$/.test(a.k) ? a.k : 'part' }; put[keyOf[n]] = JSON.stringify(out[n]);
    });
    try { if (cache && Object.keys(put).length) cache.putAll(put, 21600); } catch (e) {}
  } catch (e) {}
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
function jfHours_(po, job) {
  var sys = jfSys_(), hf = jfHoursOnFile_(po, job), emps = {};
  listEmployees_(sys).employees.forEach(function (e) { emps[lc_(e.email)] = e; });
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
  return { lines: lines, open: hf.open || [], pending: jfR2_(pending), people: ppl, unknown: unknown,
           bare: j.hours > 0 && a.hours > 0 && !jDesc && !!shared };
}

/* ---------------- the customer in QuickBooks ---------------- */
function jfNorm_(s) { return lc_(s).replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(ltd|inc|corp|co|the|limited|incorporated)\b/g, ' ').replace(/\s+/g, ' ').trim(); }
function jfCustomers_() {
  var c = null; try { c = CacheService.getScriptCache().get('jfCust'); } catch (e) {}
  if (c) { try { return JSON.parse(c); } catch (e) {} }
  var list = [], start = 1;
  for (var page = 0; page < 5; page++) {
    var r = qboQuery_('select Id, DisplayName, CompanyName, PrimaryEmailAddr, PrimaryPhone, Active, Balance from Customer startposition ' + start + ' maxresults 1000');
    var got = r.Customer || [];
    got.forEach(function (x) { list.push({ id: String(x.Id), name: String(x.DisplayName || ''), company: String(x.CompanyName || ''),
      email: String((x.PrimaryEmailAddr && x.PrimaryEmailAddr.Address) || ''), phone: String((x.PrimaryPhone && x.PrimaryPhone.FreeFormNumber) || ''),
      active: x.Active !== false, balance: Number(x.Balance) || 0 }); });
    if (got.length < 1000) break; start += 1000;
  }
  try { CacheService.getScriptCache().put('jfCust', JSON.stringify(list), 300); } catch (e) {}
  return list;
}
/* {id, name, email} for the bill-to, or {ask, choices} when Paul has to pick, or {create: true}. */
function jfCustomer_(J, answer) {
  var all = jfCustomers_().filter(function (c) { return c.active && !JF_.NEVER[c.id]; }), byId = {};
  all.forEach(function (c) { byId[c.id] = c; });
  var paren = /\(([^)]*)\)/.exec(J.company + ' ' + J.contact), billName = '';
  if (paren && /invoice to|bill to/i.test(paren[1])) billName = (J.company.indexOf(paren[0]) >= 0 ? J.company : J.contact).replace(paren[0], '').trim();
  if (answer) {                                                      // Paul picked one (Today, or the earlier build's answer box)
    var picked = byId[String(answer)] || all.filter(function (c) { return lc_(answer).indexOf(lc_(c.name)) >= 0 && c.name.length > 2; })
      .sort(function (x, y) { return y.name.length - x.name.length; })[0];
    if (picked) return picked;
  }
  if (billName) { var bn = all.filter(function (c) { return jfNorm_(c.name) === jfNorm_(billName); }); if (bn.length === 1) return bn[0]; }
  for (var i = 0; i < JF_.ALIAS.length; i++) if (JF_.ALIAS[i][0].test(J.company + ' ' + J.job) && byId[JF_.ALIAS[i][1]]) return byId[JF_.ALIAS[i][1]];
  var nContact = jfNorm_(J.contact), nCompany = jfNorm_(J.company), em = lc_(J.email), cand = {}, add = function (c) { cand[c.id] = c; };
  all.forEach(function (c) {
    var nn = jfNorm_(c.name), nc = jfNorm_(c.company);
    if (nContact && (nn === nContact)) add(c);
    if (nCompany && (nn === nCompany || nc === nCompany)) add(c);
    if (em && lc_(c.email) === em) add(c);
  });
  var list = Object.keys(cand).map(function (k) { return cand[k]; });
  var askAll = JF_.ASK.some(function (re) { return re.test(J.company + ' ' + J.contact) || list.some(function (c) { return re.test(c.name + ' ' + c.company); }); });
  if (list.length === 1 && !askAll) return list[0];
  if (!list.length && !askAll) return { create: true };
  var choices = list.slice(0, 4).map(function (c) { return { id: c.id, name: c.name + (c.company && c.company !== c.name ? ' (' + c.company + ')' : '') }; });
  if (!choices.length) choices = all.filter(function (c) { return JF_.ASK.some(function (re) { return re.test(c.name + ' ' + c.company) && (re.test(J.company + ' ' + J.contact)); }); })
    .slice(0, 4).map(function (c) { return { id: c.id, name: c.name }; });
  return { ask: 'Which QuickBooks customer should this invoice go to?', choices: choices };
}
function jfCreateCustomer_(J) {
  var name = (J.contact || J.company || J.job).replace(/\s*\([^)]*\)\s*/g, ' ').trim();
  var body = { DisplayName: name.slice(0, 100), Notes: 'Created from PO ' + J.po + ' by the timesheet app (invoice on the spot).' };
  if (J.company && jfNorm_(J.company) !== jfNorm_(name)) body.CompanyName = J.company.replace(/\s*\([^)]*\)\s*/g, ' ').trim().slice(0, 100);
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(J.email)) body.PrimaryEmailAddr = { Address: J.email };
  if (J.phone) body.PrimaryPhone = { FreeFormNumber: J.phone.slice(0, 30) };
  if (J.address) body.BillAddr = { Line1: J.address.slice(0, 500) };
  var r; try { r = qboApi_('post', 'customer', body); } finally { try { CacheService.getScriptCache().remove('jfCust'); } catch (e) {} }
  var c = r && r.Customer; if (!c || !c.Id) throw new Error('QuickBooks did not return the new customer.');
  return { id: String(c.Id), name: String(c.DisplayName || name), email: J.email, created: true };
}

/* ---------------- the invoice number ---------------- */
function jfSameJob_(inv, J, custId) {
  var memo = String((inv.CustomerMemo && inv.CustomerMemo.value) || '') + ' ' + String(inv.PrivateNote || '');
  if (J.po && memo.toUpperCase().indexOf(J.po.toUpperCase()) >= 0) return true;
  if (custId && inv.CustomerRef && String(inv.CustomerRef.value) === String(custId)) return true;
  var words = (J.job + ' ' + J.contact + ' ' + J.company).toLowerCase().match(/[a-z]{3,}/g) || [], stop = { the: 1, and: 1, inc: 1, ltd: 1, company: 1, services: 1, invoice: 1, that: 1, name: 1 };
  var cn = String((inv.CustomerRef && inv.CustomerRef.name) || '').toLowerCase();
  return words.some(function (w) { return !stop[w] && new RegExp('\\b' + w + '\\b').test(cn); });
}
function jfNumber_(J, custId) {
  var want = String(J.po || '').replace(/\D/g, '').slice(-3);
  if (want) {
    var hit = (qboQuery_("select * from Invoice where DocNumber = '" + want + "'").Invoice || []);
    if (!hit.length) return { doc: want };
    var mine = hit.filter(function (inv) { return jfSameJob_(inv, J, custId); });
    if (mine.length) return { existing: mine[0] };
  }
  var max = 0, start = 1;
  for (var page = 0; page < 10; page++) {
    var got = (qboQuery_('select DocNumber from Invoice startposition ' + start + ' maxresults 1000').Invoice || []);
    got.forEach(function (i) { var n = Number(String(i.DocNumber || '').replace(/\D/g, '')); if (n > max && n < 100000) max = n; });
    if (got.length < 1000) break; start += 1000;
  }
  return { doc: String(max + 1), drifted: want, why: want ? 'invoice ' + want + ' belongs to another customer' : 'the job number has no digits' };
}

/* ---------------- what the crew see ---------------- */
function jfCrew_(r) {
  var o = { po: r.po, jobSite: r.jobSite, customer: r.customer || '' };
  ['built', 'already', 'stopped', 'busy', 'off', 'open', 'inv', 'total', 'reason', 'phone', 'email', 'pay', 'at', 'by'].forEach(function (k) { if (r[k] !== undefined) o[k] = r[k]; });
  if (r.crewReason) o.reason = r.crewReason;                        // a rate or an office error stays with Paul
  return o;
}
function jfMayFinish_(user, po, job) {
  if (user.role === 'admin') return true;
  try { return (jfHoursOnFile_(po, job).entries || []).some(function (e) { return lc_(e.email) === lc_(user.email); }); } catch (e) { return false; }
}

/* action "jobFinishList": the job's parts as the crew may see them, and whether the invoice can be built now. */
function jobFinishList_(user, p) {
  JF_HF_ = {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim();
  if (!po && !job) throw new Error('No job given.');
  if (!jfMayFinish_(user, po, job)) throw new Error('Only the crew on this job, or Paul, can finish it.');
  var J = jfJob_(po, job), out = { po: po, jobSite: job || J.job, customer: J.contact || J.company || J.job, on: jfOn_() };
  var prev = jfWaitGet_(po, job);
  if (prev) out.waiting = user.role === 'admin' ? { at: prev.at, by: prev.by, reason: prev.reason, question: prev.question || '', choices: prev.choices || [], items: prev.items || [], added: prev.added || [] }
                                                : { at: prev.at, reason: prev.crewReason || 'Paul will finish this invoice.' };
  var done = jfDoneGet_(po, job); if (done) out.done = jfCrew_(done);
  if (J.qb && !done) out.already = { inv: J.qb };
  var parts = jfParts_(po, job);
  out.items = jfPublic_(parts.items); out.permit = parts.permits.length > 0;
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
      return { name: p.name, email: p.email, me: mine, role: p.rate === JF_.RATE_J ? 'journeyman' : p.rate === JF_.RATE_A ? 'apprentice' : '',
               raw: p.raw, billed: p.rounded, pending: p.pending, shifts: (mine || admin) ? p.shifts : undefined };
    }),
    lines: H.lines.map(function (l) { return { role: l.role, qty: l.qty }; }),
    noRate: H.unknown.length > 0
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
      var r = punchLock_(target, 'clockOut', pp, function () { return clockOut_(target, pp); });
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
  if (!jfMayFinish_(user, po, job)) throw new Error('Only the crew on this job, or Paul, can finish it.');
  var note = String(p.note || '').replace(/\s+/g, ' ').trim().slice(0, 500), J = jfJob_(po, job);
  var res = { po: po, jobSite: job || J.job, customer: J.contact || J.company || job, stopped: true, forPaul: true, held: true,
    crewReason: 'Sent to Paul. He checks the hours and finishes the invoice.',
    reason: (user.name || user.email) + ' says the hours need checking' + (note ? ': "' + note + '"' : '.'),
    question: 'Fix the hours on the job, then tap Build it now.' };
  jfWaitSet_(po, job, user, p, res);
  try { log_(user, 'jobFinishHold', job, po, 'hours to check' + (note ? ': ' + note : '')); } catch (e) {}
  try { CacheService.getScriptCache().remove(TODAY_.CACHE_KEY); } catch (e) {}
  return user.role === 'admin' ? res : jfCrew_(res);
}

/* action "jobFinish": build the final invoice now. p: { po, jobSite, items:[{k, qty}], added:[{sku, qty}], reqId,
 * customerId (Paul's pick, admins only) }. Answers what the crew may see; admins also get the figures. */
function jobFinish_(user, p) {
  JF_HF_ = {};
  var po = String(p.po || '').trim(), job = String(p.jobSite || '').trim(), reqId = String(p.reqId || '').slice(0, 60);
  if (!po && !job) throw new Error('No job given.');
  if (!jfOn_()) return jfCrew_({ po: po, jobSite: job, off: true, reason: 'Invoices on the spot are switched off. Paul builds this one.' });
  if (!jfMayFinish_(user, po, job)) throw new Error('Only the crew on this job, or Paul, can finish it.');
  var cache = CacheService.getScriptCache();
  if (reqId) { var was = cache.get('jfReq_' + reqId); if (was) { var w = JSON.parse(was); return user.role === 'admin' ? w : jfCrew_(w); } }
  var done = jfDoneGet_(po, job);
  if (done) return user.role === 'admin' ? done : jfCrew_(done);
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
  return user.role === 'admin' ? res : jfCrew_(res);
}

function jfBuild_(user, po, job, p) {
  var J = jfJob_(po, job), crewName = user.name || user.email;
  job = job || J.job;
  var base = { po: po, jobSite: job, customer: J.contact || J.company || job };
  if (J.qb) return Object.assign(base, { already: true, inv: J.qb, reason: 'This job already has invoice #' + J.qb + ' in QuickBooks. Paul will finish it.' });
  // 1. hours: nobody still on the clock
  var H = jfHours_(po, job);
  if (H.open.length) return Object.assign(base, { stopped: true, open: H.open.map(function (o) { return o.name; }),
    reason: H.open.map(function (o) { return o.name; }).join(' and ') + (H.open.length > 1 ? ' are' : ' is') + ' still clocked in on this job. Clock them out at the top of the Job finished screen, then build it.' });
  if (H.unknown.length) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: a billed rate needs setting first.',
    reason: H.unknown.join(', ') + ' has no billed rate that matches QuickBooks.', question: 'Set a charged rate on Team for ' + H.unknown.join(', ') + ', then tap Build it now.' });
  // 2. parts: the crew's quantities over the office's own list (costs never come from the phone)
  var P = jfParts_(po, job), byK = {};
  P.items.forEach(function (it) { byK[it.k] = it; });
  if (Array.isArray(p.items)) {
    var sent = {}; p.items.forEach(function (x) { if (x && byK[x.k]) sent[x.k] = Math.max(0, Number(x.qty) || 0); });
    P.items.forEach(function (it) { if (sent[it.k] != null) it.qty = sent[it.k]; });
  }
  (p.added || []).forEach(function (a) {
    var sku = String(a && a.sku || '').trim(); if (!sku) return;
    var row = null; try { matRows_().rows.some(function (r) { if (String(r[M_SKU - 1] || '').trim().toUpperCase() === sku.toUpperCase()) { row = r; return true; } return false; }); } catch (e) {}
    if (!row) {                                                     // not on the price list: never dropped quietly - Paul prices it
      P.items.push({ k: 'A:' + sku, sku: sku, desc: String(a.name || sku).slice(0, 200), name: String(a.name || sku).slice(0, 200), uom: String(a.uom || '').slice(0, 20),
                     unit: 0, qty: Math.max(0, Number(a.qty) || 0), from: 'added', sups: [], invs: [] });
      return;
    }
    P.items.push({ k: 'A:' + sku, sku: sku, desc: String(row[M_DESC - 1] || ''), name: String(row[M_DESC - 1] || ''), uom: String(row[M_UNIT - 1] || ''),
                   unit: Number(row[M_PRICE - 1]) || 0, qty: Math.max(0, Number(a.qty) || 0), from: 'added', sups: [], invs: [] });
  });
  var NM = jfInvoiceNames_(P.items), toolsOff = jfToolsOff_(P.items, NM);
  var M = jfMaterials_(P.items, P.permits, NM);
  var noCost = M.billed.filter(function (it) { return !(Number(it.unit) > 0); });
  if (noCost.length) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: a part has no price on file yet.',
    reason: noCost.length + (noCost.length === 1 ? ' part has' : ' parts have') + ' no price on file.',
    question: 'No price on file for ' + noCost.map(function (it) { return jfPlain_(it.name || it.desc); }).slice(0, 3).join(', ') + '. Add the price on the price list, then tap Build it now.' });
  if (!H.lines.length && !M.billed.length && !P.permits.length) return Object.assign(base, { stopped: true, reason: 'There are no hours and no parts on this job yet, so there is nothing to bill.' });
  // 3. the customer
  var answer = (user.role === 'admin' && p.customerId) ? String(p.customerId) : '';
  if (!answer) { var ba = null; try { ba = buildAnsGet_(po, job); } catch (e) {} if (ba && ba.a) answer = String(ba.a); }
  var C = jfCustomer_(J, answer);
  if (C.ask) return Object.assign(base, { stopped: true, forPaul: true, crewReason: 'Paul will finish this invoice: he picks which QuickBooks customer it goes to.',
    reason: C.choices.length > 1 ? 'More than one QuickBooks customer could be this job.' : 'This is a customer you always pick yourself.', question: C.ask, choices: C.choices });
  // 4. the number, and never a second invoice for the job
  var N = jfNumber_(J, C.create ? '' : C.id);
  if (N.existing) {
    try { jobInvoicedCore_({ email: 'system' }, { po: po, jobSite: job, invoiceNo: String(N.existing.DocNumber), draft: true }); } catch (e) {}
    return Object.assign(base, { already: true, inv: String(N.existing.DocNumber), reason: 'This job already has invoice #' + N.existing.DocNumber + ' in QuickBooks. Paul will finish it.' });
  }
  if (C.create) C = jfCreateCustomer_(J);
  // 5. the invoice
  var tz = Session.getScriptTimeZone() || 'America/Edmonton', today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var line = function (item, qty, rate, amount, desc) {
    var l = { DetailType: 'SalesItemLineDetail', Amount: jfR2_(amount), SalesItemLineDetail: { ItemRef: { value: item }, Qty: qty, UnitPrice: rate, TaxCodeRef: { value: JF_.TAX } } };
    if (desc) l.Description = String(desc).slice(0, 4000);
    return l;
  };
  var lines = H.lines.map(function (l) { return line(l.item, l.qty, l.rate, l.qty * l.rate, l.desc); });
  if (M.billed.length || P.permits.length) lines.push(line(JF_.ITEM_MAT, 1, M.line, M.line, M.desc));
  var flags = [];
  if (H.pending > 0) flags.push(jfR2_(H.pending) + ' h not approved yet');
  if (N.drifted !== undefined && N.why) flags.push('number ' + N.doc + ' (' + N.why + ')');
  if (C.created) flags.push('new QuickBooks customer ' + C.name);
  if (toolsOff.length) flags.push('not billed: ' + toolsOff.join(', ') + ' (tool' + (toolsOff.length > 1 ? 's' : '') + ') - add it in QuickBooks if the customer pays for it');
  if (M.miscPct > 15) flags.push('Misc. is ' + M.miscPct + '% of the parts cost - check nothing real got swept in');
  if (H.bare) flags.push('journeyman line left without words - choose the wording for both labour lines');
  var cust = jfCustomers_().filter(function (c) { return c.id === C.id; })[0] || {};
  var email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cust.email || '') ? cust.email : (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(J.email) ? J.email : '');
  if (!email) flags.push('no email for the customer - add it before sending');
  var body = { CustomerRef: { value: C.id }, DocNumber: N.doc, TxnDate: today, Line: lines, GlobalTaxCalculation: 'TaxExcluded',
    CustomerMemo: { value: ('Job ' + po + (J.address ? ' - ' + J.address : '')).slice(0, 1000) },
    PrivateNote: ('Job ' + po + ' - built on the spot from the timesheet app by ' + crewName + ', ' + today + (flags.length ? ' · ' + flags.join(' · ') : '')).slice(0, 4000) };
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
    pay: { etransfer: pay.etransfer, card: pay.card },
    // admins only (jfCrew_ drops these): the figures behind it
    sub: jfR2_(total - gst), gst: gst, labour: H.lines, people: H.people, partsCost: M.cost, pct: M.pct, materials: M.line, permit: M.permit,
    materialsDesc: M.desc, flags: flags, checks: checks, customerId: C.id, created: !!C.created, qbId: String(back.Id || inv.Id || '') });
  jfDoneSet_(po, job, res);
  return res;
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
  if (o && Date.now() - new Date(o.at).getTime() > 7 * 86400000) { PropertiesService.getScriptProperties().deleteProperty('jfDone_' + fdKey_(po, job)); return null; } return o; } catch (e) { return null; } }
function jfDoneSet_(po, job, res) { try { PropertiesService.getScriptProperties().setProperty('jfDone_' + fdKey_(po, job), JSON.stringify(jfCrew_(res))); } catch (e) {} }
function jfWaitGet_(po, job) { try { var v = PropertiesService.getScriptProperties().getProperty(jfKey_(po, job)); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function jfWaitDrop_(po, job) { try { PropertiesService.getScriptProperties().deleteProperty(jfKey_(po, job)); } catch (e) {} }
function jfWaitSet_(po, job, user, p, res) {
  try {
    var o = { at: new Date().toISOString(), po: po, jobSite: job || res.jobSite, by: user.name || user.email, byEmail: user.email,
      items: (p.items || []).slice(0, 300), added: (p.added || []).slice(0, 100), reason: res.reason, question: res.question || '', choices: res.choices || [],
      crewReason: 'Paul will finish this invoice.' };
    PropertiesService.getScriptProperties().setProperty(jfKey_(po, job), JSON.stringify(o).slice(0, 8500));
  } catch (e) {}
}
/* For Today: the on-the-spot invoices waiting for Paul (a customer to pick, a rate or a price to set). */
function jfWaiting_() {
  var props = PropertiesService.getScriptProperties().getProperties(), out = [];
  Object.keys(props).forEach(function (k) {
    if (k.indexOf('jf_') !== 0) return;
    try { var o = JSON.parse(props[k]); if (Date.now() - new Date(o.at).getTime() > JF_.WAIT_DAYS * 86400000) return;
      out.push({ po: o.po, jobSite: o.jobSite, at: o.at, by: o.by, reason: o.reason, question: o.question, choices: o.choices || [] }); } catch (e) {}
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
  return jobFinish_(user, { po: po, jobSite: job || w.jobSite, items: w.items, added: w.added, customerId: p.customerId || '', reqId: 'ans' + Utilities.getUuid().slice(0, 8) });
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
  return { on: jfOn_(), etransfer: pay.etransfer, card: pay.card };
}
