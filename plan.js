/* ==========================================================================
   Budgit v2 — Plan tab (voice + text budgeting)
   UI layer on top of engine.js. Uses the app's existing state, storage,
   savings goals and monthly-budget entries from script.js.
   ========================================================================== */
const PE = BudgitEngine;
let planPending = null;       // a suggestion waiting for "yes"
let planUndoStack = [];       // snapshots, newest last
let planRec = null, planListening = false, planVoiceText = '', planLastVoice = false;

const PL_ICON = {
  mic: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M19 10v1a7 7 0 0 1-14 0v-1M12 18v4M8 22h8"/></svg>',
  send: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  speaker: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/></svg>',
  speakerOff: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M22 9l-6 6M16 9l6 6"/></svg>',
  undo: '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  warn: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 9v4M12 17h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg>'
};

/* ---------- model glue ---------- */
function planSubsMonthly() {
  try { return (state.subs || []).filter(s => s.status === 'active').reduce((t, s) => t + monthlyCost(s), 0); } catch (e) { return 0; }
}
function planModel() {
  state.plan = PE.ensurePlan(state.plan);
  return { plan: state.plan, goals: state.savingsGoals, purchases: state.budgetEntries, settings: state.settings, subsMonthly: planSubsMonthly() };
}
function planCtx() { return { now: new Date(), savedFn: savingsGoalTotal }; }
function pm(n) { return PE.money(n, state.settings.symbol || '$'); }
function planBold(s) {
  return esc(s).replace(/([−-]?[$€£R]\d[\d,]*(?:\.\d+)?)/g, '<b>$1</b>');
}

function planSnapshot() {
  const p = JSON.parse(JSON.stringify(state.plan)); p.chat = [];
  return { plan: p, goals: JSON.parse(JSON.stringify(state.savingsGoals)), entries: JSON.parse(JSON.stringify(state.budgetEntries)), currency: state.settings.currency, symbol: state.settings.symbol, budget: state.settings.budget };
}
function planRestore(s) {
  const chat = (state.plan && state.plan.chat) || [];
  state.plan = s.plan; state.plan.chat = chat;
  state.savingsGoals = s.goals; state.budgetEntries = s.entries;
  state.settings.currency = s.currency; state.settings.symbol = s.symbol; state.settings.budget = s.budget;
}
function planPushUndo(snap) { planUndoStack.push(snap); if (planUndoStack.length > 15) planUndoStack.shift(); }

/* ---------- one pipeline for typed text, voice and taps ---------- */
function planSubmit(text, viaVoice, forcedActions) {
  const now = new Date();
  const parsed = forcedActions ? { actions: forcedActions, currency: null } : PE.parse(text, { now });
  const snap = planSnapshot();
  const res = PE.apply(planModel(), parsed.actions, { now, pending: planPending, currency: parsed.currency, savedFn: savingsGoalTotal });
  let reply = res;
  if (res.undo) {
    if (planUndoStack.length) { planRestore(planUndoStack.pop()); reply = { lines: ['Undone — back to how it was.'], say: 'Undone.' }; }
    else reply = { lines: ['Nothing to undo yet.'], say: 'Nothing to undo.' };
    planPending = null;
  } else {
    if (res.changed) planPushUndo(snap);
    planPending = res.pending || null;
  }
  state.plan.chat = (state.plan.chat || []).concat([
    { role: 'user', text, voice: !!viaVoice },
    { role: 'bot', lines: reply.lines || [], summary: reply.summary || '' }
  ]).slice(-40);
  saveState();
  render();
  if (res.currencyChanged) { try { refreshExchangeRates(); } catch (e) {} }
  planShowReply(reply);
  if (viaVoice && state.settings.speakReplies !== false) {
    const alerts = (reply.lines || []).filter(l => /^Heads up/.test(l));
    planSpeak([reply.say].concat(alerts).filter(Boolean).join(' '));
  }
  return reply;
}
function planSubmitText(t, viaVoice) { planSubmit(t, viaVoice); }

