/*
 * 页面交互：把输入交给 core.js 算，再把结果和项目卡片画出来。
 * 不联网；你填的东西只存在这个标签页的 sessionStorage 里，关掉标签页就没了。
 */
(function () {
  'use strict';
  const QP = window.QP;
  const core = QP.core;
  const STORE_KEY = 'qp-v0';

  // This version draws Claude only. ChatGPT stays in the catalog data with shown:false and has no quiz control.
  const SERVICES = [
    {
      id: 'claude', name: 'Claude', shown: true,
      plans: [['pro', 'Pro'], ['max5', 'Max (5×)'], ['max20', 'Max (20×)'], ['team', 'Team / Enterprise'], ['other', 'Other plan']]
    },
    {
      id: 'chatgpt', name: 'ChatGPT（Codex）', shown: false,
      plans: [['plus', 'Plus'], ['pro', 'Pro'], ['business', 'Business / Team'], ['enterprise', 'Enterprise / Education'], ['other', 'Other plan']]
    }
  ];

  // 第 1 步的报错 field → 输入框 id 后缀
  const FIELD_INPUT = {
    plan: '-plan', sessionPct: '-s-pct', sessionCountdown: '-s-h', sessionClock: '-s-clock',
    weeklyPct: '-w-pct', weeklyDay: '-w-day', weeklyClock: '-w-clock'
  };

  const state = {
    results: {}, // 服务 id → core.computeService 的结果
    computedAt: null,
    edited: false, // 算完以后又改了数字，还没重新算
    stale: false, // 做完一个项目，旧结果过时了，要重新算
    done: [], // 做完的项目 id
    doneTitles: [],
    lastDone: '',
    filled: false, // a Fill succeeded since the last Mark done / Clear
    usageReady: false, // true after Fill succeeds, Try sample, or restored numbers
    manual: false, // Fill found no extension: show the fields so people can type by hand
    skipped: [] // Not this one (#33): project ids passed over; Get project and Fill again empty it
  };

  const $ = id => document.getElementById(id);

  function el(tag, attrs, children) {
    const node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(k => {
      const v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'onclick') node.addEventListener('click', v);
      else node.setAttribute(k, v);
    });
    (children || []).forEach(c => {
      if (c == null || c === false) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  const serviceOf = id => SERVICES.find(s => s.id === id);
  const shownServices = () => SERVICES.filter(s => s.shown);

  // ---------------- 第 1 步：①②③ 和示意图对齐 ----------------

  function copyFieldsHTML(s) {
    const p = s.id;
    const days = [1, 2, 3, 4, 5, 6, 0].map(d => '<option value="' + d + '">' + core.WEEKDAYS[d] + '</option>').join('');
    return '' +
      '<div class="copy-slot" data-slot="1">' +
      '  <h3><span class="map-mark" aria-hidden="true">①</span> <span class="mode-label" data-used="Session — % used" data-left="Session — % left">Session — % used</span></h3>' +
      '  <fieldset class="inline">' +
      '    <legend class="visually-hidden">Are the percentages used or left</legend>' +
      '    <label><input type="radio" name="' + p + '-mode" value="used" checked> % used</label>' +
      '    <label><input type="radio" name="' + p + '-mode" value="left"> % left</label>' +
      '    <p class="hint">Session and Weekly percentages both use this.</p>' +
      '  </fieldset>' +
      '  <label class="field"><span class="visually-hidden">Session percent</span>' +
      '    <span class="pct"><input type="text" inputmode="decimal" id="' + p + '-s-pct" autocomplete="off" placeholder="e.g. 72" aria-label="Session percent used" data-used-label="Session percent used" data-left-label="Session percent left"> %</span>' +
      '  </label>' +
      '</div>' +
      '<div class="copy-slot" data-slot="2">' +
      '  <h3><span class="map-mark" aria-hidden="true">②</span> Resets in</h3>' +
      '  <fieldset class="reset">' +
      '    <legend class="visually-hidden">Resets in</legend>' +
      '    <div class="choice">' +
      '      <input type="radio" name="' + p + '-s-reset" id="' + p + '-s-r-cd" value="countdown" checked>' +
      '      <label for="' + p + '-s-r-cd">In</label>' +
      '      <span class="unit"><input type="text" inputmode="numeric" class="short" id="' + p + '-s-h" autocomplete="off" aria-label="Resets in hours"> hr</span>' +
      '      <span class="unit"><input type="text" inputmode="numeric" class="short" id="' + p + '-s-m" autocomplete="off" aria-label="Resets in minutes"> min</span>' +
      '    </div>' +
      '    <div class="choice">' +
      '      <input type="radio" name="' + p + '-s-reset" id="' + p + '-s-r-ck" value="clock">' +
      '      <label for="' + p + '-s-r-ck">Or at</label>' +
      '      <input type="time" id="' + p + '-s-clock" aria-label="Resets at">' +
      '    </div>' +
      '  </fieldset>' +
      '  <p class="hint">Skip if unused or blank.</p>' +
      '</div>' +
      '<div class="copy-slot" data-slot="3">' +
      '  <h3><span class="map-mark" aria-hidden="true">③</span> <span class="mode-label" data-used="Weekly — % used" data-left="Weekly — % left">Weekly — % used</span></h3>' +
      '  <label class="field wk"><span class="field-label">Percent</span>' +
      '    <span class="pct"><input type="text" inputmode="decimal" id="' + p + '-w-pct" autocomplete="off" placeholder="e.g. 31" aria-label="Weekly percent used" data-used-label="Weekly percent used" data-left-label="Weekly percent left"> %</span>' +
      '  </label>' +
      '  <label class="field wk"><span class="field-label">Weekday</span> <select id="' + p + '-w-day" aria-label="Weekly reset weekday"><option value="">Choose</option>' + days + '</select></label>' +
      '  <label class="field wk"><span class="field-label">Time (optional)</span> <input type="time" id="' + p + '-w-clock" aria-label="Weekly reset time (optional)"></label>' +
      '  <p class="hint">If several weekly limits are listed, copy the fullest one.</p>' +
      '</div>';
  }

  // Sample numbers only. Get project stays a separate click, same as Fill.
  function fillExample() {
    const p = 'claude';
    const block = slot => document.querySelector('.map-block[data-slot="' + slot + '"]');
    const b1 = block('1');
    const b2 = block('2');
    const b3 = block('3');
    const plan = $(p + '-plan');
    if (!plan.value || plan.value === 'api') plan.value = 'pro';
    togglePlan(p);
    setRadio(p + '-mode', 'used');
    syncModeLabels(p);
    setRadio(p + '-s-reset', 'countdown');
    $(p + '-s-pct').value = b1.getAttribute('data-pct');
    $(p + '-s-h').value = b2.getAttribute('data-hours');
    $(p + '-s-m').value = b2.getAttribute('data-minutes');
    $(p + '-s-clock').value = '';
    $(p + '-w-pct').value = b3.getAttribute('data-pct');
    $(p + '-w-day').value = b3.getAttribute('data-day');
    $(p + '-w-clock').value = b3.getAttribute('data-clock');
    clearInvalid();
    // Back to the filled phase: numbers ready, Get project is the user's next click.
    state.usageReady = true;
    state.computedAt = null;
    state.results = {};
    state.edited = false;
    state.stale = false;
    $('calc-form').dispatchEvent(new Event('input', { bubbles: true }));
    renderResults();
    renderRecs();
    syncOnboarding();
    if (planChosen()) setPrimary('get');
    const getBtn = $('calc-btn');
    scrollToTarget(getBtn, 'center', getBtn);
  }

  function togglePlan(p) {
    const plan = $(p + '-plan').value;
    $(p + '-body').hidden = plan === 'api';
    $(p + '-api').hidden = plan !== 'api';
  }

  // 已用/还剩是①和③共用的。算的时候两个窗口用同一种；标题和读屏名字跟着选中的那个变。
  function syncModeLabels(p) {
    const left = radioValue(p + '-mode') === 'left';
    document.querySelectorAll('.mode-label').forEach(n => {
      const next = n.getAttribute(left ? 'data-left' : 'data-used');
      if (next) n.textContent = next;
    });
    [p + '-s-pct', p + '-w-pct'].forEach(id => {
      const n = $(id);
      if (!n) return;
      const next = n.getAttribute(left ? 'data-left-label' : 'data-used-label');
      if (next) n.setAttribute('aria-label', next);
    });
  }

  function radioValue(name) {
    const r = document.querySelector('input[name="' + name + '"]:checked');
    return r ? r.value : '';
  }

  // value 对不上任何选项时（比如存的数据坏了）不动，免得一个都没选上
  function setRadio(name, value) {
    const radios = Array.from(document.querySelectorAll('input[name="' + name + '"]'));
    if (value && !radios.some(r => r.value === value)) return;
    radios.forEach(r => { r.checked = r.value === value; });
  }

  function readService(p) {
    const v = suffix => $(p + suffix).value;
    return {
      plan: v('-plan'), mode: radioValue(p + '-mode'),
      sessionPct: v('-s-pct'), sessionResetType: radioValue(p + '-s-reset'),
      sessionH: v('-s-h'), sessionM: v('-s-m'), sessionClock: v('-s-clock'),
      weeklyPct: v('-w-pct'), weeklyDay: v('-w-day'), weeklyClock: v('-w-clock')
    };
  }

  function writeService(p, d) {
    const set = (suffix, value) => { if (typeof value === 'string') $(p + suffix).value = value; };
    set('-plan', d.plan);
    if ($(p + '-plan').selectedIndex < 0) $(p + '-plan').value = '';
    set('-s-pct', d.sessionPct); set('-s-h', d.sessionH); set('-s-m', d.sessionM); set('-s-clock', d.sessionClock);
    set('-w-pct', d.weeklyPct); set('-w-day', d.weeklyDay); set('-w-clock', d.weeklyClock);
    if (d.mode) setRadio(p + '-mode', d.mode);
    if (d.sessionResetType) setRadio(p + '-s-reset', d.sessionResetType);
    syncModeLabels(p);
    togglePlan(p);
  }

  function clearInvalid() {
    document.querySelectorAll('#calc-form [aria-invalid]').forEach(n => n.removeAttribute('aria-invalid'));
  }

  // ---------------- 第 1 步：算 ----------------

  function calculate() {
    if (state.stale) return; // the done state: only Fill again starts a new read, then Get project
    const now = QP.now();
    state.results = {};
    clearInvalid();
    shownServices().forEach(s => {
      const input = readService(s.id);
      if (!input.plan) return;
      const r = core.computeService(input, now);
      r.plan = input.plan;
      state.results[s.id] = r;
      if (!r.ok) {
        r.errors.forEach(e => {
          const node = $(s.id + (FIELD_INPUT[e.field] || ''));
          if (node) node.setAttribute('aria-invalid', 'true');
        });
      }
    });
    state.computedAt = now;
    state.edited = false;
    state.stale = false;
    state.skipped = core.skipsAfter(state.skipped, 'get-project');
    $('restore-note').hidden = true;
    save();
    renderResults();
    renderRecs();
    focusHeroAfterGet();
  }

  // Every scroll the page makes goes through here: Get project, Mark done, Undo, Fill again,
  // Fill, Try sample, Skip, and the manual fields. The reduced-motion preference is read on each
  // call (core.scrollBehaviorFor), so switching it mid-session applies to the next scroll:
  // reduce → behavior 'auto', an instant jump (css/style.css smooths html only for
  // no-preference); otherwise 'smooth'. Focus, if given, moves after the scroll starts and
  // without scrolling, so it never yanks the page.
  function scrollToTarget(node, block, focusNode) {
    if (node) node.scrollIntoView({ block: block || 'start', behavior: core.scrollBehaviorFor(window) });
    if (focusNode) focusNode.focus({ preventScroll: true });
  }

  // Opens More if it is closed, then scrolls to the Load unpacked steps.
  function revealLoadExtension() {
    const overflow = $('overflow');
    if (overflow) overflow.open = true;
    const target = $('load-extension');
    if (!target) return;
    scrollToTarget(target, 'start', target.querySelector('h3'));
  }

  // After Get project: bring the hero into view and put focus on its title (not the whole card).
  function focusHeroAfterGet() {
    const title = document.querySelector('#recs-list .card.hero h3');
    if (!title) return;
    scrollToTarget(title.closest('.card') || title, 'start', title);
  }

  // Failures only. A successful band is chips above the hero, never a result card.
  function errorNote(s, r) {
    if (r.notApplicable) {
      return el('p', {
        class: 'msg warn',
        'data-service': s.id,
        text: 'API billing has no session/weekly window — this tool doesn’t apply.'
      });
    }
    return el('div', { class: 'msg warn field-errors', 'data-service': s.id }, [
      el('p', { class: 'empty-title', text: 'Missing Session / Resets in / Weekly' }),
      el('ul', null, r.errors.map(e => el('li', { text: e.msg })))
    ]);
  }

  function renderResults() {
    const box = $('calc-results');
    box.textContent = '';
    if (!state.computedAt) return;
    const ids = Object.keys(state.results);
    if (!ids.length) {
      box.appendChild(el('p', { class: 'msg warn', text: 'Choose a plan, then Get project.' }));
      return;
    }
    // Stale warning is always drawn when stale; syncStaleWarning hides it only while the
    // Fill again banner is actually on screen (that banner already says what to do).
    if (state.stale) {
      box.appendChild(el('p', { class: 'msg warn', id: 'stale-warn', text: 'These numbers are out of date. Update them from Usage, then Get project.' }));
    } else if (state.edited) {
      box.appendChild(el('p', { class: 'msg warn', text: 'You changed the numbers. Click Get project to update.' }));
    }
    shownServices().forEach(s => {
      const r = state.results[s.id];
      if (r && !r.ok) box.appendChild(errorNote(s, r));
    });
    syncStaleWarning();
  }

  // ---------------- 第 2 步：问卷 ----------------

  // 多选题：领域、成果、给谁。都是同一种勾选小方块。
  const CHOICES = [
    { box: 'q-domains', name: 'q-domain', key: 'domains', list: () => QP.DOMAINS },
    { box: 'q-outputs', name: 'q-output', key: 'outputs', list: () => QP.OUTPUTS },
    { box: 'q-audiences', name: 'q-audience', key: 'audiences', list: () => QP.AUDIENCES }
  ];

  function buildChoiceChips() {
    CHOICES.forEach(c => {
      c.list().forEach(d => {
        $(c.box).appendChild(el('label', { class: 'chip' + (d.hint ? ' chip-2line' : '') }, [
          el('input', { type: 'checkbox', name: c.name, value: d.id }),
          el('span', null, [d.label, d.hint ? el('span', { class: 'chip-hint', text: 'e.g. ' + d.hint }) : null])
        ]));
      });
    });
  }

  const checkedValues = name => Array.from(document.querySelectorAll('input[name="' + name + '"]:checked')).map(i => i.value);

  function readQuiz() {
    const q = { other: $('q-other').value, wish: $('q-wish').value, service: radioValue('q-service') };
    CHOICES.forEach(c => { q[c.key] = checkedValues(c.name); });
    return q;
  }

  function writeQuiz(q) {
    CHOICES.forEach(c => {
      const ids = Array.isArray(q[c.key]) ? q[c.key] : [];
      document.querySelectorAll('input[name="' + c.name + '"]').forEach(i => { i.checked = ids.indexOf(i.value) !== -1; });
    });
    if (typeof q.other === 'string') $('q-other').value = q.other;
    if (typeof q.wish === 'string') $('q-wish').value = q.wish;
    setRadio('q-service', q.service || '');
  }

  // 用哪个服务的剩余来推荐：问卷第 5 题选了就用它；没选就用算过的那个；两个都算了就用剩得多的。
  // 只挑一个，不相加。
  function pickService(quiz) {
    if (quiz.service) {
      const chosen = serviceOf(quiz.service);
      if (chosen && chosen.shown) return { id: quiz.service, reason: 'chosen' };
    }
    const ok = SERVICES.filter(s => state.results[s.id] && state.results[s.id].ok);
    if (!ok.length) {
      const any = SERVICES.find(s => state.results[s.id]);
      return any ? { id: any.id, reason: 'only' } : null;
    }
    if (ok.length === 1) return { id: ok[0].id, reason: 'only' };
    const bandOf = s => core.rank(state.results[s.id].band);
    if (bandOf(ok[0]) === bandOf(ok[1])) return { id: ok[0].id, reason: 'tie' };
    const best = ok.slice().sort((a, b) => bandOf(b) - bandOf(a))[0];
    return { id: best.id, reason: 'bigger' };
  }

  // ---------------- 第 3 步：推荐卡片 ----------------

  // One project card: title, a one-line why, folded steps, then Copy for Claude and Mark done.
  function whyLine(p) {
    const why = p.why || { band: '', matches: [], summary: '' };
    if (why.matches && why.matches.length) return why.matches.join(' ');
    if (why.summary) return why.summary;
    return why.band || '';
  }

  // A polite live region's voice, for a line a screen reader should hear once. say() empties
  // the region and puts the words in SAY_MS later, so the same words twice are read twice;
  // hush() empties it and drops a say that is still waiting. A region that has left the page
  // (its card was re-drawn) is left alone.
  const SAY_MS = 100;
  function voiceOf(live) {
    let timer = 0;
    return {
      say(text) {
        clearTimeout(timer);
        live.textContent = '';
        timer = setTimeout(() => {
          timer = 0;
          if (live.isConnected) live.textContent = text;
        }, SAY_MS);
      },
      hush() {
        clearTimeout(timer);
        timer = 0;
        live.textContent = '';
      }
    };
  }

  // Copy for Claude: copies core.projectClipboardText(p); the label says Copied for 2s and the
  // live region says it once per click. No clipboard, a refused write, or a writeText still
  // pending after ~1s: a read-only textarea under the buttons holds the text, all selected,
  // with the ⌘C / Ctrl+C hint. If writeText succeeds late (after that timeout fired), the
  // manual-copy box stays visible (intended) and the label does not say Copied. Never saves,
  // scrolls, or marks anything done. renderRecs may redraw the card while a write is pending
  // or a timer runs; late callbacks find their nodes detached and leave them alone.
  const COPY_LABEL = 'Copy for Claude';
  const COPY_DONE = 'Copied. Go paste.'; // the button: short enough to stay on one line, so the row keeps its height
  const COPY_SAID = 'Copied. Paste it into Claude.'; // the live region: the full sentence
  const COPY_HINT = 'Press ⌘C / Ctrl+C';
  const COPY_RESET_MS = 2000;
  const COPY_WRITE_MS = 1000; // a writeText that never settles opens the fallback, same as a refusal
  let copyHintIds = 0;

  function copyParts(p) {
    const button = el('button', { type: 'button', class: 'secondary copy-btn', text: COPY_LABEL });
    const fallback = el('div', { class: 'copy-fallback' });
    fallback.hidden = true;
    const live = el('p', { class: 'visually-hidden', 'aria-live': 'polite', 'aria-atomic': 'true' });
    const voice = voiceOf(live);
    let area = null; // made on the first failed copy, then reused
    let clicks = 0;
    let resetTimer = 0;

    function setLabel(text) {
      if (button.textContent !== text) button.textContent = text;
    }

    function copied() {
      // Safari does not focus a clicked button, so focus may still be in the textarea.
      if (fallback.contains(document.activeElement)) button.focus({ preventScroll: true });
      fallback.hidden = true;
      setLabel(COPY_DONE);
      clearTimeout(resetTimer); // a second click starts the 2s again
      resetTimer = setTimeout(() => {
        resetTimer = 0;
        if (!button.isConnected) return;
        setLabel(COPY_LABEL);
        voice.hush();
      }, COPY_RESET_MS);
      voice.say(COPY_SAID);
    }

    function showFallback(text) {
      clearTimeout(resetTimer);
      resetTimer = 0;
      setLabel(COPY_LABEL);
      if (!area) {
        const hintId = 'copy-hint-' + (++copyHintIds);
        area = el('textarea', { readonly: 'readonly', rows: '6', 'aria-label': 'Text for Claude', 'aria-describedby': hintId });
        fallback.appendChild(area);
        fallback.appendChild(el('p', { class: 'hint', id: hintId, text: COPY_HINT }));
      }
      fallback.hidden = false;
      area.value = text;
      // Focus the box only if it is still on this button or the body. A click that never
      // moved focus (Safari leaves it on the body) should land in the box; if the user has
      // moved elsewhere while writeText was pending, leave that focus alone.
      // preventScroll: the textarea can open below the fold; the page stays where it is.
      // No live announcement: focus reads the hint through aria-describedby.
      const active = document.activeElement;
      if (active === button || active === document.body) area.focus({ preventScroll: true });
      area.setSelectionRange(0, area.value.length);
    }

    button.addEventListener('click', () => {
      const text = core.projectClipboardText(p);
      const click = ++clicks;
      const settle = ok => {
        if (click !== clicks || !button.isConnected) return; // a newer click, or the card was re-drawn
        if (ok) copied();
        else showFallback(text);
      };
      let write = null;
      try {
        const clip = navigator.clipboard;
        if (clip && typeof clip.writeText === 'function') write = clip.writeText(text);
      } catch (e) {
        write = null;
      }
      if (write && typeof write.then === 'function') {
        // Race the write against a timer. If writeText succeeds late (after the timeout fired),
        // the manual-copy box stays visible (intended) and the label does not say Copied.
        let settled = false;
        let timer = 0;
        const finish = ok => {
          if (settled) return; // the timeout already opened the fallback
          settled = true;
          clearTimeout(timer);
          settle(ok);
        };
        timer = setTimeout(() => finish(false), COPY_WRITE_MS);
        write.then(() => finish(true), () => finish(false));
      } else settle(false);
    });

    return { button: button, fallback: fallback, live: live };
  }

  function card(p, hero) {
    const copy = copyParts(p);
    return el('article', { class: 'card' + (hero ? ' hero' : '') + ' band-' + p.band, 'data-id': p.id, 'data-band': p.band }, [
      el('h3', { text: p.title, tabindex: '-1' }),
      el('p', { class: 'why-line', text: whyLine(p) }),
      el('details', { class: 'steps' }, [
        el('summary', { text: 'Show steps' }),
        el('ol', null, (p.steps || []).map(t => el('li', { text: t })))
      ]),
      el('div', { class: 'card-actions' }, [
        copy.button,
        el('button', { type: 'button', class: 'done-btn', text: 'Mark done', onclick: () => markDone(p) })
      ]),
      copy.fallback,
      copy.live
    ]);
  }

  function status(text, cls) {
    $('recs-status').appendChild(el('p', { class: 'msg ' + (cls || 'info'), text: text }));
  }

  // One line of band chips. Not a card, and not a savings figure.
  function renderChips(serviceId, r) {
    const box = $('band-chips');
    if (!box) return;
    box.textContent = '';
    const view = core.onboardingView(currentPhase());
    if (!view || !view.showBandChips || !r || !r.ok || state.stale) {
      box.hidden = true;
      delete box.dataset.band;
      delete box.dataset.service;
      return;
    }
    const info = core.BAND_INFO[r.band];
    box.hidden = false;
    box.dataset.band = r.band;
    box.dataset.service = serviceId;
    box.appendChild(el('span', { class: 'band-chip', text: info.label }));
    box.appendChild(el('span', { class: 'band-chip', text: info.time }));
  }

  function renderRecs() {
    try { renderRecsBody(); } finally { syncOnboarding(); }
  }

  function renderRecsBody() {
    $('recs-status').textContent = '';
    shownRec = null;
    $('recs-list').style.minHeight = ''; // a full redraw lets the card area take its own height
    drawPick();
    pickVoice.hush(); // a New pick line from an earlier swap no longer describes the card
    $('done-banner').hidden = !state.stale;
    if (!state.stale) dropUndo(); // Undo goes with its banner: Fill again, Clear, Try sample, Undo
    renderChips(null, null);

    const quiz = readQuiz();
    if (state.stale) return;

    const pick = pickService(quiz);
    if (!pick) {
      status('Get project to see a recommendation.');
      return;
    }
    const svc = serviceOf(pick.id);
    const r = state.results[pick.id];
    if (!r) {
      status('Step 1 has not calculated ' + svc.name + ' yet.', 'warn');
      return;
    }
    if (!r.ok) {
      renderChips(null, null);
      status(r.notApplicable
        ? 'API billing has no session/weekly window — this tool doesn’t apply.'
        : 'Finish Session, Resets in, and Weekly in step 1.', 'warn');
      return;
    }
    if (r.band === 'none') {
      renderChips(pick.id, r);
      status(svc.name + ' has nothing left. Wait for ' + core.WINDOW_NAME[r.waitFor.which] +
        ' to reset (' + core.formatUntil(r.waitFor.hours) + '), then Get project again.', 'warn');
      return;
    }

    const info = core.BAND_INFO[r.band];
    // 先按档位过滤、再按偏好排序，都在 core.recommend 里
    const rec = core.recommend({
      band: r.band, done: state.done,
      domains: quiz.domains, otherDomain: quiz.other, wish: quiz.wish, outputs: quiz.outputs, audiences: quiz.audiences
    });

    let head = 'From what’s left on ' + svc.name + ': ' + info.label + ' (' + info.time + '). Only this size.';
    if (pick.reason === 'bigger') head += ' Two results pointed to different sizes; this is the larger one.';
    if (pick.reason === 'tie') head += ' Two results matched; this one is ' + svc.name + '.';
    renderChips(pick.id, r);
    status(head, 'band band-' + r.band);
    if (state.edited) status('You changed the numbers and haven’t clicked Get project. The project below still uses the last result.', 'warn');

    if (!rec.personalized) {
      // True for every pick: Not this one swaps the card without redrawing these lines.
      status('No preferences yet. Picks go in list order.');
    } else {
      const label = (list, id) => (list.find(x => x.id === id) || { label: id }).label;
      const picked = quiz.domains.map(core.domainLabel).concat(quiz.other.trim() ? [quiz.other.trim()] : []);
      const parts = [];
      if (picked.length) parts.push('Area: ' + picked.join(', '));
      if (quiz.wish.trim()) parts.push('Want to do: ' + quiz.wish.trim());
      if (quiz.outputs.length) parts.push('Outcome: ' + quiz.outputs.map(id => label(QP.OUTPUTS, id)).join(', '));
      if (quiz.audiences.length) parts.push('For: ' + quiz.audiences.map(id => label(QP.AUDIENCES, id)).join(', '));
      status('Sorted by your answers — ' + parts.join('; ') + '.');
    }
    if (state.doneTitles.length) {
      status('Finished ' + state.doneTitles.length + ' this round: ' + state.doneTitles.join(', ') + '. Finished ones stay hidden.', 'ok');
    }

    const mine = rec.cards.filter(p => p.custom).length;
    if (rec.cards.length === mine) {
      status('You’ve finished every ready-made project in this size. ' + (mine
        ? 'You can do the card built from what you wrote, or look at a smaller one.'
        : 'Look at a smaller one below, or write what you want in question 2.'), 'ok');
    } else if (rec.fallback) {
      status('Nothing this size matches what you picked, so here is every project this size.', 'warn');
    }
    shownRec = { rec: rec, band: r.band };
    drawPick();
  }

  // ---------------- Not this one (#33) ----------------

  // What the card area is drawn from: recommend()'s result and the band it was made for, or
  // null while the recommendations show no card (no result, stale, nothing left, bad numbers).
  let shownRec = null;
  let pickVoice = null; // voiceOf(#pick-live), set in init()
  const NEW_PICK = 'New pick: ';

  // The card area: the one pick (core.onePick: the band's first project not skipped) with Not
  // this one under it, or once the band has run out, its line in the card's place. More
  // projects lists every other project. Returns onePick's view, or null with no shownRec.
  // Out of picks, the button stays put but does nothing: aria-disabled rather than disabled,
  // because a disabled button drops the focus it holds to the page.
  function drawPick() {
    const list = $('recs-list');
    const moreBox = $('recs-more');
    const moreList = $('more-list');
    const row = $('not-this-row');
    const btn = $('not-this-btn');
    list.textContent = '';
    moreList.textContent = '';
    moreBox.hidden = true;
    row.hidden = true;
    btn.removeAttribute('aria-disabled');
    if (!shownRec) return null;
    const one = core.onePick(shownRec.rec, shownRec.band, state.skipped);
    const view = core.onboardingView('project');
    if (one.pick && view.heroCount === 1) {
      list.appendChild(card(one.pick, true));
      row.hidden = false;
    } else if (one.out) {
      list.appendChild(el('p', { class: 'pick-out', text: one.message }));
      row.hidden = false;
      btn.setAttribute('aria-disabled', 'true');
    }
    while (list.children.length > 1) list.removeChild(list.lastChild);
    if (one.more.length) {
      moreBox.hidden = false;
      one.more.forEach(p => moreList.appendChild(card(p)));
    }
    return one;
  }

  // Width the band-ran-out lock was measured at. The lock holds the old card's height at that
  // width; once the window is wider or narrower it no longer fits the line (a wider window
  // leaves blank space under it), so it is dropped. A height-only resize (a phone's address bar
  // showing or hiding while scrolling) keeps it.
  let lockWidth = 0;
  function releaseLock() {
    const list = $('recs-list');
    if (!list.style.minHeight || window.innerWidth === lockWidth) return;
    list.style.minHeight = '';
  }

  // Not this one: swaps the hero for the next project of the same band. Only the card area,
  // More projects and the skip list change (saved like the preferences): nothing is marked
  // done, nothing scrolls, and #recs-status is left alone so its lines are not read again.
  // Once the band runs out, the line that replaces the card keeps the card region (card area
  // plus this button's row) as tall as it was: a shorter page would make the browser pull the
  // scroll position up when it sits near the bottom, which is where Get project usually leaves
  // a phone. A swap to another pick takes the new card's own height, so swapping away from a
  // card with Show steps open leaves no empty space. A width change (releaseLock) or the next
  // full render lets go.
  // Focus stays where it is. Only focus that was in the old card (Safari leaves a click's
  // focus where it was) moves, to this button, instead of dropping to the page. A screen
  // reader hears one line: "New pick: <title>", or once the band runs out, core.PICKS_OUT.
  function notThisOne() {
    if (!shownRec) return;
    const now = core.onePick(shownRec.rec, shownRec.band, state.skipped);
    if (!now.pick) return; // the band already ran out: the button is aria-disabled
    const btn = $('not-this-btn');
    const list = $('recs-list');
    const row = $('not-this-row');
    const active = document.activeElement;
    const height = node => node.getBoundingClientRect().height;
    const tall = height(list) + height(row);
    state.skipped = core.skipsAfter(state.skipped, 'not-this-one', now.pick.id);
    save();
    // Held through the swap itself, before the card goes: with the old card's height already
    // locked, Chrome's scroll anchoring does not move the page when the card is removed.
    list.style.minHeight = height(list) + 'px';
    const next = drawPick();
    if (next.pick) {
      list.style.minHeight = '';
    } else {
      const shrunk = tall - height(list) - height(row);
      if (shrunk > 0) list.style.minHeight = (height(list) + shrunk) + 'px';
      lockWidth = window.innerWidth;
    }
    if (active && active !== document.body && !active.isConnected) btn.focus({ preventScroll: true });
    pickVoice.say(next.pick ? NEW_PICK + next.pick.title : next.message);
  }

  function inputsReady() {
    return shownServices().some(s => {
      const d = readService(s.id);
      return !!(d.plan || d.sessionPct || d.weeklyPct || d.sessionH || d.sessionM || d.sessionClock || d.weeklyDay || d.weeklyClock);
    });
  }

  function currentPhase() {
    if (state.computedAt) return 'project';
    if (state.usageReady) return 'filled';
    return 'first';
  }

  function bannerVisible() {
    const banner = $('done-banner');
    const recs = $('recs');
    return !!banner && !banner.hidden && !!recs && !recs.hidden;
  }

  function syncStaleWarning() {
    const warn = $('stale-warn');
    if (warn) warn.hidden = bannerVisible();
  }

  // Applies the onboarding view. Does not click Get project or Mark done.
  // The done state (after Mark done, also after a refresh) hides Get project: Fill again is
  // the one way on, so the next project is picked from numbers read after the session.
  function syncOnboarding() {
    const phase = currentPhase();
    const view = core.onboardingView(phase);
    if (!view) return;
    const fields = $('usage-fields');
    if (fields) fields.hidden = !(view.showPlanAndGrid || state.manual);
    const getBtn = $('calc-btn');
    if (getBtn) getBtn.hidden = state.stale || !(view.showGetProject || state.manual);
    const recs = $('recs');
    if (recs) recs.hidden = phase !== 'project' && !state.stale;
    const main = document.querySelector('main');
    if (main) main.setAttribute('data-phase', phase);
    const quiz = $('quiz');
    const overflow = $('overflow');
    if (quiz && overflow && !overflow.contains(quiz)) overflow.appendChild(quiz);
    syncStaleWarning();
  }

  // 做完一个：记下来，提示用户回用量页重新算，再推下一个（v0 手动，不自动追踪）
  // A Fill still reading Usage is dropped: its reply would land in the done state and hand the
  // hidden Get project the primary and focus. Fill again starts a new read. Its wait ends here
  // too, before the no-extension hint or after it, so no listener is left for that reply.
  function markDone(p) {
    undo = {
      id: p.id, done: state.done.slice(), doneTitles: state.doneTitles.slice(),
      lastDone: state.lastDone, filled: state.filled, primary: primaryNow
    };
    fillGen += 1;
    if (stopFillWait) stopFillWait();
    showFillStatus('', '');
    if (state.done.indexOf(p.id) === -1) {
      state.done.push(p.id);
      state.doneTitles.push(p.title);
    }
    state.lastDone = p.title;
    state.stale = true;
    state.filled = false;
    setPrimary('again');
    // Empty the line before the banner is shown, then write the same sentence after it is
    // visible, so a screen reader that only reacts to text changes hears it once. Clearing
    // first means unhiding does not already present the sentence. dropUndo and expireUndo
    // do not touch the line, so Undo disappearing does not re-announce it.
    const line = $('done-line');
    if (doneLineText == null) doneLineText = line.textContent;
    line.textContent = '';
    save();
    renderResults();
    renderRecs();
    line.textContent = doneLineText;
    $('undo-btn').hidden = false;
    armUndoTimer(); // clears any leftover timer first, then starts one unless the banner holds focus
    scrollToTarget($('recs'), 'start', $('recalc-btn'));
  }

  // Undo (in the done banner): for QP.app.UNDO_MS after a Mark done, takes it back. It lives
  // only while its banner is up (renderRecsBody drops it with the banner: Fill again, Clear,
  // Try sample); leaving the page drops it too, and nothing about it is saved, so a refresh
  // never offers it. No confirm. The banner's line (#done-line, role="status") is the only
  // announcement, without the button names: nothing is said in #pick-live for Mark done or Undo.
  let undo = null; // what Mark done changed, so Undo can put it back
  let undoTimer = 0;
  let undoPointerInBanner = false; // mouse/pen pointerenter/leave on #done-banner; :hover is not enough for tests
  let doneLineText = null; // the #done-line sentence from the HTML, captured once, never a new string

  function bannerHoldsUndo() {
    if (!undo || $('undo-btn').hidden) return false;
    const banner = $('done-banner');
    if (!banner || banner.hidden) return false;
    if (undoPointerInBanner) return true;
    const ae = document.activeElement;
    return !!(ae && banner.contains(ae));
  }

  function pauseUndoTimer() {
    clearTimeout(undoTimer);
    undoTimer = 0;
  }

  // Start a fresh UNDO_MS window, after clearing any leftover timer. No window while the
  // banner is hovered or contains focus (WCAG 2.2.1): a leave then starts a new one.
  function armUndoTimer() {
    pauseUndoTimer();
    if (!undo || $('undo-btn').hidden) return;
    if (bannerHoldsUndo()) return;
    undoTimer = setTimeout(expireUndo, QP.app.UNDO_MS);
  }

  function dropUndo() {
    pauseUndoTimer();
    undo = null;
    undoPointerInBanner = false;
    $('undo-btn').hidden = true;
  }

  // The time is up (what the timer runs). Undo had focus: hand it to Fill again, not the page.
  function expireUndo() {
    if (document.activeElement === $('undo-btn')) $('recalc-btn').focus({ preventScroll: true });
    dropUndo();
  }

  // The same card comes back where it was, the hero or under More projects (opened if folded),
  // and the page is as it was before Mark done. Focus goes to that card's Mark done, scrolled
  // only as far as it must be; if the card is not drawn now (the answers changed meanwhile),
  // to the recommendations heading.
  function undoDone() {
    const u = undo;
    if (!u) return;
    state.done = u.done;
    state.doneTitles = u.doneTitles;
    state.lastDone = u.lastDone;
    state.stale = false;
    state.filled = u.filled;
    setPrimary(u.primary);
    save();
    renderResults();
    renderRecs();
    const back = Array.from(document.querySelectorAll('#recs-list .card, #more-list .card')).find(c => c.dataset.id === u.id);
    if (!back) {
      scrollToTarget($('recs'), 'start', $('recs-title'));
      return;
    }
    if ($('more-list').contains(back)) {
      $('overflow').open = true;
      $('recs-more').open = true;
    }
    scrollToTarget(back, 'nearest', back.querySelector('.done-btn'));
  }

  // 跳过问卷：不动已经填的，直接去第 3 步
  function skipQuiz() {
    scrollToTarget($('recs'), 'start', $('recs-title'));
  }

  // The step 1 numbers (plan and used/left are not among them): Fill again empties them, and a
  // late Fill reply is applied only while they are as they were when that Fill started.
  const NUMBER_FIELDS = ['-s-pct', '-s-h', '-s-m', '-s-clock', '-w-pct', '-w-day', '-w-clock'];
  const numbersNow = () => JSON.stringify(NUMBER_FIELDS.map(suffix => $('claude' + suffix).value));

  // Fill again: back to step 1 and run Fill directly. Get project stays a separate click.
  // Starts fresh: drops the done banner, old result, old numbers (plan and used/left stay) and
  // the Not this one skips, so only Fill's own status shows. The finished list stays for
  // "Finished N this round".
  function goRecalc() {
    state.stale = false;
    state.computedAt = null;
    state.results = {};
    state.edited = false;
    state.usageReady = false;
    state.filled = false;
    state.skipped = core.skipsAfter(state.skipped, 'fill-again');
    NUMBER_FIELDS.forEach(suffix => {
      const n = $('claude' + suffix);
      if (n) n.value = '';
    });
    clearInvalid();
    $('restore-note').hidden = true;
    save();
    renderResults();
    renderRecs();
    scrollToTarget($('calc'), 'start', $('fill-usage-btn'));
    fillFromUsage();
  }

  // ---------------- 只存在本标签页 ----------------

  function save() {
    const data = {
      v: 1, inputs: {}, quiz: readQuiz(),
      done: state.done, doneTitles: state.doneTitles, lastDone: state.lastDone, stale: state.stale,
      skipped: state.skipped
    };
    shownServices().forEach(s => { data.inputs[s.id] = readService(s.id); });
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(data)); } catch (e) { /* 存不了也不影响使用 */ }
  }

  function restore() {
    let data = null;
    try { data = JSON.parse(sessionStorage.getItem(STORE_KEY) || 'null'); } catch (e) { data = null; }
    if (!data || data.v !== 1) return;
    shownServices().forEach(s => writeService(s.id, (data.inputs || {})[s.id] || {}));
    writeQuiz(data.quiz || {});
    state.done = Array.isArray(data.done) ? data.done.filter(x => typeof x === 'string') : [];
    state.doneTitles = Array.isArray(data.doneTitles) ? data.doneTitles.filter(x => typeof x === 'string') : [];
    state.skipped = Array.isArray(data.skipped) ? data.skipped.filter(x => typeof x === 'string') : [];
    state.lastDone = typeof data.lastDone === 'string' ? data.lastDone : '';
    state.stale = !!data.stale && !!state.lastDone;
    state.usageReady = inputsReady();
    // The note says Get project; the done state hides Get project, so it stays hidden then too.
    if (!state.stale && shownServices().some(s => $(s.id + '-plan').value)) $('restore-note').hidden = false;
  }

  // Fill from Claude Usage. Copy is the UX lock; one click only writes step 1 fields.
  const FILL_WORKING = 'Reading Usage…';
  const FILL_OK = 'Filled from Usage.';
  const FILL_AGAIN = 'Updated from Usage.'; // 2nd+ successful read, so Fill again visibly responds
  const FILL_NO_EXT = 'No extension here. Type Session, Resets in, and Weekly below, or install the extension.';
  const INSTALL_HREF = '#load-extension';
  const FILL_PARSE = 'Couldn’t read Usage. Keep Claude → Settings → Usage open, then try again — or copy by hand.';
  const FILL_TIMEOUT_MS = 1500;
  // What a request resolves with when its wait is ended before a reply or the timeout. The Fill
  // awaiting it stops there and applies nothing.
  const FILL_CANCELLED = { ok: false, error: 'cancelled' };
  let fillGen = 0;
  let fillTimer = 0;
  let applyingFill = false;
  let fillReads = 0; // successful reads since load / Clear

  function showFillStatus(kind, text) {
    if (fillTimer) { clearTimeout(fillTimer); fillTimer = 0; }
    const node = $('fill-status');
    if (!node) return;
    if (!text) {
      node.textContent = '';
      node.hidden = true;
      node.className = 'fill-status';
      return;
    }
    node.hidden = false;
    node.className = 'fill-status ' + kind;
    node.textContent = text;
    if (text === FILL_NO_EXT) {
      // Fields are already open and focused. Only "install the extension" is a link,
      // and it points at the in-page steps inside More, so a file:// page stays offline.
      node.textContent = 'No extension here. Type Session, Resets in, and Weekly below, or ';
      node.appendChild(el('a', { href: INSTALL_HREF, text: 'install the extension' }));
      node.appendChild(document.createTextNode('.'));
    }
    if (kind === 'ok') {
      fillTimer = setTimeout(() => {
        fillTimer = 0;
        showFillStatus('', '');
      }, 2000);
    }
  }

  // Asks the extension to read Usage. Resolves with its reply, or with no-extension after
  // FILL_TIMEOUT_MS. A reply that comes after that still counts: onLate gets it, for up to
  // QP.app.FILL_LATE_MS more. One request is awaited at a time; stopFillWait ends the wait
  // (a new Fill, typing, Clear, Mark done, pagehide). Ended before the timeout, the request
  // resolves with FILL_CANCELLED, so no await is left hanging; after it, the promise already
  // holds no-extension and is not resolved again.
  let stopFillWait = null;
  function requestUsageFill(onLate) {
    if (stopFillWait) stopFillWait();
    return new Promise(resolve => {
      const id = 'byt-' + Date.now() + '-' + Math.random().toString(16).slice(2);
      let timedOut = false;
      let lateTimer = 0;
      function stop() {
        window.removeEventListener('message', onMsg);
        clearTimeout(timer);
        clearTimeout(lateTimer);
        if (stopFillWait === cancel) stopFillWait = null;
      }
      function cancel() {
        stop();
        if (!timedOut) resolve(FILL_CANCELLED);
      }
      function onMsg(event) {
        if (event.source !== window) return;
        const data = event.data;
        if (!data || data.source !== 'byt-extension' || data.type !== 'fill-result' || data.id !== id) return;
        stop();
        if (timedOut) onLate(data);
        else resolve(data);
      }
      const timer = setTimeout(() => {
        timedOut = true;
        lateTimer = setTimeout(stop, QP.app.FILL_LATE_MS);
        resolve({ ok: false, error: 'no-extension' });
      }, FILL_TIMEOUT_MS);
      stopFillWait = cancel;
      window.addEventListener('message', onMsg);
      window.postMessage({ source: 'byt-page', type: 'fill-request', id: id }, '*');
    });
  }

  function assignField(id, value) {
    if (value == null || value === '') return;
    $(id).value = String(value);
  }

  // Writes Session, Resets in, and Weekly. Empty or missing weekday/time clears those fields.
  function writeUsage(p, u) {
    if (!u) return;
    // Plan only when the Usage page showed one we recognise; never overwrite a plan already chosen.
    const planSel = $(p + '-plan');
    if (u.plan && !planSel.value && Array.from(planSel.options).some(o => o.value === u.plan)) {
      planSel.value = u.plan;
      togglePlan(p);
    }
    if (u.mode === 'used' || u.mode === 'left') {
      setRadio(p + '-mode', u.mode);
      syncModeLabels(p);
    }
    assignField(p + '-s-pct', u.sessionPct);
    if (u.sessionResetType === 'clock') {
      setRadio(p + '-s-reset', 'clock');
      $(p + '-s-clock').value = u.sessionClock ? String(u.sessionClock) : '';
      $(p + '-s-h').value = '';
      $(p + '-s-m').value = '';
    } else if (u.sessionResetType === 'countdown') {
      setRadio(p + '-s-reset', 'countdown');
      $(p + '-s-h').value = u.sessionH == null ? '' : String(u.sessionH);
      $(p + '-s-m').value = u.sessionM == null ? '' : String(u.sessionM);
      $(p + '-s-clock').value = '';
    } else if (u.sessionResetType === 'none') {
      setRadio(p + '-s-reset', 'countdown');
      $(p + '-s-h').value = '';
      $(p + '-s-m').value = '';
      $(p + '-s-clock').value = '';
    }
    assignField(p + '-w-pct', u.weeklyPct);
    $(p + '-w-day').value = u.weeklyDay != null && String(u.weeklyDay) !== '' ? String(u.weeklyDay) : '';
    $(p + '-w-clock').value = u.weeklyClock != null && String(u.weeklyClock) !== '' ? String(u.weeklyClock) : '';
  }

  // Exactly one primary button at each step:
  //   'fill'  – first screen, or after Clear: Fill from Claude Usage
  //   'get'   – Fill succeeded and a plan is chosen: Get project
  //   'again' – after Mark done: the banner's Fill again
  // Get project is promoted only by a successful Fill plus a chosen plan.
  // Undo puts back the primary Mark done replaced.
  let primaryNow = '';
  function setPrimary(which) {
    primaryNow = which;
    [['fill-usage-btn', 'fill'], ['calc-btn', 'get'], ['recalc-btn', 'again']].forEach(pair => {
      const btn = $(pair[0]);
      if (!btn) return;
      const on = pair[1] === which;
      btn.classList.toggle('primary', on);
      btn.classList.toggle('secondary', !on);
    });
  }

  function planChosen() {
    return !!$('claude-plan').value;
  }

  // After a successful Fill: Get project leads once a plan is set; otherwise the plan select is next.
  function promoteAfterFill() {
    if (!state.filled) return;
    if (planChosen()) setPrimary('get');
    else setPrimary(state.stale ? 'again' : 'none'); // no plan yet: focus is on the select, no primary
  }

  async function fillFromUsage() {
    const gen = ++fillGen;
    const numbers = numbersNow();
    showFillStatus('working', FILL_WORKING);
    let result = null;
    try {
      // A late reply (after the no-extension hint) is applied the same way, unless the user
      // has typed or started another Fill since: both bump fillGen. A number set with no input
      // or change event (a script assigning .value) bumps nothing, so the numbers must also
      // still be what they were when this Fill started; otherwise the reply is dropped.
      result = await requestUsageFill(late => {
        if (gen === fillGen && numbersNow() === numbers) applyFillResult(gen, late, true);
      });
    } catch (e) {
      result = { ok: false, error: 'parse' };
    }
    if (gen !== fillGen) return;
    if (result === FILL_CANCELLED) {
      // Ended with no newer Fill, typing, Clear or Mark done behind it (pagehide): the read is
      // dropped, so Reading Usage… goes and nothing is applied.
      showFillStatus('', '');
      return;
    }
    applyFillResult(gen, result, false);
  }

  function applyFillResult(gen, result, late) {
    if (!result || result.ok !== true || !result.usage || result.usage.sessionPct == null || result.usage.weeklyPct == null) {
      if (late) return; // the no-extension hint and open fields already cover it
      if (result && result.error === 'no-extension') {
        // First-timers without the extension go straight to typing: open the fields, focus Session %.
        state.manual = true;
        syncOnboarding();
        showFillStatus('info', FILL_NO_EXT);
        focusManual();
      } else {
        showFillStatus('warn', FILL_PARSE);
      }
      return;
    }
    applyingFill = true;
    try {
      writeUsage('claude', result.usage);
      clearInvalid();
      $('calc-form').dispatchEvent(new Event('input', { bubbles: true }));
    } catch (e) {
      applyingFill = false;
      if (gen === fillGen) showFillStatus('warn', FILL_PARSE);
      return;
    }
    applyingFill = false;
    if (gen !== fillGen) return;
    state.usageReady = true;
    state.filled = true;
    syncOnboarding();
    fillReads += 1;
    showFillStatus('ok', fillReads > 1 ? FILL_AGAIN : FILL_OK);
    promoteAfterFill();
    // The next control is often below the fold; bring it into view, then focus it.
    // Scroll again after this frame's layout settles (Fill again collapses the banner and results).
    const next = planChosen() ? $('calc-btn') : $('claude-plan');
    scrollToTarget(next, 'center', next);
    const bring = () => { if (gen === fillGen) scrollToTarget(next, 'center'); };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(bring);
  }

  function focusManual() {
    const pct = $('claude-s-pct');
    scrollToTarget(pct, 'center', pct);
  }

  function clearAll() {
    fillGen += 1;
    if (stopFillWait) stopFillWait();
    fillReads = 0;
    showFillStatus('', '');
    try { sessionStorage.removeItem(STORE_KEY); } catch (e) { /* 没存过 */ }
    $('calc-form').reset();
    $('quiz-form').reset();
    Object.assign(state, { results: {}, computedAt: null, edited: false, stale: false, done: [], doneTitles: [], lastDone: '', usageReady: false, filled: false, manual: false, skipped: [] });
    shownServices().forEach(s => { togglePlan(s.id); syncModeLabels(s.id); });
    clearInvalid();
    $('restore-note').hidden = true;
    setPrimary('fill');
    const overflow = $('overflow');
    if (overflow) overflow.open = false;
    const prefs = document.querySelector('#quiz details.prefs');
    if (prefs) prefs.open = false;
    const how = document.querySelector('details.how-copy');
    if (how) how.open = false;
    renderResults();
    renderRecs();
    $('clear-msg').textContent = 'Cleared quiz answers, step 1 numbers, and finished projects.';
    $('clear-msg').hidden = false;
  }

  // ---------------- 启动 ----------------

  function init() {
    $('services').innerHTML = copyFieldsHTML(serviceOf('claude'));
    buildChoiceChips();

    shownServices().forEach(s => {
      const p = s.id;
      $(p + '-plan').addEventListener('change', () => { togglePlan(p); promoteAfterFill(); });
      // 点进哪种重置时间的输入框，就自动选上那一种
      [p + '-s-h', p + '-s-m'].forEach(id => $(id).addEventListener('focus', () => setRadio(p + '-s-reset', 'countdown')));
      $(p + '-s-clock').addEventListener('focus', () => setRadio(p + '-s-reset', 'clock'));
      document.querySelectorAll('input[name="' + p + '-mode"]').forEach(input => {
        input.addEventListener('change', () => syncModeLabels(p));
      });
    });

    const calcForm = $('calc-form');
    // Enter in a field still submits through Get project while it is hidden (the browser clicks
    // the first submit button, display:none or not), so the done state ignores the submit.
    calcForm.addEventListener('submit', e => { e.preventDefault(); if (!state.stale) calculate(); });
    const onCalcEdit = () => {
      $('clear-msg').hidden = true;
      if (!applyingFill) {
        fillGen += 1;
        if (stopFillWait) stopFillWait(); // typing wins over a reply still on its way
        showFillStatus('', '');
      }
      if (state.computedAt && !state.edited) { state.edited = true; renderResults(); renderRecs(); }
      save();
    };
    calcForm.addEventListener('input', onCalcEdit);
    calcForm.addEventListener('change', onCalcEdit);

    const quizForm = $('quiz-form');
    quizForm.addEventListener('submit', e => e.preventDefault());
    const onQuizEdit = () => { $('clear-msg').hidden = true; save(); renderRecs(); };
    quizForm.addEventListener('input', onQuizEdit);
    quizForm.addEventListener('change', onQuizEdit);

    $('clear-btn').addEventListener('click', clearAll);
    // In the done state Fill does what Fill again does: Get project stays hidden until a new read.
    $('fill-usage-btn').addEventListener('click', () => (state.stale ? goRecalc() : fillFromUsage()));
    $('example-btn').addEventListener('click', fillExample);
    $('skip-btn').addEventListener('click', skipQuiz);
    $('recalc-btn').addEventListener('click', goRecalc);
    $('undo-btn').addEventListener('click', undoDone);
    const banner = $('done-banner');
    // Hover holds Undo for a mouse or pen only (#41). On touch, a tap's compatibility mouseenter
    // has no mouseleave until the next tap elsewhere, so a tap on the line would hold Undo forever.
    banner.addEventListener('pointerenter', ev => {
      if (ev.pointerType === 'touch') return;
      undoPointerInBanner = true;
      pauseUndoTimer();
    });
    banner.addEventListener('pointerleave', ev => {
      if (ev.pointerType === 'touch' || !undoPointerInBanner) return;
      undoPointerInBanner = false;
      armUndoTimer();
    });
    banner.addEventListener('focusin', pauseUndoTimer);
    banner.addEventListener('focusout', ev => {
      if (ev.relatedTarget && banner.contains(ev.relatedTarget)) return;
      armUndoTimer();
    });
    // Leaving the page takes Undo away, so one shown again from the back/forward cache has none.
    // It ends a Fill wait too, so a reply that comes after such a return fills nothing.
    window.addEventListener('pagehide', () => {
      dropUndo();
      if (stopFillWait) stopFillWait();
    });
    pickVoice = voiceOf($('pick-live'));
    $('not-this-btn').addEventListener('click', notThisOne);
    window.addEventListener('resize', releaseLock);

    document.addEventListener('click', function (e) {
      const a = e.target.closest && e.target.closest('a[href="#load-extension"]');
      if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      e.preventDefault();
      revealLoadExtension();
      if (location.hash !== '#load-extension') {
        if (history.pushState) history.pushState(null, '', '#load-extension');
        else location.hash = 'load-extension';
      }
    });
    window.addEventListener('hashchange', function () {
      if (location.hash === '#load-extension') revealLoadExtension();
    });
    if (location.hash === '#load-extension') revealLoadExtension();
    // Opened at #load-extension (a shared link, or a refresh after the install link): when the
    // page finishes loading, Chrome runs its own fragment scroll and, since the section is not
    // focusable, drops focus to body. Put it back on the heading once that has run.
    window.addEventListener('load', function () {
      setTimeout(function () {
        if (location.hash !== '#load-extension') return;
        const active = document.activeElement;
        if (active && active !== document.body) return; // someone already moved focus on purpose
        revealLoadExtension();
      }, 0);
    });

    restore();
    // index.html marks both Fill buttons primary; pick one so a reload in the done state keeps one primary.
    setPrimary(state.stale ? 'again' : 'fill');
    renderResults();
    renderRecs();
  }

  init();
  QP.app = {
    SERVICES: SERVICES, state: state, calculate: calculate, renderRecs: renderRecs, clearAll: clearAll,
    // Same-window post, so a reply's source is this tab (the extension content script does this too).
    renderResults: renderResults, syncStaleWarning: syncStaleWarning,
    postToPage: function (payload) { window.postMessage(payload, '*'); },
    // How long Undo stays after Mark done, read at each Mark done; expireUndo is what the
    // timer runs, so tests can end it without waiting (headless runs use virtual time).
    UNDO_MS: 8000, expireUndo: expireUndo, markDone: markDone,
    // How long a Fill reply is still accepted after the no-extension hint, read at each timeout.
    FILL_LATE_MS: 30000,
    // What the Fill button runs outside the done state. It returns the call's promise, so tests
    // can see that a Fill another one replaced still settles.
    fillFromUsage: fillFromUsage
  };
})();
