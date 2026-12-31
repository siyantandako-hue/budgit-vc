/* ==========================================================================
   Budgit v2 — conversation engine
   Pure logic (no DOM). Turns plain English like
     "I earn 23 000 dollars monthly and my rent is 8000"
   into budget data, and calculates the plan breakdown.
   Works in the browser (global BudgitEngine) and in Node (module.exports).
   ========================================================================== */
(function (root) {
'use strict';

const BUCKETS = ['needs', 'wants', 'savings'];
const BUCKET_NAME = { needs: 'Essentials', wants: 'Free spending', savings: 'Savings & goals' };
const BUCKET_SPOKEN = { needs: 'essentials', wants: 'free spending', savings: 'savings' };
const PLAN_NAME = { classic: 'Classic 50/30/20', aggressive: 'Aggressive saver 50/20/30', payfirst: 'Pay yourself first', custom: 'Custom' };
const PRESETS = { classic: { needs: 50, wants: 30, savings: 20 }, aggressive: { needs: 50, wants: 20, savings: 30 } };
const CURRENCY_SYMBOL = { USD: '$', ZAR: 'R', EUR: '€', GBP: '£' };
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';

const EXAMPLES = [
  'I earn 23,000 monthly and my rent is 8,000',
  'Add 600 for groceries and 200 for subscriptions',
  'I want to save 40,000 for a house deposit in 10 months',
  'Switch to the aggressive saver plan',
  'Can I afford 1,500 for shoes?'
];

/* ---------- small helpers ---------- */
function uid() { return 'id_' + Math.random().toString(36).slice(2, 11); }
function r2(n) { return Math.round(n * 100) / 100; }
function pad(n) { return String(n).padStart(2, '0'); }
function toISO(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function addMonths(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const whole = Math.floor(n), frac = n - whole;
  const day = x.getDate();
  x.setDate(1); x.setMonth(x.getMonth() + whole);
  x.setDate(Math.min(day, new Date(x.getFullYear(), x.getMonth() + 1, 0).getDate()));
  if (frac > 0) x.setDate(x.getDate() + Math.round(frac * 30.4375));
  return x;
}
function daysInMonth(d) { return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); }
function cap1(s) { s = String(s || '').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
function keyOf(label) { return String(label || '').toLowerCase().replace(/[^a-z]/g, '').replace(/s$/, ''); }
function plural(n, w) { return n + ' ' + w + (Math.abs(n - 1) < 1e-9 ? '' : 's'); }

function money(n, sym) {
  sym = sym == null ? '$' : sym;
  const neg = n < -0.004; n = Math.abs(n);
  let s;
  if (n >= 100 || Math.abs(n - Math.round(n)) < 0.005) s = String(Math.round(n));
  else s = (Math.round(n * 100) / 100).toFixed(2).replace(/0$/, '');
  s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (neg ? '−' : '') + sym + s;
}

/* ---------- number words → digits ("twenty three thousand" → 23000) ---------- */
const NW_UNITS = { zero:0, one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10, eleven:11, twelve:12, thirteen:13, fourteen:14, fifteen:15, sixteen:16, seventeen:17, eighteen:18, nineteen:19 };
const NW_TENS = { twenty:20, thirty:30, forty:40, fourty:40, fifty:50, sixty:60, seventy:70, eighty:80, ninety:90 };
const NW_SCALE = { hundred:100, thousand:1000, million:1000000 };
const NW = '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million)';
const NW_RUN = new RegExp('\\b(?:(?:a|an)\\s+(?=(?:hundred|thousand|million)\\b))?' + NW + '(?:(?:\\s+and)?[\\s-]+' + NW + ')*\\b', 'gi');

function convertWordRun(run) {
  const toks = run.toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  const segs = []; let seg = [];
  toks.forEach((t, i) => {
    if (t === 'and') {
      const prev = toks[i - 1];
      if (prev && prev in NW_SCALE) return;           // "one hundred and fifty"
      segs.push(seg); seg = []; return;               // "two and three" → two numbers
    }
    seg.push(t);
  });
  segs.push(seg);
  const nums = segs.filter(s => s.length).map(s => {
    let total = 0, cur = 0;
    s.forEach(t => {
      if (t === 'a' || t === 'an') return;
      if (t in NW_UNITS) cur += NW_UNITS[t];
      else if (t in NW_TENS) cur += NW_TENS[t];
      else if (t === 'hundred') cur = (cur || 1) * 100;
      else if (t in NW_SCALE) { total += (cur || 1) * NW_SCALE[t]; cur = 0; }
    });
    return total + cur;
  });
  return nums.join(' and ');
}
function wordsToDigits(s) {
  return s.replace(NW_RUN, (m, off, str) => {
    if (/^one$/i.test(m) && /^\s+(of|more|time|off|day|thing)\b/i.test(str.slice(off + m.length))) return m;
    return convertWordRun(m);
  });
}

/* ---------- currency + normalisation ---------- */
function detectCurrency(s) {
  if (/€|\beuros?\b|\beur\b/i.test(s)) return 'EUR';
  if (/£|\bgbp\b|\bquid\b|\bsterling\b|\d\s*pounds?\b/i.test(s)) return 'GBP';
  if (/(^|[^A-Za-z])R\s?\d/.test(s) || /\brands?\b|\bzar\b/i.test(s)) return 'ZAR';
  if (/\$|\bdollars?\b|\busd\b|\bbucks\b/i.test(s)) return 'USD';
  return null;
}

function normalize(raw) {
  let s = String(raw).replace(/[\u00a0\u202f\u2009\u2007]/g, ' ');
  s = s.replace(/(^|[^A-Za-z])R\s?(?=\d)/g, '$1 ');
  s = s.replace(/[$€£]/g, ' ');
  s = s.replace(/\b(?:dollars?|bucks|rands?|euros?|pounds?|usd|zar|eur|gbp|quid|sterling)\b/gi, ' ');
  s = s.toLowerCase().replace(/[’‘]/g, "'");
  s = wordsToDigits(s);
  while (/(\d),(\d{3})(?!\d)/.test(s)) s = s.replace(/(\d),(\d{3})(?!\d)/g, '$1$2');
  s = s.replace(/(^|[^\d.])(\d{1,3})((?: \d{3})+)(?!\d)/g, (m, p, a, b) => p + a + b.replace(/ /g, ''));
  s = s.replace(/(\d+(?:\.\d+)?)\s*(?:percent|per cent)\b/g, '$1%');
  s = s.replace(/(\d+(?:\.\d+)?)\s?(?:k|thousand|grand)\b/g, (m, n) => String(Math.round(parseFloat(n) * 1000)));
  s = s.replace(/(\d+(?:\.\d+)?)\s?(?:million|m)\b/g, (m, n) => String(Math.round(parseFloat(n) * 1e6)));
  return s.replace(/\s+/g, ' ').trim();
}

/* ---------- classification ---------- */
const WANTS_FIRST = ['eating out','dining out','dine out','fast food','takeaway','take away','takeout','take out','restaurant','coffee','uber eats','delivery','mr d','night out','going out','drinks','alcohol','bar','pub','cinema','movies','concert','party','parties'];
const SAVINGS_WORDS = ['emergency fund','savings','saving','investment','investments','invest','retirement','pension fund','retirement annuity','tfsa','401k','ira','stocks','crypto','sinking fund','rainy day'];
const NEEDS_WORDS = ['rent','mortgage','bond','home loan','levy','levies','rates','housing','utilities','utility','electricity','power','water','gas','internet','wifi','wi-fi','fibre','fiber','data','airtime','phone','cellphone','cell phone','mobile','groceries','grocery','food','transport','transportation','fuel','petrol','diesel','taxi','bus','train','commute','car payment','car finance','car loan','car installment','car instalment','car','insurance','medical','medical aid','medication','medicine','health','doctor','dentist','school','tuition','fees','childcare','daycare','nanny','kids','loan','debt','credit card','student loan','maintenance','child support','alimony','tax','taxes','domestic','cleaner','electric'];
const WANTS_WORDS = ['entertainment','netflix','spotify','streaming','subscription','subscriptions','gaming','games','shopping','clothes','clothing','fashion','hobby','hobbies','gym','travel','holiday','holidays','vacation','fun','gifts','gift','beauty','haircut','salon','spa','gadgets','dstv','showmax','disney','youtube','prime','apple music','takeaways','lifestyle','pocket money','treats','books','music'];

function hasWord(label, list) {
  return list.some(k => new RegExp('(^|[^a-z])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[^a-z])').test(label));
}
function classify(label) {
  const l = String(label || '').toLowerCase();
  if (!l) return null;
  if (hasWord(l, WANTS_FIRST)) return 'wants';
  if (hasWord(l, SAVINGS_WORDS)) return 'savings';
  if (hasWord(l, NEEDS_WORDS)) return 'needs';
  if (hasWord(l, WANTS_WORDS)) return 'wants';
  return null;
}
function bucketFromWord(w) {
  w = String(w || '').toLowerCase();
  if (/^(essentials?|needs?|necessit)/.test(w)) return 'needs';
  if (/^(wants?|free|guilt|fun|lifestyle|spending)/.test(w)) return 'wants';
  if (/^(sav)/.test(w)) return 'savings';
  return null;
}

/* ---------- phrase parsers ---------- */
const STOP = new Set(('my the a an our your i me we us is are was were am im i\'m it its it\'s pay pays paying paid spend spends spending spent add adds adding put puts set sets about around roughly approximately approx abt each every per monthly weekly yearly annually daily fortnightly biweekly bi-weekly month months week weeks year years day days for on to toward towards into of at cost costs costing comes come total totals now currently also extra another more just some up down that and with from have has got get need needs want wants would like will can should budget allocate allocated amount expense expenses bill bills change changed update updated make makes raise lower increase decrease reduce cut remove delete drop cancel scrap move then please thing stuff usually normally typically this these those goes going went by there their been being it\'ll yesterday today tonight last night morning').split(' '));

function stripPhrases(c) {
  return c
    .replace(/\b(?:comes?|works?|adds?\s+up|amounts?|went|goes|is|are)\s+(?:up\s+|out\s+|down\s+)?to\b/g, ' ')
    .replace(/\b(?:every|each|per|a)\s+(?:two\s+|2\s+|other\s+)?(?:day|week|fortnight|month|year)s?\b/g, ' ')
    .replace(/\b(?:every|each)\s+\d+\s+(?:day|week|month|year)s?\b/g, ' ')
    .replace(/\b(?:monthly|weekly|yearly|annually|daily|fortnightly|bi-?weekly|annual|p\.?a\.?|p\.?m\.?)\b/g, ' ')
    .replace(/\b(?:in|over|within|for the next|across|after)\s+(?:\d+(?:\.\d+)?|a|an|one)\s*(?:day|week|month|year|yr)s?\b/g, ' ')
    .replace(/\b(?:by|before|until|in)\s+(?:the\s+end\s+of\s+)?(?:next\s+)?(?:year|jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)(?:\s+\d{4})?\b/g, ' ')
    .replace(/\b\d+(?:\.\d+)?%?/g, ' ');
}
function cleanLabel(c) {
  const words = stripPhrases(c).split(/[^a-z'&-]+/).filter(w => w && !STOP.has(w));
  let s = words.join(' ').replace(/\s+/g, ' ').trim();
  if (s.length > 40) s = s.slice(0, 40).trim();
  return s;
}

function parseFreq(c) {
  if (/\b(?:twice\s+a\s+month|two\s+times\s+a\s+month|2\s+times\s+a\s+month)\b/.test(c)) return { name: 'twice-monthly', mult: 2 };
  if (/\b(?:bi-?weekly|fortnightly|fortnight|every\s+(?:two|2|other)\s+weeks?|per\s+fortnight|a\s+fortnight|every\s+other\s+week)\b/.test(c)) return { name: 'biweekly', mult: 26 / 12 };
  if (/\b(?:weekly|per\s+week|a\s+week|each\s+week|every\s+week|\/\s?wk|\/\s?week)\b/.test(c)) return { name: 'weekly', mult: 52 / 12 };
  if (/\b(?:daily|per\s+day|a\s+day|each\s+day|every\s+day)\b/.test(c)) return { name: 'daily', mult: 365 / 12 };
  if (/\b(?:yearly|annually|annual|per\s+year|a\s+year|each\s+year|every\s+year|per\s+annum|p\.?a\.?|\/\s?yr|\/\s?year)\b/.test(c)) return { name: 'yearly', mult: 1 / 12 };
  if (/\b(?:quarterly|every\s+(?:three|3)\s+months|per\s+quarter|a\s+quarter)\b/.test(c)) return { name: 'quarterly', mult: 1 / 3 };
  if (/\b(?:monthly|per\s+month|a\s+month|each\s+month|every\s+month|\/\s?mo|\/\s?month|p\.?m\.?)\b/.test(c)) return { name: 'monthly', mult: 1 };
  return null;
}

function findAmounts(c) {
  const out = []; const re = /(\d+(?:\.\d+)?)/g; let m;
  while ((m = re.exec(c))) {
    const end = m.index + m[0].length;
    const after = c.slice(end, end + 16), before = c.slice(Math.max(0, m.index - 16), m.index);
    if (/^\s*%/.test(after)) continue;
    if (/^\s*(?:days?|weeks?|months?|years?|yrs?|hours?|mins?|minutes?|times|x|st|nd|rd|th|am|pm)\b/.test(after)) continue;
    if (/\d\/$/.test(before) || /^\//.test(after)) continue;
    const v = parseFloat(m[0]);
    if (Number.isInteger(v) && v >= 1990 && v <= 2100 && /(?:jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|\bby|\buntil|\bbefore)\s*$/.test(before)) continue;
    out.push({ value: v, index: m.index, end });
  }
  return out;
}

function parseDuration(c) {
  let m = c.match(/\b(?:in|over|within|for\s+the\s+next|across|after|for)\s+(\d+(?:\.\d+)?)\s*(day|week|month|year|yr)s?\b/);
  let n, u;
  if (m) { n = parseFloat(m[1]); u = m[2]; }
  else {
    m = c.match(/\b(?:in|over|within|across)\s+(?:a|an|one)\s*(day|week|month|year)\b/);
    if (!m) return null;
    n = 1; u = m[1];
  }
  const months = u === 'day' ? n / 30.4375 : u === 'week' ? n / 4.345 : (u === 'year' || u === 'yr') ? n * 12 : n;
  return { months: Math.max(months, 0.25), n, unit: u };
}

function parseDeadline(c, now) {
  let m = c.match(new RegExp('\\b(?:by|before|until|in)\\s+(?:the\\s+end\\s+of\\s+)?' + MONTH_RE + '(?:\\s+(\\d{4}))?\\b'));
  if (m) {
    const mi = MONTHS.findIndex(x => x.toLowerCase().startsWith(m[1].slice(0, 3)));
    let y = m[2] ? +m[2] : now.getFullYear();
    let d = new Date(y, mi + 1, 0);
    if (!m[2] && d < now) d = new Date(y + 1, mi + 1, 0);
    return { date: d };
  }
  if (/\bby\s+(?:the\s+)?end\s+of\s+(?:the\s+|this\s+)?year\b/.test(c)) return { date: new Date(now.getFullYear(), 11, 31) };
  if (/\bby\s+next\s+year\b/.test(c)) return { date: new Date(now.getFullYear() + 1, 11, 31) };
  m = c.match(/\bby\s+(\d{4})\b/);
  if (m) return { date: new Date(+m[1], 11, 31) };
  return null;
}
function monthsUntil(date, now) { return Math.max(1, Math.round((date - now) / (30.4375 * 86400000))); }

/* ---------- utterance parser ---------- */
const INCOME_KW = /\b(?:earn|earns|earning|earned|salary|salaries|income|wage|wages|take[- ]home|get\s+paid|getting\s+paid|am\s+paid|i'm\s+paid|im\s+paid|paycheck|paycheque|bring(?:ing)?\s+home|bring(?:ing)?\s+in|net\s+pay|stipend|revenue|pension\s+income)\b|\b(?:i|we|i'm|im)\s+(?:make|making|get|getting|receive|receiving)\b/;
const INCOME_ALT_LABEL = /\b(freelance|side\s+hustle|side\s+gig|bonus|second\s+job|rental|rent\s+income|business|commission|dividends?|pension|allowance|stipend|tips|overtime)\b/;
const QUESTION_START = /^(?:how|what|whats|what's|when|where|why|can\s+i|could\s+i|should\s+i|do\s+i|am\s+i|is\s+it|will\s+i|show|tell\s+me|give\s+me|explain|any)\b/;

function parse(input, opts) {
  opts = opts || {};
  const now = opts.now || new Date();
  const raw = String(input || '').trim();
  const out = { actions: [], currency: null, normalized: '' };
  if (!raw) return out;
  out.currency = detectCurrency(raw);
  let t = normalize(raw);
  out.normalized = t;
  const A = out.actions;

  // ----- whole-utterance commands -----
  if (/^(?:undo|undo that|go back|revert|take that back)\b/.test(t)) { A.push({ type: 'undo' }); return out; }
  if (/\b(?:start over|start again|begin again|new budget|reset (?:everything|all|my plan|the plan|plan|it)|clear (?:everything|all|my plan|the plan|plan)|wipe (?:it|everything|all))\b/.test(t)) { A.push({ type: 'reset' }); return out; }
  if (/^(?:yes|yeah|yep|yup|yea|ok|okay|sure|do it|apply(?: it| that)?|go ahead|please do|sounds good|confirm|absolutely|definitely)\b/.test(t) && !/\d/.test(t)) { A.push({ type: 'confirm' }); return out; }
  if (/^(?:no|nope|nah|cancel|never\s?mind|skip|leave it|don't|dont)\b/.test(t) && !/\d/.test(t)) { A.push({ type: 'decline' }); return out; }
  if (/^(?:help|what can i say|what can you do|how does this work|how do i use this|examples?|commands)\b/.test(t) && !/\d/.test(t)) { A.push({ type: 'ask', kind: 'help' }); return out; }

  // ----- pay-yourself-first -----
  let m = t.match(/(?:pay\s+(?:myself|yourself|me)\s+first|(?:savings?|save)\s+first)(?:[^\d%]{0,24}?(\d+(?:\.\d+)?)\s*(%)?)?/)
        || t.match(/(\d+(?:\.\d+)?)\s*(%)?[^\d%]{0,24}?\bfirst\b[^\d]{0,12}(?:savings?|save)?/);
  if (m && /first/.test(m[0]) && /(?:pay\s+(?:myself|yourself|me)|sav)/.test(t)) {
    const act = { type: 'plan', plan: 'payfirst' };
    if (m[1]) { if (m[2] === '%') act.payFirstPct = parseFloat(m[1]); else act.payFirst = parseFloat(m[1]); }
    A.push(act);
    t = t.replace(m[0], ' ').trim();
  }

  // ----- ratio triples: 50/30/20 -----
  m = t.match(/(\d{1,3})\s*[\/:\-]\s*(\d{1,3})\s*[\/:\-]\s*(\d{1,3})/);
  if (m) {
    const n = +m[1], w = +m[2], s = +m[3];
    if (Math.abs(n + w + s - 100) > 0.01) A.push({ type: 'error', text: `${n}/${w}/${s} adds up to ${n + w + s}%, not 100%. Try something like 50/30/20.` });
    else if (n === 50 && w === 30 && s === 20) A.push({ type: 'plan', plan: 'classic' });
    else if (n === 50 && w === 20 && s === 30) A.push({ type: 'plan', plan: 'aggressive' });
    else A.push({ type: 'plan', plan: 'custom', pct: { needs: n, wants: w, savings: s } });
    t = t.replace(m[0], ' ').trim();
  }

  // ----- percentages: "savings 35%", "essentials to 45%" -----
  const pct = {};
  const PCT_A = /(essentials?|needs?|necessities|wants?|free spending|guilt[- ]free(?: spending)?|fun money|lifestyle|spending|savings?|saving|save)\b[^%\d]{0,25}?(\d+(?:\.\d+)?)\s*%/g;
  const PCT_B = /(\d+(?:\.\d+)?)\s*%\s*(?:to|for|on|in|into|towards?)?\s*(?:my\s+|the\s+)?(essentials?|needs?|necessities|wants?|free spending|guilt[- ]free(?: spending)?|fun money|lifestyle|spending|savings?|saving)\b/g;
  let pm; const spans = [];
  while ((pm = PCT_A.exec(t))) { const b = bucketFromWord(pm[1]); if (b) { pct[b] = parseFloat(pm[2]); spans.push(pm[0]); } }
  while ((pm = PCT_B.exec(t))) { const b = bucketFromWord(pm[2]); if (b && pct[b] == null) { pct[b] = parseFloat(pm[1]); spans.push(pm[0]); } }
  if (Object.keys(pct).length) {
    spans.forEach(sp => { t = t.replace(sp, ' '); });
    const existing = A.find(a => a.type === 'plan' && a.plan === 'custom');
    if (existing) Object.assign(existing.pct, pct); else A.push({ type: 'plan', plan: 'custom', pct });
    t = t.replace(/\s+/g, ' ').trim();
  }

  // ----- named presets -----
  if (!A.some(a => a.type === 'plan')) {
    if (/\b(?:aggressive|super\s+saver|fast[- ]?track|save\s+more)\b/.test(t)) A.push({ type: 'plan', plan: 'aggressive' });
    else if (/\b(?:classic|standard\s+(?:plan|split|rule)|balanced\s+(?:plan|split)|default\s+plan|50\s*30\s*20)\b/.test(t)) A.push({ type: 'plan', plan: 'classic' });
  }

  // ----- sentences → clauses -----
  const sentences = t.split(/\s*[.!?]+(?=\s|$)\s*/).map(x => x.trim()).filter(Boolean);
  const rawQ = /\?\s*$/.test(raw);
  sentences.forEach((sent, si) => {
    const clauses = sent.split(/\s*(?:[;\n]|,|\band\b|\bplus\b|\bthen\b|\bbut\b)\s*/).map(x => x.trim()).filter(Boolean);
    clauses.forEach(c => {
      parseClause(c, rawQ && si === sentences.length - 1, now).forEach(a => A.push(a));
    });
  });
  return out;
}

function parseClause(c, isQ, now) {
  const amts = findAmounts(c);

  // questions ---------------------------------------------------------------
  if (isQ || QUESTION_START.test(c)) {
    const q = parseQuestion(c, amts);
    if (q) return [q];
  }

  // remove / move / delta -----------------------------------------------------
  let m = c.match(/^(?:please\s+|can\s+you\s+|could\s+you\s+)?(?:remove|delete|drop|cancel|scrap|get\s+rid\s+of|take\s+off)\s+(?:my\s+|the\s+|our\s+|that\s+)?(.+)$/);
  if (m && !/\bby\s+\d/.test(c)) { const label = cleanLabel(m[1]); if (label) return [{ type: 'remove', label }]; }

  m = c.match(/^(?:move|put|set|make|classify|treat|count|file)\s+(?:my\s+|the\s+)?(.+?)\s+(?:to|as|under|in|into)\s+(?:my\s+)?(essentials?|needs?|wants?|free\s+spending|savings?|fun)\b/);
  if (m && !amts.length) { const label = cleanLabel(m[1]), b = bucketFromWord(m[2]); if (label && b) return [{ type: 'move', label, bucket: b }]; }

  m = c.match(/\b(increase|raise|up|reduce|lower|cut|decrease|drop)\b(.*?)\bby\s+(\d+(?:\.\d+)?)(?!\s*%)/);
  if (m && amts.length) {
    const dir = /^(?:increase|raise|up)$/.test(m[1]) ? 1 : -1;
    const label = cleanLabel(m[2]);
    if (label) return [{ type: 'delta', label, delta: dir * parseFloat(m[3]) }];
  }

  // the rest → general savings ---------------------------------------------
  if (!amts.length && /\b(?:rest|remainder|remaining|whatever(?:'s)? left|what(?:'s| is) left)\b/.test(c) && /\bsavings?\b/.test(c))
    return [{ type: 'note', text: 'Anything you haven\'t assigned to a goal stays in general savings.' }];

  if (!amts.length) return [];

  const freq = parseFreq(c);
  const dur = parseDuration(c);
  const dl = parseDeadline(c, now);

  // one-off purchases -----------------------------------------------------------
  if (/\b(?:spent|bought|purchased|splurged|forked\s+out|paid\s+for|picked\s+up|just\s+paid|got\s+myself)\b/.test(c)) {
    const label = cleanLabel(c);
    const date = /\byesterday\b/.test(c) ? new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1) : now;
    return [{ type: 'purchase', amount: amts[0].value, label: label || 'Purchase', bucket: classify(label) || 'wants', date: toISO(date) }];
  }

  // savings goals -----------------------------------------------------------------
  const savingVerb = /\b(?:save|saving|savings|put\s+aside|put\s+away|set\s+aside|stash|goal|target|sinking\s+fund)\b/.test(c);
  const towardPhrase = c.match(/\b(?:toward|towards|into)\s+(?:my\s+|the\s+|our\s+|a\s+|an\s+)?(.+)$/);
  const incomeLike = INCOME_KW.test(c) && !savingVerb;
  const towardLabel = towardPhrase ? cleanLabel(towardPhrase[1]) : '';
  const strongBill = towardLabel && classify(towardLabel) === 'needs' && !/\b(?:car|house|home|school|tuition|medical|wedding|phone)\b/.test(towardLabel);
  if (!incomeLike && (savingVerb || (towardPhrase && towardLabel && !strongBill))) {
    return parseGoalClause(c, amts, freq, dur, dl, now);
  }

  // income ---------------------------------------------------------------------------
  if (incomeLike) {
    const mult = freq ? freq.mult : 1;
    let label = 'Income';
    const alt = c.match(INCOME_ALT_LABEL);
    if (alt) label = cap1(alt[1].replace(/\s+/g, ' '));
    else if (/\b(?:salary|salaries|wage|wages)\b/.test(c)) label = 'Salary';
    return [{ type: 'income', label, amount: amts[0].value, freq: freq ? freq.name : 'monthly', assumed: !freq, monthly: r2(amts[0].value * mult) }];
  }

  // expenses -----------------------------------------------------------------------------
  const label = cleanLabel(c);
  if (!label) return [{ type: 'unlabelled', amount: amts[0].value }];
  if (INCOME_ALT_LABEL.test(label) && !classify(label)) {
    const mult = freq ? freq.mult : 1;
    return [{ type: 'income', label: cap1(label), amount: amts[0].value, freq: freq ? freq.name : 'monthly', assumed: !freq, monthly: r2(amts[0].value * mult) }];
  }
  const mult = freq ? freq.mult : 1;
  const bucket = classify(label);
  return [{ type: 'expense', label: cap1(label), amount: amts[0].value, freq: freq ? freq.name : 'monthly', monthly: r2(amts[0].value * mult), bucket: bucket || 'wants', guessed: !bucket, extra: /\b(?:another|additional|extra|more)\b/.test(c) }];
}

function parseGoalClause(c, amts, freq, dur, dl, now) {
  // choose target vs monthly amounts
  let target = null, monthly = null;
  const sorted = amts.slice().sort((a, b) => b.value - a.value);
  if (sorted.length >= 2) { target = sorted[0].value; monthly = sorted[sorted.length - 1].value; }
  else if (freq && ['monthly', 'weekly', 'biweekly', 'daily', 'twice-monthly'].includes(freq.name)) monthly = amts[0].value * freq.mult;
  else target = amts[0].value;
  if (freq && sorted.length < 2 && monthly == null) { monthly = amts[0].value * freq.mult; target = null; }
  // "put/set aside 2000 toward X" with no timing = a monthly allocation
  if (sorted.length < 2 && !dur && !dl && !freq && (/\b(?:put|set\s+aside|put\s+aside|put\s+away|allocate|stash|contribute|budget|move|add)\b/.test(c) || /\b(?:toward|towards|into)\b/.test(c)) && !/\bsave\b/.test(c)) { monthly = amts[0].value; target = null; }

  // label
  let rest = c.replace(/\b(?:in|over|within|for\s+the\s+next|for)\s+(?:\d+(?:\.\d+)?|a|an|one)\s*(?:day|week|month|year|yr)s?\b/g, ' ')
              .replace(/\b(?:by|before|until)\s+(?:the\s+end\s+of\s+)?(?:next\s+)?(?:year|jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)(?:\s+\d{4})?\b/g, ' ')
              .replace(/\bby\s+\d{4}\b/g, ' ')
              .replace(/\b(?:every|each|per|a)\s+(?:two\s+|other\s+)?(?:day|week|fortnight|month|year)s?\b/g, ' ')
              .replace(/\b(?:monthly|weekly|daily|yearly|fortnightly)\b/g, ' ');
  let label = '';
  const lm = rest.match(/^.*\b(?:for|toward|towards|into)\s+(?:my\s+|the\s+|our\s+|a\s+|an\s+)?(.+)$/);
  if (lm) label = cleanLabel(lm[1]);
  if (!label) { const gm = rest.match(/(?:my\s+|the\s+)?([a-z][a-z' -]{1,30}?)\s+(?:goal|fund|target)\b/); if (gm) label = cleanLabel(gm[1]); }
  if (/^(?:emergenc|safety net|rainy day)/.test(label)) label = 'Emergency fund';
  if (/^(?:general\s+)?savings?$/.test(label)) label = 'General savings';

  // no label: a plain "save X a month" = a monthly savings target (pay yourself first)
  if (!label) {
    if (monthly != null && target == null) return [{ type: 'plan', plan: 'payfirst', payFirst: r2(monthly) }];
    label = 'Savings goal';
  }

  const act = { type: 'goal', name: cap1(label), target: target, monthly: monthly != null ? r2(monthly) : null, months: null, deadline: null };
  if (dur) act.months = dur.months;
  else if (dl) { act.months = monthsUntil(dl.date, now); act.deadline = toISO(dl.date); }
  return [act];
}

function parseQuestion(c, amts) {
  const amt = amts.length ? amts[0].value : null;
  if (/\bafford\b|\b(?:can|could|should)\s+i\s+(?:buy|spend|get|treat)|\bis\s+it\s+ok(?:ay)?\s+to\b/.test(c) && amt != null) {
    const lm = c.match(/\b(?:for|on)\s+(?:my\s+|the\s+|a\s+|an\s+|some\s+)?([a-z][a-z' -]{1,30})$/) || c.match(/\d\s+(?:for|on)\s+(?:my\s+|a\s+|an\s+|the\s+)?([a-z][a-z' -]{1,30})/);
    return { type: 'ask', kind: 'afford', amount: amt, label: lm ? cleanLabel(lm[1]) : '' };
  }
  if (/\bhow\s+long\b|\bhow\s+many\s+(?:months|weeks|years)\b|\bwhen\s+(?:can|will|could|would)\s+i\s+(?:reach|hit|afford|have|save|get)/.test(c) && amt != null) return { type: 'ask', kind: 'howlong', amount: amt };
  if (/\b(?:per\s+day|a\s+day|each\s+day|daily|every\s+day|today)\b/.test(c) && /\b(?:how\s+much|what|spend)\b/.test(c)) return { type: 'ask', kind: 'perday' };
  if (/\b(?:summary|summarise|summarize|breakdown|break\s+down|overview|recap|where\s+do\s+i\s+stand|how\s+am\s+i\s+doing|how(?:'s| is)\s+my\s+(?:budget|plan)|show\s+(?:me\s+)?(?:my\s+)?(?:budget|plan|numbers)|what(?:'s| is)\s+my\s+(?:plan|budget))\b/.test(c)) return { type: 'ask', kind: 'summary' };
  if (/\b(?:left|remaining|available|spare|can\s+i\s+(?:still\s+)?spend|free\s+to\s+spend|guilt[- ]free)\b/.test(c) && /\b(?:how\s+much|what)\b/.test(c)) return { type: 'ask', kind: 'left' };
  if (/\b(?:help|what\s+can\s+i\s+say|how\s+does\s+this\s+work|examples?)\b/.test(c)) return { type: 'ask', kind: 'help' };
  if (/\b(?:plan|budget|breakdown|numbers|money)\b/.test(c)) return { type: 'ask', kind: 'summary' };
  return null;
}

/* ---------- plan maths ---------- */
function defaultPlan() {
  return { incomes: [], expenses: [], type: 'classic', ratios: { needs: 50, wants: 30, savings: 20 }, payFirst: null, chat: [] };
}
function ensurePlan(p) {
  p = p || defaultPlan();
  p.incomes = p.incomes || []; p.expenses = p.expenses || []; p.chat = p.chat || [];
  p.type = p.type || 'classic'; p.ratios = p.ratios || { needs: 50, wants: 30, savings: 20 };
  return p;
}
function monthKey(iso) { return String(iso || '').slice(0, 7); }

function goalActive(g, savedFn) {
  if (!(Number(g.monthly) > 0)) return false;
  if (g.mode === 'habit') return true;
  const saved = savedFn ? savedFn(g) : 0;
  return !(Number(g.amount) > 0 && saved >= Number(g.amount));
}

function compute(model, ctx) {
  ctx = ctx || {};
  const now = ctx.now || new Date();
  const plan = ensurePlan(model.plan);
  const income = plan.incomes.reduce((t, i) => t + (Number(i.monthly) || 0), 0);

  let pct;
  if (plan.type === 'payfirst') {
    const sv = Math.max(0, Math.min(income, plan.payFirst != null ? plan.payFirst : income * 0.2));
    const rest = Math.max(0, income - sv);
    const nShare = rest * 5 / 8, wShare = rest * 3 / 8;
    pct = income > 0 ? { needs: nShare / income * 100, wants: wShare / income * 100, savings: sv / income * 100 } : { needs: 50, wants: 30, savings: 20 };
  } else pct = Object.assign({}, plan.type === 'custom' ? plan.ratios : (PRESETS[plan.type] || PRESETS.classic));

  const subsMonthly = Number(model.subsMonthly) || 0;
  const manualSubs = plan.expenses.some(e => /subscription/i.test(e.label));
  const autoSubs = !manualSubs && subsMonthly > 0 ? subsMonthly : 0;

  const goals = (model.goals || []).filter(g => goalActive(g, ctx.savedFn));
  const goalsMonthly = goals.reduce((t, g) => t + Number(g.monthly), 0);

  const committed = { needs: 0, wants: 0, savings: 0 };
  plan.expenses.forEach(e => { committed[e.bucket] = (committed[e.bucket] || 0) + (Number(e.monthly) || 0); });
  committed.wants += autoSubs;
  const expenseSavings = committed.savings;
  committed.savings += goalsMonthly;

  const spent = { needs: 0, wants: 0, savings: 0 };
  const mk = monthKey(toISO(now));
  (model.purchases || []).forEach(e => {
    if (e.type === 'purchase' && monthKey(e.date) === mk) {
      const b = e.bucket === 'needs' ? 'needs' : 'wants';
      spent[b] += Number(e.amount) || 0;
    }
  });

  const out = { income, plan, autoSubs, goalsMonthly, expenseSavings, goals };
  BUCKETS.forEach(b => {
    const cap = income * pct[b] / 100;
    const used = committed[b] + spent[b];
    out[b] = { pct: pct[b], cap, committed: committed[b], spent: spent[b], used, remaining: cap - used, over: used - cap > 0.5 };
  });
  out.general = Math.max(0, out.savings.cap - committed.savings);
  out.totalCommitted = committed.needs + committed.wants + committed.savings + spent.needs + spent.wants;
  out.unallocated = income - out.totalCommitted;
  out.perDay = out.wants.cap / daysInMonth(now);
  out.daysLeft = daysInMonth(now) - now.getDate() + 1;
  out.alerts = [];
  if (income > 0) {
    if (out.needs.over) out.alerts.push({ kind: 'needs', over: -out.needs.remaining });
    if (out.wants.over) out.alerts.push({ kind: 'wants', over: -out.wants.remaining });
    if (out.savings.over) out.alerts.push({ kind: 'savings', over: -out.savings.remaining });
    if (out.totalCommitted - income > 0.5) out.alerts.push({ kind: 'total', over: out.totalCommitted - income });
  }
  return out;
}

function suggestRatios(b) {
  if (b.income <= 0) return null;
  const cur = { needs: Math.round(b.needs.pct), wants: Math.round(b.wants.pct), savings: Math.round(b.savings.pct) };
  cur.savings = 100 - cur.needs - cur.wants;
  const needPct = Math.ceil(((b.needs.used) / b.income * 100) / 5) * 5;
  const need = needPct - cur.needs;
  if (need <= 0) return null;
  const tw = Math.min(need, Math.max(0, cur.wants - 10));
  const ts = Math.min(need - tw, Math.max(0, cur.savings - 10));
  if (tw + ts < need) return null;
  return { from: cur, to: { needs: cur.needs + need, wants: cur.wants - tw, savings: cur.savings - ts } };
}

/* ---------- applying actions ---------- */
function findByLabel(list, label, field) {
  const k = keyOf(label); if (!k) return null;
  field = field || 'label';
  let hit = list.find(x => keyOf(x[field]) === k);
  if (!hit) hit = list.find(x => { const xk = keyOf(x[field]); return xk.length >= 3 && k.length >= 3 && (xk.includes(k) || k.includes(xk)); });
  return hit || null;
}
function freqNote(a, sym) {
  if (!a.freq || a.freq === 'monthly') return '';
  const names = { weekly: 'weekly', biweekly: 'every two weeks', daily: 'daily', yearly: 'a year', quarterly: 'quarterly', 'twice-monthly': 'twice a month' };
  return ` (${money(a.amount, sym)} ${names[a.freq] || a.freq} ≈ ${money(a.monthly, sym)}/month)`;
}

function apply(model, actions, ctx) {
  ctx = ctx || {};
  const now = ctx.now || new Date();
  model.plan = ensurePlan(model.plan);
  model.settings = model.settings || {};
  const sym = model.settings.symbol || '$';
  const plan = model.plan;
  const res = { lines: [], say: '', pending: null, undo: false, changed: false, answered: false, reset: false, currencyChanged: false };
  const goalsList = model.goals = model.goals || [];
  const savedFn = ctx.savedFn;
  const P = ctx.pending || null;
  const L = s => res.lines.push(s);

  if (ctx.currency && ctx.currency !== model.settings.currency) {
    model.settings.currency = ctx.currency; model.settings.symbol = CURRENCY_SYMBOL[ctx.currency] || '$';
    res.currencyChanged = true; res.changed = true;
  }
  return apply2();

  function apply2() {
    const S = model.settings.symbol || '$';
    if (res.currencyChanged) L(`Currency set to ${model.settings.currency} (${S}).`);
    const money_ = n => money(n, S);

    if (!actions.length && !res.currencyChanged) {
      L('I didn\'t catch an amount there. Try “I earn 23,000 a month and my rent is 8,000”, or say “help”.');
      res.answered = true; res.say = 'I did not catch an amount there. Try telling me what you earn.';
    }
    actions.forEach(a => {
      switch (a.type) {
        case 'income': {
          const ex = plan.incomes.find(i => keyOf(i.label) === keyOf(a.label));
          if (ex) { ex.amount = a.amount; ex.freq = a.freq; ex.monthly = a.monthly; }
          else plan.incomes.push({ id: uid(), label: a.label, amount: a.amount, freq: a.freq, monthly: a.monthly });
          L(`${ex ? 'Updated income' : 'Income'}${a.label === 'Income' ? '' : ' (' + a.label + ')'}: ${money_(a.monthly)} a month${freqNote(a, S)}${a.assumed ? ' — I assumed that\'s monthly' : ''}.`);
          res.changed = true; break;
        }
        case 'expense': {
          let ex = plan.expenses.find(e => keyOf(e.label) === keyOf(a.label));
          const existed = !!ex;
          if (ex && a.extra) { ex.amount += a.amount; ex.monthly = r2(ex.monthly + a.monthly); }
          else if (ex) { ex.amount = a.amount; ex.freq = a.freq; ex.monthly = a.monthly; if (!a.guessed) ex.bucket = a.bucket; }
          else { ex = { id: uid(), label: a.label, amount: a.amount, freq: a.freq, monthly: a.monthly, bucket: a.bucket }; plan.expenses.push(ex); }
          L(`${a.label}: ${money_(ex.monthly)} a month → ${BUCKET_NAME[ex.bucket]}${freqNote(a, S)}.`);
          if (a.guessed && !existed && !ex.confirmedBucket) L(`I wasn't sure where "${a.label}" belongs, so I filed it under free spending. Say "move ${a.label.toLowerCase()} to essentials" if that's wrong.`);
          res.changed = true; break;
        }
        case 'delta': {
          const ex = findByLabel(plan.expenses, a.label) || findByLabel(plan.incomes, a.label);
          if (!ex) { L(`I couldn't find "${a.label}" to change.`); break; }
          ex.monthly = r2(Math.max(0, ex.monthly + a.delta)); ex.amount = r2(Math.max(0, ex.amount + a.delta)); ex.freq = ex.freq || 'monthly';
          L(`${ex.label} is now ${money_(ex.monthly)} a month.`); res.changed = true; break;
        }
        case 'remove': {
          let found = false;
          const e = findByLabel(plan.expenses, a.label); if (e) { plan.expenses = plan.expenses.filter(x => x !== e); L(`Removed ${e.label}.`); found = true; }
          if (!found) { const i = findByLabel(plan.incomes, a.label); if (i) { plan.incomes = plan.incomes.filter(x => x !== i); L(`Removed income "${i.label}".`); found = true; } }
          if (!found) { const g = findByLabel(goalsList, a.label, 'name'); if (g && g.fromPlan) { g.monthly = 0; L(`Stopped setting money aside for ${g.name}. The goal is still in your Savings tab.`); found = true; } }
          if (!found) L(`I couldn't find "${a.label}" in your plan.`); else res.changed = true;
          break;
        }
        case 'move': {
          const ex = findByLabel(plan.expenses, a.label);
          if (!ex) { L(`I couldn't find "${a.label}" in your plan.`); break; }
          ex.bucket = a.bucket; ex.confirmedBucket = true; L(`Moved ${ex.label} to ${BUCKET_NAME[a.bucket]}.`); res.changed = true; break;
        }
        case 'purchase': {
          model.purchases = model.purchases || [];
          model.purchases.push({ id: uid(), type: 'purchase', amount: a.amount, note: cap1(a.label), date: a.date, bucket: a.bucket });
          L(`Logged ${money_(a.amount)} for ${a.label.toLowerCase()} against ${BUCKET_NAME[a.bucket].toLowerCase()}.`); res.changed = true; break;
        }
        case 'goal': applyGoal(a); break;
        case 'plan': applyPlan(a); break;
        case 'note': L(a.text); break;
        case 'unlabelled': L(`I caught ${money_(a.amount)}, but not what it's for. Try "${money_(a.amount)} for groceries".`); res.answered = true; break;
        case 'error': L(a.text); res.answered = true; break;
        case 'undo': res.undo = true; break;
        case 'reset':
          res.pending = { type: 'reset' };
          L('This clears your income, expenses and plan type. Your savings goals stay in the Savings tab. Say "yes" to confirm.'); res.answered = true; break;
        case 'confirm':
          if (P && P.type === 'ratios') {
            plan.type = 'custom'; plan.ratios = Object.assign({}, P.ratios);
            L(`Done — plan is now ${P.ratios.needs}/${P.ratios.wants}/${P.ratios.savings}.`); res.changed = true;
          } else if (P && P.type === 'reset') {
            plan.incomes = []; plan.expenses = []; plan.type = 'classic'; plan.ratios = { needs: 50, wants: 30, savings: 20 }; plan.payFirst = null;
            res.reset = true; res.changed = true; L('Plan cleared. Tell me what you earn to start again.'); res.say = 'Plan cleared. Tell me what you earn to start again.';
          } else { L('Nothing waiting for a yes right now.'); res.answered = true; }
          break;
        case 'decline': L(P ? 'No problem — leaving it as it is.' : 'Okay.'); res.answered = true; break;
        case 'ask': answer(a); break;
      }
    });

    const b = compute(model, { now, savedFn });

    if (res.changed && !res.reset) {
      // guardrails
      if (b.income > 0 && !res.pending) {
        const al = b.alerts.find(x => x.kind === 'needs');
        if (al) {
          const sg = suggestRatios(b);
          let msg = `Heads up: essentials are ${money_(al.over)} over your ${Math.round(b.needs.pct)}% cap (${money_(b.needs.cap)}).`;
          if (sg) {
            const f = sg.from, t2 = sg.to;
            const cut = t2.wants < f.wants ? `trimming free spending from ${f.wants}% to ${t2.wants}%` : `trimming savings from ${f.savings}% to ${t2.savings}%`;
            msg += ` Want me to switch to ${t2.needs}/${t2.wants}/${t2.savings}, ${cut}${t2.savings >= f.savings ? ' so savings stay protected' : ''}? Say "yes".`;
            res.pending = { type: 'ratios', ratios: t2 };
          } else msg += ' Essentials are taking most of your income, so no ratio change can fix it. The fix is to trim an essential cost or earn more.';
          L(msg);
        }
        if (b.alerts.find(x => x.kind === 'savings') && !res.pending) L(`Your goals need ${money_(b.savings.committed)} a month but the savings bucket is ${money_(b.savings.cap)}. Stretch a deadline or raise savings.`);
        if (b.alerts.find(x => x.kind === 'wants')) L(`Free spending is ${money_(-b.wants.remaining)} over its ${money_(b.wants.cap)} cap.`);
        if (b.alerts.find(x => x.kind === 'total')) L(`You're planning ${money_(b.totalCommitted - b.income)} more than you earn.`);
      }
    }

    if (!res.say) res.say = res.answered && res.lines.length ? res.lines[0] : summarySentence(b, model, S, {});
    if (res.changed && !res.answered && !res.reset) res.summary = res.say;
    return res;
  }

  /* --- sub-actions (closures over res/model) --- */
  function applyGoal(a) {
    const S = model.settings.symbol || '$';
    const m_ = n => money(n, S);
    let g = findByLabel(goalsList, a.name, 'name');
    let target = a.target, monthly = a.monthly, months = a.months, deadline = a.deadline;
    if (monthly != null && target != null && months == null) months = target / monthly;
    if (target != null && months != null && monthly == null) monthly = r2(target / Math.max(months, 1));
    if (monthly != null && months != null && target == null) target = r2(monthly * months);
    if (!deadline && months != null) deadline = toISO(addMonths(now, Math.ceil(months)));

    if (!g) {
      g = { id: uid(), name: a.name, amount: target != null ? target : (monthly || 0), mode: target != null ? 'goal' : 'habit', deadline: target != null ? (deadline || '') : '', interval: 'Monthly', reminderTime: '20:00', created: toISO(now), lastPromptKey: toISO(now).slice(0, 7), fromPlan: true, monthly: 0 };
      goalsList.push(g);
    } else {
      if (target != null) { g.amount = target; g.mode = 'goal'; }
      if (target != null && deadline) g.deadline = deadline;
    }
    if (monthly != null) g.monthly = r2(monthly);
    else if (target != null) g.monthly = g.monthly || 0;
    g.fromPlan = true;

    if (g.mode === 'habit') { g.amount = g.monthly || g.amount; L(`Saving ${m_(g.monthly)} a month toward ${g.name}.`); }
    else if (g.monthly > 0) {
      const left = Math.max(0, g.amount - (savedFn ? savedFn(g) : 0));
      const n = Math.ceil(left / g.monthly - 0.02);
      L(`${g.name}: ${m_(g.amount)} goal, ${m_(g.monthly)} a month → about ${plural(Math.max(n, 0), 'month')}${deadline ? ` (by ${niceMonth(deadline)})` : ''}.`);
      if (!g.deadline && g.mode === 'goal') g.deadline = toISO(addMonths(now, Math.max(n, 1)));
    } else {
      const b0 = compute(model, { now, savedFn });
      const avail = Math.max(0, b0.general);
      L(`${g.name}: ${m_(g.amount)} goal added to Savings.` + (avail > 0 ? ` Putting your whole ${m_(avail)} of general savings into it would get you there in about ${plural(Math.ceil(g.amount / avail), 'month')}. Say "put ${m_(Math.min(avail, g.amount))} a month toward ${g.name.toLowerCase()}" to set the pace.` : ' Tell me what you earn so I can work out a pace.'));
    }
    res.changed = true;
  }

  function applyPlan(a) {
    const S = model.settings.symbol || '$';
    const m_ = n => money(n, S);
    const bBefore = compute(model, { now, savedFn });
    if (a.plan === 'classic' || a.plan === 'aggressive') {
      plan.type = a.plan; plan.ratios = Object.assign({}, PRESETS[a.plan]);
      L(`Switched to ${PLAN_NAME[a.plan]}.`);
    } else if (a.plan === 'payfirst') {
      plan.type = 'payfirst';
      const inc = bBefore.income;
      if (a.payFirst != null) plan.payFirst = a.payFirst;
      else if (a.payFirstPct != null) plan.payFirst = inc > 0 ? r2(inc * a.payFirstPct / 100) : null;
      else if (plan.payFirst == null) plan.payFirst = inc > 0 ? r2(inc * 0.2) : null;
      if (plan.payFirst != null) {
        L(`Pay yourself first: ${m_(plan.payFirst)} a month goes to savings before anything else. The rest is split about 5:3 between essentials and free spending.`);
        if (inc > 0 && plan.payFirst > inc) L(`That's more than you earn (${m_(inc)}), so I capped it.`);
      } else L('Pay yourself first is on. Tell me what you earn and how much to save first, e.g. "save 3,000 first".');
    } else if (a.plan === 'custom') {
      const cur = plan.type === 'custom' ? plan.ratios : (plan.type === 'payfirst' ? { needs: bBefore.needs.pct, wants: bBefore.wants.pct, savings: bBefore.savings.pct } : PRESETS[plan.type] || PRESETS.classic);
      const p = a.pct || {};
      const given = Object.keys(p);
      let n = p.needs, w = p.wants, s = p.savings;
      if (given.length === 3) { /* all given */ }
      else if (given.length === 2) { const miss = BUCKETS.find(k => p[k] == null); const v = 100 - given.reduce((t, k) => t + p[k], 0); if (miss === 'needs') n = v; if (miss === 'wants') w = v; if (miss === 'savings') s = v; }
      else if (given.length === 1) {
        const k = given[0]; const others = BUCKETS.filter(x => x !== k); const remain = 100 - p[k];
        const base = others.reduce((t, x) => t + cur[x], 0) || 1;
        const vals = {}; others.forEach(x => { vals[x] = Math.round(cur[x] / base * remain); });
        vals[others[1]] = remain - vals[others[0]]; vals[k] = p[k];
        n = vals.needs; w = vals.wants; s = vals.savings;
      }
      if ([n, w, s].some(v => v == null || v < 0) || Math.abs(n + w + s - 100) > 0.01) {
        L(`Those percentages come to ${r2((n || 0) + (w || 0) + (s || 0))}%. They need to total 100%.`); res.answered = true; return;
      }
      plan.type = 'custom'; plan.ratios = { needs: n, wants: w, savings: s };
      L(`Custom plan: ${n}% essentials, ${w}% free spending, ${s}% savings.`);
    }
    res.changed = true;
  }

  function answer(a) {
    const S = model.settings.symbol || '$';
    const m_ = n => money(n, S);
    const b = compute(model, { now, savedFn });
    res.answered = true;
    if (a.kind === 'help') {
      L('Just tell me about your money in plain English, by voice or text:');
      EXAMPLES.forEach(e => L('• “' + e + '”'));
      L('You can also say “how much can I spend per day?”, “remove groceries”, “move gym to essentials” or “undo”.');
      res.say = 'Tell me what you earn and what you pay each month, and I will build your plan.'; return;
    }
    if (b.income <= 0) { L('I need your income first. Try “I earn 23,000 a month”.'); res.say = 'Tell me what you earn first.'; return; }
    if (a.kind === 'summary') {
      L(`Income ${m_(b.income)} a month · ${PLAN_NAME[plan.type]}${plan.type === 'custom' ? ` (${Math.round(b.needs.pct)}/${Math.round(b.wants.pct)}/${Math.round(b.savings.pct)})` : ''}`);
      BUCKETS.forEach(k => L(`${BUCKET_NAME[k]}: ${m_(b[k].remaining)} left of ${m_(b[k].cap)} (${m_(b[k].used)} used)`));
      L(`Guilt-free spending works out to about ${m_(b.perDay)} a day.`);
      res.say = summarySentence(b, model, S, { plain: true });
    } else if (a.kind === 'left') {
      L(`You have ${m_(b.wants.remaining)} of free spending left this month (${m_(b.wants.remaining / Math.max(1, b.daysLeft))} a day for the next ${b.daysLeft} days).`);
      L(`Essentials: ${m_(b.needs.remaining)} left. Savings: ${m_(b.savings.remaining)} still unassigned.`);
      res.say = `You have ${m_(b.wants.remaining)} left to spend freely this month.`;
    } else if (a.kind === 'perday') {
      L(`Your free spending allows about ${m_(b.perDay)} a day. With ${m_(b.wants.remaining)} left and ${b.daysLeft} days to go, that's ${m_(b.wants.remaining / Math.max(1, b.daysLeft))} a day from here.`);
      res.say = `About ${m_(b.wants.remaining / Math.max(1, b.daysLeft))} a day from here.`;
    } else if (a.kind === 'afford') {
      const bucket = /\b(?:grocer|food|rent|bond|mortgage|electric|fuel|petrol|medic|doctor|school|insurance|transport|water|bill)/.test(a.label || '') ? 'needs' : 'wants';
      const rem = b[bucket].remaining, gen = b.general;
      const what = a.label ? ` for ${a.label}` : '';
      let msg;
      if (rem >= a.amount) msg = `Yes — ${m_(a.amount)}${what} fits inside your ${BUCKET_SPOKEN[bucket]}. You'd still have ${m_(rem - a.amount)} left this month.`;
      else if (rem + gen >= a.amount) msg = `Not from ${BUCKET_SPOKEN[bucket]} alone — that's ${m_(a.amount - Math.max(0, rem))} more than you have left (${m_(Math.max(0, rem))}). You could cover the gap from general savings (${m_(gen)} unassigned), but it would slow your savings.`;
      else msg = `That's beyond what's available this month: ${m_(Math.max(0, rem))} in ${BUCKET_SPOKEN[bucket]} plus ${m_(gen)} of general savings.`;
      L(msg); res.say = msg;
    } else if (a.kind === 'howlong') {
      const pace = b.general;
      if (pace <= 0) { L('There\'s no unassigned savings each month right now, so I can\'t work out a timeline. Try changing the plan or trimming costs.'); res.say = 'There is no spare savings each month right now.'; return; }
      const n = Math.ceil(a.amount / pace - 0.02), d = addMonths(now, n);
      const msg = `At ${m_(pace)} a month of general savings, ${m_(a.amount)} takes about ${plural(n, 'month')} (around ${MONTHS[d.getMonth()]} ${d.getFullYear()}).`;
      L(msg); res.say = msg;
    }
  }
}

function niceMonth(iso) { const p = String(iso).split('-'); return MONTHS[(+p[1] || 1) - 1] + ' ' + p[0]; }

function summarySentence(b, model, S, opts) {
  const m_ = n => money(n, S);
  if (!b || b.income <= 0) return 'Got it. Tell me what you earn and I\'ll build the plan.';
  const plan = ensurePlan(model.plan);
  const needsItems = plan.expenses.filter(e => e.bucket === 'needs');
  const rem = k => Math.max(0, b[k].remaining);
  let lead = '';
  if (b.needs.committed > 0) lead = needsItems.length === 1 && b.needs.committed === needsItems[0].monthly ? `With ${m_(needsItems[0].monthly)} going to ${needsItems[0].label.toLowerCase()}, ` : `With ${m_(b.needs.committed)} already spoken for, `;
  let body = `you have ${m_(rem('needs'))} ${lead ? 'left ' : ''}for essentials, ${m_(rem('wants'))} to spend freely, and ${m_(rem('savings'))} for savings.`;
  if (!lead) body = body.charAt(0).toUpperCase() + body.slice(1);
  return (opts && opts.plain ? '' : 'Got it. ') + lead + body;
}

/* ---------- live preview chips + highlighting ---------- */
function preview(input, ctx) {
  const parsed = parse(input, ctx);
  const S = (ctx && ctx.symbol) || CURRENCY_SYMBOL[parsed.currency] || '$';
  const chips = [];
  parsed.actions.forEach(a => {
    switch (a.type) {
      case 'income': chips.push({ kind: 'income', text: `${a.label} ${money(a.monthly, S)}/mo` }); break;
      case 'expense': chips.push({ kind: a.bucket, text: `${a.label} ${money(a.monthly, S)} · ${BUCKET_NAME[a.bucket]}` }); break;
      case 'goal': chips.push({ kind: 'savings', text: `${a.name}${a.target != null ? ' ' + money(a.target, S) : ''}${a.monthly != null ? ' · ' + money(a.monthly, S) + '/mo' : ''}${a.months ? ' · ' + (Math.round(a.months * 10) / 10) + ' mo' : ''}` }); break;
      case 'plan': chips.push({ kind: 'plan', text: a.plan === 'custom' ? 'Custom plan' : PLAN_NAME[a.plan] }); break;
      case 'purchase': chips.push({ kind: a.bucket, text: `Spent ${money(a.amount, S)} · ${a.label}` }); break;
      case 'remove': chips.push({ kind: 'plan', text: `Remove ${a.label}` }); break;
      case 'move': chips.push({ kind: a.bucket, text: `${a.label} → ${BUCKET_NAME[a.bucket]}` }); break;
      case 'ask': chips.push({ kind: 'plan', text: 'Question' }); break;
      default: break;
    }
  });
  return chips;
}

function escHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function highlight(text) {
  const s = String(text || '');
  const NUM = '\\d+(?:[ ,]\\d{3})*(?:\\.\\d+)?';
  const re = new RegExp('((?:[$€£]|\\bR(?=\\s?\\d))\\s?' + NUM + '(?:\\s?(?:k|m|thousand|million|grand)\\b)?|' + NUM + '\\s?(?:k|thousand|million|grand|%|percent)\\b|' + NUM + '%?)|\\b(earn|earning|salary|income|paid|wage|wages|make|makes)\\b|\\b(rent|mortgage|bond|groceries|grocery|utilities|electricity|transport|fuel|petrol|insurance|internet|phone|school|loan|medical|food)\\b|\\b(save|saving|savings|goal|trip|deposit|emergency)\\b|\\b(subscriptions?|netflix|spotify|entertainment|eating out|takeaways?|coffee|gym|shopping|clothes|fun|holiday)\\b', 'gi');
  let out = '', last = 0, m;
  while ((m = re.exec(s))) {
    out += escHtml(s.slice(last, m.index));
    const cls = m[1] ? 'hl-num' : m[2] ? 'hl-in' : m[3] ? 'hl-need' : m[4] ? 'hl-sav' : 'hl-want';
    out += `<mark class="${cls}">${escHtml(m[0])}</mark>`;
    last = m.index + m[0].length;
    if (m[0].length === 0) re.lastIndex++;
  }
  return out + escHtml(s.slice(last));
}

/* make text friendly for speech synthesis */
function speakable(text, sym) {
  const words = { '$': 'dollars', 'R': 'rand', '€': 'euros', '£': 'pounds' };
  return String(text).replace(/([−-]?)([$€£]|R)(\d[\d,]*(?:\.\d+)?)/g, (m, neg, s, n) => (neg ? 'minus ' : '') + n.replace(/,/g, '') + ' ' + (words[s] || '')).replace(/[“”"•]/g, '').replace(/\s+/g, ' ');
}

const api = { parse, apply, compute, suggestRatios, defaultPlan, ensurePlan, money, classify, normalize, preview, highlight, speakable, goalActive, EXAMPLES, BUCKETS, BUCKET_NAME, PLAN_NAME, PRESETS, CURRENCY_SYMBOL, toISO, addMonths };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.BudgitEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