/* ---------- composer ---------- */
function planInputKey(e) { if (e.key === 'Enter') { e.preventDefault(); planSend(); } }
function planSend() {
  const inp = document.getElementById('pl-input'); if (!inp) return;
  const t = inp.value.trim(); if (!t) return;
  inp.value = ''; planPreview(); planSubmit(t, false);
}
function planPreview() {
  const inp = document.getElementById('pl-input'), box = document.getElementById('pl-preview');
  if (!inp || !box) return;
  planPreviewText(inp.value);
  document.getElementById('pl-composer-bar').classList.toggle('has-text', !!inp.value.trim());
}
function planPreviewText(text) {
  const box = document.getElementById('pl-preview'); if (!box) return;
  const t = String(text || '').trim();
  if (!t) { box.innerHTML = ''; return; }
  const chips = PE.preview(t, { now: new Date(), symbol: state.settings.symbol });
  box.innerHTML = chips.map(c => `<span class="pl-chip ${esc(c.kind)}">${esc(c.text)}</span>`).join('');
}
function planShowReply(reply) {
  const box = document.getElementById('pl-reply'); if (!box) return;
  const lines = (reply.lines || []).map(l => `<div class="pl-reply-line">${planBold(l)}</div>`).join('');
  const sum = reply.summary ? `<div class="pl-reply-sum">${planBold(reply.summary)}</div>` : '';
  if (!lines && !sum) { box.hidden = true; return; }
  box.innerHTML = `<button class="pl-reply-x" onclick="planHideReply()" aria-label="Dismiss">${PL_ICON.close}</button>${lines}${sum}`;
  box.hidden = false; box.scrollTop = 0;
}
function planHideReply() { const b = document.getElementById('pl-reply'); if (b) b.hidden = true; }

/* ---------- voice: speech in ---------- */
function planMicSupported() { return !!(window.SpeechRecognition || window.webkitSpeechRecognition); }
function planToggleMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showToast('Voice input isn\'t supported in this browser — try Chrome, Edge or Safari. Typing works everywhere.'); return; }
  if (planListening) { try { planRec.stop(); } catch (e) {} return; }
  planStopSpeaking();
  const rec = new SR(); planRec = rec;
  rec.lang = navigator.language || 'en-US';
  rec.interimResults = true; rec.continuous = false; rec.maxAlternatives = 1;
  let finalText = '', failed = false;
  planVoiceText = '';
  rec.onstart = () => { planListening = true; planMicUI(true); planShowLive(''); };
  rec.onresult = e => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript + ' '; else interim += r[0].transcript;
    }
    planVoiceText = (finalText + interim).trim();
    planShowLive(planVoiceText); planPreviewText(planVoiceText);
  };
  rec.onerror = e => {
    failed = true;
    const msg = {
      'not-allowed': 'Microphone access is blocked. Allow it in your browser\'s site settings, then try again.',
      'service-not-allowed': 'Voice input is blocked here. Open Budgit from localhost or https, or type instead.',
      'no-speech': 'I didn\'t hear anything. Tap the mic and try again.',
      'audio-capture': 'No microphone was found.',
      'network': 'Voice input needs an internet connection in this browser.',
      'aborted': ''
    }[e.error];
    if (msg !== '') showToast(msg || 'Voice input stopped. You can type instead.');
  };
  rec.onend = () => {
    planListening = false; planMicUI(false); planHideLive();
    const txt = (finalText || planVoiceText).trim();
    planVoiceText = ''; planPreviewText('');
    if (txt) planSubmit(txt, true);
    else if (!failed) showToast('I didn\'t catch that. Tap the mic and try again.');
  };
  try { rec.start(); } catch (err) { planListening = false; planMicUI(false); showToast('Couldn\'t start the microphone. Try again in a moment.'); }
}
function planMicUI(on) {
  const b = document.getElementById('pl-mic'); if (!b) return;
  b.classList.toggle('listening', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.setAttribute('aria-label', on ? 'Stop listening' : 'Speak');
}
function planShowLive(text) {
  const box = document.getElementById('pl-live'); if (!box) return;
  box.hidden = false;
  box.innerHTML = `<div class="pl-live-label"><span class="pl-pulse"></span>Listening…</div><div class="pl-live-text">${text ? PE.highlight(text) : '<span class="pl-live-hint">Try: “I earn 23,000 a month and my rent is 8,000”</span>'}</div>`;
}
function planHideLive() { const b = document.getElementById('pl-live'); if (b) { b.hidden = true; b.innerHTML = ''; } }

/* ---------- voice: speech out ---------- */
function planSpeak(text) {
  if (!text || !('speechSynthesis' in window)) return;
  try {
    const u = new SpeechSynthesisUtterance(PE.speakable(text));
    u.lang = navigator.language || 'en-US'; u.rate = 1.03;
    window.speechSynthesis.cancel(); window.speechSynthesis.speak(u);
  } catch (e) {}
}
function planStopSpeaking() { try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (e) {} }
function planToggleSpeak() {
  state.settings.speakReplies = state.settings.speakReplies === false ? true : false;
  saveState(); updateSpeakBtn();
  if (state.settings.speakReplies === false) planStopSpeaking();
  showToast(state.settings.speakReplies === false ? 'Voice replies off' : 'Budgit will read replies aloud when you speak');
}
function updateSpeakBtn() {
  const b = document.getElementById('pl-speak-btn'); if (!b) return;
  const on = state.settings.speakReplies !== false;
  b.innerHTML = on ? PL_ICON.speaker : PL_ICON.speakerOff;
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  b.title = on ? 'Reading replies aloud after you speak' : 'Voice replies off';
}
function updateUndoBtn() { const b = document.getElementById('pl-undo-btn'); if (b) b.hidden = !planUndoStack.length; }
function planUndo() { planSubmit('Undo', false, [{ type: 'undo' }]); }

/* ---------- tab hook (called from switchTab in script.js) ---------- */
function onPlanTab(tab) {
  const c = document.getElementById('plan-composer'); if (!c) return;
  c.classList.toggle('show', tab === 'plan');
  if (tab !== 'plan') {
    if (planListening) { try { planRec.stop(); } catch (e) {} }
    planStopSpeaking();
  } else planPreview();
}

/* ---------- render ---------- */
function renderPlan() {
  const el = document.getElementById('plan-body'); if (!el) return;
  const b = PE.compute(planModel(), planCtx());
  let h = '';
  if (b.income <= 0) h += planHero();
  else h += planOverview(b) + planTypeChips(b) + planAlerts(b) + planBuckets(b);
  h += planGoalsHtml(b) + planLedger(b);
  if (b.income > 0) h += planActions(b);
  h += planChat();
  el.innerHTML = h;
  updateUndoBtn(); updateSpeakBtn();
}

function planHero() {
  return `<div class="pl-hero fade-in">
    <div class="pl-hero-mic">${PL_ICON.mic}</div>
    <h2>Speak it. Plan it.</h2>
    <p>Tell Budgit what you earn and what you pay, in your own words. It does the maths and splits your money into essentials, free spending and savings.</p>
    <div class="pl-ex-list">${PE.EXAMPLES.map((e, i) => `<button class="pl-ex" onclick="planUseExample(${i})">“${esc(e)}”</button>`).join('')}</div>
    <div class="pl-hero-note">Tap an example to try it, tap the mic below to talk, or just type.</div>
  </div>`;
}
function planUseExample(i) { planSubmit(PE.EXAMPLES[i], false); }

function planOverview(b) {
  const p = b.plan, names = PE.PLAN_NAME;
  const label = p.type === 'custom' ? `Custom ${Math.round(b.needs.pct)}/${Math.round(b.wants.pct)}/${Math.round(b.savings.pct)}` : names[p.type];
  const n = p.incomes.length;
  return `<div class="overview-card pl-overview fade-in">
    <div class="overview-top"><div class="overview-title">Money in</div><div class="pl-planname">${esc(label)}</div></div>
    <div class="overview-amount">${esc(pm(b.income))}<span class="cents"> / month</span></div>
    <div class="overview-sub">${n > 1 ? n + ' income sources' : 'Monthly income'} · about ${esc(pm(b.perDay))} a day to spend freely</div>
    <div class="pl-split">
      <span class="needs" style="flex:${Math.max(b.needs.pct, 0.1)}"></span><span class="wants" style="flex:${Math.max(b.wants.pct, 0.1)}"></span><span class="savings" style="flex:${Math.max(b.savings.pct, 0.1)}"></span>
    </div>
    <div class="pl-legend">
      ${PE.BUCKETS.map(k => `<div class="pl-leg ${k}"><span class="pl-dot"></span><div><b>${Math.round(b[k].pct)}%</b> ${esc(PE.BUCKET_NAME[k])}<small>${esc(pm(b[k].cap))}</small></div></div>`).join('')}
    </div>
  </div>`;
}

function planTypeChips(b) {
  const t = b.plan.type;
  const chip = (k, label) => `<button class="pl-type${t === k ? ' active' : ''}" onclick="planSetType('${k}')">${label}</button>`;
  return `<div class="pl-types">${chip('classic', 'Classic 50/30/20')}${chip('aggressive', 'Aggressive 50/20/30')}${chip('payfirst', 'Pay yourself first')}${chip('custom', 'Custom')}</div>`;
}
function planSetType(k) {
  if (k === 'classic' || k === 'aggressive') planSubmit('Switch to ' + PE.PLAN_NAME[k], false, [{ type: 'plan', plan: k }]);
  else if (k === 'payfirst') openPayFirstModal();
  else openCustomPlanModal();
}
function openPayFirstModal() {
  const b = PE.compute(planModel(), planCtx());
  const cur = state.plan.payFirst != null ? state.plan.payFirst : Math.round(b.income * 0.2);
  document.getElementById('modal-content').innerHTML = `<div class="modal-handle"></div>
    <div class="wizard-question">Pay yourself first</div>
    <p class="modal-copy">Lock in your savings first. Whatever is left is split between essentials and free spending.</p>
    <div class="form-group"><label class="form-label">Save each month (${esc(state.settings.currency)})</label>
    <input class="form-input" type="number" inputmode="decimal" min="0" step="1" id="pf-amount" value="${cur || ''}" placeholder="e.g. 5000"></div>
    <div class="wizard-nav"><button class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="savePayFirst()">Use this plan</button></div>`;
  document.getElementById('modal-overlay').classList.add('show');
}
function savePayFirst() {
  const v = parseFloat(document.getElementById('pf-amount').value);
  if (!(v >= 0)) { showToast('Enter how much to save each month'); return; }
  closeModal(); planSubmit('Pay myself first ' + v, false, [{ type: 'plan', plan: 'payfirst', payFirst: v }]);
}
function openCustomPlanModal() {
  const b = PE.compute(planModel(), planCtx());
  const r = { needs: Math.round(b.needs.pct), wants: Math.round(b.wants.pct), savings: Math.round(b.savings.pct) };
  r.savings = 100 - r.needs - r.wants;
  const f = (id, label, v) => `<div class="form-group" style="flex:1"><label class="form-label">${label}</label><input class="form-input" type="number" inputmode="decimal" min="0" max="100" step="1" id="${id}" value="${v}" oninput="customPlanSum()"></div>`;
  document.getElementById('modal-content').innerHTML = `<div class="modal-handle"></div>
    <div class="wizard-question">Custom plan</div>
    <p class="modal-copy">Choose how every 100% of your income is split. The three numbers need to add up to 100.</p>
    <div style="display:flex;gap:10px">${f('cp-needs', 'Essentials %', r.needs)}${f('cp-wants', 'Free %', r.wants)}${f('cp-savings', 'Savings %', r.savings)}</div>
    <div class="pl-sumhint" id="cp-sum"></div>
    <div class="wizard-nav"><button class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="saveCustomPlan()">Use this plan</button></div>`;
  document.getElementById('modal-overlay').classList.add('show');
  customPlanSum();
}
function customPlanVals() { return ['needs', 'wants', 'savings'].map(k => parseFloat(document.getElementById('cp-' + k).value) || 0); }
function customPlanSum() {
  const [n, w, s] = customPlanVals(), t = n + w + s, el = document.getElementById('cp-sum'); if (!el) return;
  el.textContent = t === 100 ? 'Total 100% ✓' : `Total ${t}% — adjust by ${Math.abs(100 - t)}%`;
  el.classList.toggle('ok', t === 100);
}
function saveCustomPlan() {
  const [n, w, s] = customPlanVals();
  if (Math.abs(n + w + s - 100) > 0.01 || n < 0 || w < 0 || s < 0) { showToast('The three numbers need to add up to 100'); return; }
  closeModal(); planSubmit(`Custom plan ${n}/${w}/${s}`, false, [{ type: 'plan', plan: 'custom', pct: { needs: n, wants: w, savings: s } }]);
}

function planAlerts(b) {
  if (!b.alerts.length) return '';
  const out = [];
  b.alerts.forEach(a => {
    if (a.kind === 'needs') {
      const sg = PE.suggestRatios(b);
      out.push(`<div class="pl-alert">${PL_ICON.warn}<div><strong>Essentials are ${esc(pm(a.over))} over their cap</strong>
        <span>${sg ? `Moving to ${sg.to.needs}/${sg.to.wants}/${sg.to.savings} would cover it${sg.to.savings >= sg.from.savings ? ' and keep your savings protected' : ''}.` : 'Essentials take most of your income, so no ratio change will fix it. Trim a cost or raise income.'}</span>
        ${sg ? `<button class="pl-alert-btn" onclick="planApplyRatios(${sg.to.needs},${sg.to.wants},${sg.to.savings})">Switch to ${sg.to.needs}/${sg.to.wants}/${sg.to.savings}</button>` : ''}</div></div>`);
    } else if (a.kind === 'wants') out.push(`<div class="pl-alert">${PL_ICON.warn}<div><strong>Free spending is ${esc(pm(a.over))} over</strong><span>You've planned or logged more than this month's free-spending cap.</span></div></div>`);
    else if (a.kind === 'savings') out.push(`<div class="pl-alert">${PL_ICON.warn}<div><strong>Your goals need more than the savings bucket</strong><span>They add up to ${esc(pm(b.savings.committed))} a month against a ${esc(pm(b.savings.cap))} bucket. Stretch a deadline or raise the savings %.</span></div></div>`);
    else if (a.kind === 'total') out.push(`<div class="pl-alert">${PL_ICON.warn}<div><strong>You're planning ${esc(pm(a.over))} more than you earn</strong><span>Remove or reduce something so the numbers fit.</span></div></div>`);
  });
  return `<div class="pl-alerts">${out.join('')}</div>`;
}
function planApplyRatios(n, w, s) { planSubmit(`Switch to ${n}/${w}/${s}`, false, [{ type: 'plan', plan: 'custom', pct: { needs: n, wants: w, savings: s } }]); }

function planBuckets(b) {
  const card = k => {
    const x = b[k], pct = x.cap > 0 ? Math.min(100, x.used / x.cap * 100) : 0;
    let sub = `${pm(x.committed)} planned`; if (x.spent > 0) sub += ` · ${pm(x.spent)} spent`; sub += ` · cap ${pm(x.cap)}`;
    let extra = '';
    if (k === 'wants') extra = `<div class="pl-extra">≈ ${esc(pm(b.perDay))} a day, guilt-free</div>`;
    if (k === 'savings') extra = `<div class="pl-extra">${b.goalsMonthly > 0 ? 'Goals ' + esc(pm(b.goalsMonthly)) + ' · ' : ''}General savings ${esc(pm(b.general))}</div>`;
    return `<div class="pl-bucket ${k}${x.over ? ' over' : ''}">
      <div class="pl-b-top"><span class="pl-dot"></span><strong>${esc(PE.BUCKET_NAME[k])}</strong><span class="pl-pct">${Math.round(x.pct)}%</span></div>
      <div class="pl-b-amt">${x.over ? `<span class="neg">${esc(pm(-x.remaining))} over</span>` : `${esc(pm(x.remaining))}<small> left</small>`}</div>
      <div class="pl-bar"><span style="width:${pct}%"></span></div>
      <div class="pl-b-sub">${esc(sub)}</div>${extra}</div>`;
  };
  return `<div class="section"><div class="section-header"><div class="section-title">Where it goes</div></div><div class="pl-buckets">${PE.BUCKETS.map(card).join('')}</div></div>`;
}

function planGoalsHtml(b) {
  const goals = (state.savingsGoals || []).filter(g => Number(g.monthly) > 0);
  if (!goals.length && b.income <= 0) return '';
  const rows = goals.map(g => {
    const saved = savingsGoalTotal(g), target = Number(g.amount || 0);
    const isGoal = g.mode !== 'habit' && target > 0;
    const pct = isGoal ? Math.max(0, Math.min(100, saved / target * 100)) : 0;
    const left = Math.max(0, target - saved), months = isGoal ? Math.ceil(left / g.monthly - 0.02) : 0;
    const meta = isGoal ? (left <= 0 ? 'Goal reached' : `${pm(target)} goal · about ${months} month${months === 1 ? '' : 's'} to go`) : 'Ongoing saving habit';
    return `<div class="pl-goal" onclick="switchTab('savings')">
      <div class="goal-symbol">${g.mode === 'habit' ? '↻' : '◎'}</div>
      <div class="pl-goal-main"><strong>${esc(g.name)}</strong><span>${esc(meta)}</span>${isGoal ? `<div class="goal-progress"><span style="width:${pct}%"></span></div>` : ''}</div>
      <div class="pl-goal-amt">${esc(pm(g.monthly))}<small>/mo</small></div></div>`;
  }).join('');
  return `<div class="section"><div class="section-header"><div class="section-title">Savings goals</div><div class="section-link" onclick="switchTab('savings')">Open Savings</div></div>
    ${rows || `<div class="muted-note">Say “I want to save 40,000 for a house deposit in 10 months” or “put 2,000 toward my Japan trip”.</div>`}</div>`;
}

function planLedger(b) {
  const p = b.plan;
  if (!p.incomes.length && !p.expenses.length) return '';
  const names = PE.BUCKET_NAME;
  const freqTxt = e => (e.freq && e.freq !== 'monthly') ? `${pm(e.amount)} ${({ weekly: 'weekly', biweekly: 'every 2 weeks', daily: 'daily', yearly: 'yearly', quarterly: 'quarterly', 'twice-monthly': 'twice a month' })[e.freq] || e.freq}` : 'Monthly';
  const inc = p.incomes.map(i => `<div class="pl-row"><div class="pl-row-main"><strong>${esc(i.label)}</strong><span>${esc(freqTxt(i))}</span></div><div class="pl-amt in">+${esc(pm(i.monthly))}</div><button class="file-del" onclick="planDeleteRow('inc','${i.id}')" aria-label="Remove ${esc(i.label)}">${icon('trash', 16)}</button></div>`).join('');
  const exp = PE.BUCKETS.map(k => p.expenses.filter(e => e.bucket === k).map(e => `<div class="pl-row"><div class="pl-row-main"><strong>${esc(e.label)}</strong><span>${esc(freqTxt(e))}</span></div><button class="pl-tag ${k}" onclick="planCycleBucket('${e.id}')" aria-label="Move ${esc(e.label)} to another bucket">${esc(names[k])}</button><div class="pl-amt">−${esc(pm(e.monthly))}</div><button class="file-del" onclick="planDeleteRow('exp','${e.id}')" aria-label="Remove ${esc(e.label)}">${icon('trash', 16)}</button></div>`).join('')).join('');
  const subs = b.autoSubs > 0 ? `<div class="pl-row auto"><div class="pl-row-main"><strong>Subscriptions</strong><span>From your Subs tab</span></div><span class="pl-tag wants">${esc(names.wants)}</span><div class="pl-amt">−${esc(pm(b.autoSubs))}</div><span class="pl-row-gap"></span></div>` : '';
  const oneoff = (b.needs.spent + b.wants.spent) > 0 ? `<div class="pl-row auto"><div class="pl-row-main"><strong>Logged this month</strong><span>Purchases from your budget tracker</span></div><div class="pl-amt">−${esc(pm(b.needs.spent + b.wants.spent))}</div><span class="pl-row-gap"></span></div>` : '';
  const goals = b.goalsMonthly > 0 ? `<div class="pl-row auto"><div class="pl-row-main"><strong>Savings goals</strong><span>Set aside each month</span></div><span class="pl-tag savings">${esc(names.savings)}</span><div class="pl-amt">−${esc(pm(b.goalsMonthly))}</div><span class="pl-row-gap"></span></div>` : '';
  const left = b.unallocated;
  return `<div class="section"><div class="section-header"><div class="section-title">Your numbers</div></div>
    <div class="pl-ledger">${inc}${exp}${subs}${goals}${oneoff}
      <div class="pl-row total"><div class="pl-row-main"><strong>Not yet assigned</strong><span>Money in, minus everything above</span></div><div class="pl-amt ${left < -0.5 ? 'neg' : ''}">${esc(pm(left))}</div><span class="pl-row-gap"></span></div>
    </div>
    <div class="muted-note" style="margin-top:8px">Tap a coloured tag to move an item between buckets.</div></div>`;
}
function planCycleBucket(id) {
  const e = (state.plan.expenses || []).find(x => x.id === id); if (!e) return;
  planPushUndo(planSnapshot());
  const order = ['needs', 'wants', 'savings'];
  e.bucket = order[(order.indexOf(e.bucket) + 1) % 3]; e.confirmedBucket = true;
  saveState(); render(); showToast(e.label + ' → ' + PE.BUCKET_NAME[e.bucket]);
}
function planDeleteRow(kind, id) {
  planPushUndo(planSnapshot());
  if (kind === 'inc') state.plan.incomes = state.plan.incomes.filter(x => x.id !== id);
  else state.plan.expenses = state.plan.expenses.filter(x => x.id !== id);
  saveState(); render(); showToast('Removed — tap the undo arrow to bring it back');
}

function planActions(b) {
  return `<div class="section"><div class="pl-actions">
    <button class="btn btn-secondary" onclick="openPlanBudgetModal()">Use as monthly budget</button>
    <button class="btn btn-secondary pl-reset" onclick="planAskReset()">Start over</button></div></div>`;
}
function openPlanBudgetModal() {
  const b = PE.compute(planModel(), planCtx());
  const amt = Math.round(b.needs.cap + b.wants.cap);
  document.getElementById('modal-content').innerHTML = `<div class="modal-handle"></div>
    <div class="wizard-question">Use as monthly budget?</div>
    <p class="modal-copy">Your Insights budget will be set to <strong>${esc(pm(amt))}</strong> a month — essentials plus free spending, with your savings kept out of it.${state.settings.budget ? ` It is currently ${esc(pm(state.settings.budget))}.` : ''}</p>
    <div class="wizard-nav"><button class="btn btn-secondary" onclick="closeModal()">Cancel</button><button class="btn btn-primary" onclick="planSetBudget(${amt})">Set budget</button></div>`;
  document.getElementById('modal-overlay').classList.add('show');
}
function planSetBudget(amt) {
  planPushUndo(planSnapshot());
  state.settings.budget = amt; saveState(); closeModal(); render(); showToast('Monthly budget set to ' + pm(amt));
}
function planAskReset() {
  askConfirm('Start over?', 'Your income, expenses and plan type will be cleared. Your savings goals stay in the Savings tab. You can undo this straight afterwards.', 'Clear plan', () => {
    planPushUndo(planSnapshot());
    const p = state.plan; p.incomes = []; p.expenses = []; p.type = 'classic'; p.ratios = { needs: 50, wants: 30, savings: 20 }; p.payFirst = null; planPending = null;
    saveState(); render(); showToast('Plan cleared');
  });
}

function planChat() {
  const chat = (state.plan.chat || []).slice(-10);
  if (!chat.length) return '';
  const rows = chat.map(m => m.role === 'user'
    ? `<div class="pl-msg user"><div class="pl-bubble">${PE.highlight(m.text)}${m.voice ? '<span class="pl-voice-tag">voice</span>' : ''}</div></div>`
    : `<div class="pl-msg bot"><div class="pl-bubble">${(m.lines || []).map(l => `<div>${planBold(l)}</div>`).join('')}${m.summary ? `<div class="pl-bubble-sum">${planBold(m.summary)}</div>` : ''}</div></div>`).join('');
  return `<div class="section"><div class="section-header"><div class="section-title">Conversation</div><div class="section-link" onclick="planClearChat()">Clear</div></div><div class="pl-chat">${rows}</div></div>`;
}
function planClearChat() { state.plan.chat = []; saveState(); planHideReply(); renderPlan(); }

/* first paint (script.js has already run its own init) */
renderPlan();
