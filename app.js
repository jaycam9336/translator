(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var btnE = $('e2s'), btnS = $('s2e'), inputEl = $('typedText'), formEl = $('typed'),
      hintEl = $('kbhint'), micBtn = $('mic'), micHintEl = $('michint'), origEl = $('orig'), trEl = $('trText'), trBox = $('tr'), statusEl = $('status');

  var MODES = {
    e2s: { btn: btnE, from: 'en', to: 'es', label: 'E2S', sub: 'English → Español', lang: 'en', spell: 'en-US',
           rec: ['en-US'], micLabel: '🎤 Listen', listenMsg: 'Listening… speak English', origLabel: 'Heard', ph: 'Type or use the keyboard mic', prompt: 'Speak or type in English' },
    s2e: { btn: btnS, from: 'es', to: 'en', label: 'S2E', sub: 'Español → English', lang: 'es', spell: 'es-US',
           rec: ['es-US', 'es-MX'], micLabel: '🎤 Escuchar', listenMsg: 'Escuchando… hable español', origLabel: 'Oído', ph: 'Escriba o use el micrófono del teclado', prompt: 'Hable o escriba en español' }
  };
  var PAUSE_MS = 2500;        // auto-translate after this many ms of NO input; every keystroke / dictation chunk restarts it

  var mode = null;            // active mode key, or null before first tap
  var translateSeq = 0;
  var pauseTimer = null;
  var lastOut = null;         // {text, lang} of the translation currently shown; change only via setLastOut()
  var lastDone = null;        // {mode, text} last successfully requested, avoids duplicate translations

  var KB_TIP = 'Tip: tap 🌐 to use the Spanish keyboard mic';
  function kbTip(on) { hintEl.textContent = on ? KB_TIP : ''; }
  function kbTipOnce() {
    var seen = false;
    try { seen = localStorage.getItem('kbTipSeen') === '1'; localStorage.setItem('kbTipSeen', '1'); } catch (e) {}
    if (!seen) kbTip(true);
  }

  var bigBtn = $('showBig');
  var bigOpen = false;        // declared early: setLastOut() closes the overlay when the translation goes away
  function setLastOut(v) {
    lastOut = v;
    var t = document.getElementById('tts');
    if (t) t.classList.toggle('idle', !v);   // Speak looks dimmed until there is something to read
    if (bigBtn) bigBtn.hidden = !v;          // Show Big appears only while a translation is shown
    $('out').classList.toggle('hasBig', !!v);
    if (!v && bigOpen) closeBigView();
  }

  function setBtn(key, on) {
    MODES[key].btn.classList.toggle('on', on);
    MODES[key].btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }
  function setStatus(text, cls) { statusEl.className = cls || ''; statusEl.textContent = text || ''; }
  var lastOrigText = '';
  function showOrig(key, text) {
    lastOrigText = text || '';
    origEl.textContent = '';
    if (!text) return;
    var b = document.createElement('b'); b.textContent = MODES[key].origLabel + ': ';
    origEl.appendChild(b); origEl.appendChild(document.createTextNode(text));
  }
  function showTr(text, cls) {
    trEl.className = cls || '';
    trEl.style.fontSize = '';
    trEl.textContent = text;
    if (!cls) fit();
  }
  function fit() {
    // largest font that fits the card without breaking words mid-word
    var lo = 24, hi = 96, best = 24;
    var maxH = trBox.clientHeight - 4;
    trEl.style.overflowWrap = 'normal';
    trEl.style.wordBreak = 'normal';
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      trEl.style.fontSize = mid + 'px';
      if (trEl.scrollHeight <= maxH && trEl.scrollWidth <= trEl.clientWidth + 1) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    trEl.style.fontSize = best + 'px';
    trEl.style.overflowWrap = '';     // very long single words may still wrap at the minimum size
    trEl.style.wordBreak = '';
  }
  function showError(msg) { trEl.style.fontSize = ''; showTr(msg, 'err'); }

  /* ---------- Translation with fallbacks ---------- */
  function fetchT(url, ms) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var t = setTimeout(function () { if (ctrl) ctrl.abort(); }, ms || 8000);
    return fetch(url, ctrl ? { signal: ctrl.signal } : {}).then(function (r) {
      clearTimeout(t);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r;
    }, function (e) { clearTimeout(t); throw e; });
  }
  var providers = [
    // 1. Google translate (dict-chrome-ex endpoint, no key, CORS open)
    function (q, f, t) {
      return fetchT('https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=' + f + '&tl=' + t + '&q=' + encodeURIComponent(q))
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var s = Array.isArray(j) ? j[0] : j;
          if (Array.isArray(s)) s = s[0];
          if (typeof s !== 'string' || !s) throw new Error('empty');
          return s;
        });
    },
    // 2. MyMemory
    function (q, f, t) {
      return fetchT('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(q) + '&langpair=' + f + '|' + t)
        .then(function (r) { return r.json(); })
        .then(function (j) {
          if (String(j.responseStatus) !== '200' || !j.responseData || !j.responseData.translatedText) throw new Error('mm ' + j.responseStatus);
          var s = j.responseData.translatedText;
          if (/MYMEMORY WARNING/i.test(s)) throw new Error('quota');
          return s;
        });
    },
    // 3. Apertium (lower quality, last resort)
    function (q, f, t) {
      var c = { en: 'eng', es: 'spa' };
      return fetchT('https://www.apertium.org/apy/translate?q=' + encodeURIComponent(q) + '&langpair=' + c[f] + '%7C' + c[t], 12000)
        .then(function (r) { return r.json(); })
        .then(function (j) {
          var s = j && j.responseData && j.responseData.translatedText;
          if (!s) throw new Error('apertium');
          return s.replace(/\*/g, '');
        });
    }
  ];
  function translate(text, from, to) {
    var i = 0;
    function next() {
      if (i >= providers.length) return Promise.reject(new Error('all failed'));
      return providers[i++](text, from, to).catch(next);
    }
    return next();
  }

  /* ---------- Plant glossary (offline exact match + term consistency) ---------- */
  var glossary = { categories: [], entries: [] };
  var glossaryExactEn = Object.create(null);
  var glossaryExactEs = Object.create(null);
  var glossaryTermsEn = [];
  var glossaryTermsEs = [];
  var glossaryReady = null;

  function normKey(str) {
    return String(str || '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[¿¡.,!?;:"'()]/g, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  function escapeRe(str) { return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function indexGlossary(data) {
    glossary = data && Array.isArray(data.entries) ? data : { categories: [], entries: [] };
    glossaryExactEn = Object.create(null);
    glossaryExactEs = Object.create(null);
    glossaryTermsEn = [];
    glossaryTermsEs = [];
    for (var i = 0; i < glossary.entries.length; i++) {
      var e = glossary.entries[i];
      if (!e || !e.en || !e.es) continue;
      var ke = normKey(e.en), ks = normKey(e.es);
      if (ke && !glossaryExactEn[ke]) glossaryExactEn[ke] = e;
      if (ks && !glossaryExactEs[ks]) glossaryExactEs[ks] = e;
      if (e.type === 'term' || e.type === 'equipment') {
        if (e.en.length >= 4) glossaryTermsEn.push({ src: e.en, dst: e.es, re: new RegExp('\\b' + escapeRe(e.en) + '\\b', 'i') });
        if (e.es.length >= 4) glossaryTermsEs.push({ src: e.es, dst: e.en, re: new RegExp('\\b' + escapeRe(e.es) + '\\b', 'i') });
      }
    }
    glossaryTermsEn.sort(function (a, b) { return b.src.length - a.src.length; });
    glossaryTermsEs.sort(function (a, b) { return b.src.length - a.src.length; });
  }

  function loadGlossary() {
    if (glossaryReady) return glossaryReady;
    try {
      glossaryReady = Promise.resolve(fetch('./glossary.json')).then(function (r) {
        if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 0));
        return r.json();
      }).then(function (d) {
        indexGlossary(d);
        return glossary;
      }).catch(function () { return glossary; });
    } catch (e) {
      glossaryReady = Promise.resolve(glossary);
    }
    return glossaryReady;
  }
  loadGlossary();

  function glossaryLookupExact(text, from, to) {
    var k = normKey(text);
    if (!k) return null;
    var e = from === 'en' ? glossaryExactEn[k] : glossaryExactEs[k];
    if (!e) return null;
    return to === 'es' ? e.es : e.en;
  }

  // Translate with glossary consistency:
  // 1) Exact match in glossary.json -> instant, offline, verified plant wording.
  // 2) Longer sentences containing plant terms/equipment -> protect terms with numeric tokens
  //    during machine translation and re-insert the verified target terms; fall back cleanly
  //    to plain translation if the provider alters any token.
  function translateWithGlossary(text, from, to) {
    var exact = glossaryLookupExact(text, from, to);
    if (exact) return Promise.resolve({ out: exact, source: 'glossary' });

    // Multi-line text (typical OCR output): translate line by line so a line that matches a
    // glossary phrase gets the verified plant wording (e.g. "Bloquee la corriente y el aire"
    // -> "Lock out power and air.", which machine translation renders as "Block draft and air").
    var lines = String(text).split('\n');
    if (lines.filter(function (l) { return l.trim(); }).length > 1) {
      var usedGlossary = false;
      return lines.reduce(function (chain, line) {
        return chain.then(function (acc) {
          if (!line.trim()) { acc.push(line); return acc; }
          var hit = glossaryLookupExact(line, from, to);
          if (hit) { usedGlossary = true; acc.push(hit); return acc; }
          return translateLine(line, from, to).then(function (r) {
            if (r.source !== 'online') usedGlossary = true;
            acc.push(r.out); return acc;
          });
        });
      }, Promise.resolve([])).then(function (acc) {
        return { out: acc.join('\n'), source: usedGlossary ? 'glossary-terms' : 'online' };
      });
    }
    return translateLine(text, from, to);
  }

  function translateLine(text, from, to) {

    var list = from === 'en' ? glossaryTermsEn : glossaryTermsEs;
    var masked = text, subs = [];
    for (var i = 0; i < list.length && subs.length < 6; i++) {
      var item = list[i];
      if (item.re.test(masked)) {
        var tok = '[' + (900 + subs.length) + ']';
        masked = masked.replace(item.re, tok);
        subs.push({ tok: tok, dst: item.dst });
      }
    }
    if (!subs.length) {
      return translate(text, from, to).then(function (out) { return { out: out, source: 'online' }; });
    }
    return translate(masked, from, to).then(function (out) {
      for (var j = 0; j < subs.length; j++) {
        if (out.indexOf(subs[j].tok) === -1) {
          return translate(text, from, to).then(function (plain) { return { out: plain, source: 'online' }; });
        }
      }
      for (var k = 0; k < subs.length; k++) {
        out = out.split(subs[k].tok).join(subs[k].dst);
      }
      return { out: out, source: 'glossary-terms' };
    });
  }

  function doTranslate(key, text) {
    var m = MODES[key], seq = ++translateSeq;
    lastDone = { mode: key, text: text };
    setLastOut(null);
    setStatus('Translating…', 'busy');
    showTr('Translating…', 'busy');
    translateWithGlossary(text, m.from, m.to).then(function (res) {
      if (seq !== translateSeq) return;
      var out = res.out;
      setStatus(res.source === 'online' ? 'Done' : 'Done · Glossary', 'ok');
      showTr(out);
      setLastOut({ text: out, lang: m.to === 'es' ? 'es-MX' : 'en-US' });
      showOrig(key, text);
      kbTip(false);
      clearInputAfterSuccess(text);
    }, function () {
      if (seq !== translateSeq) return;
      lastDone = null;      // allow retry with the same text
      setStatus('Translation failed', 'err');
      showError('Could not translate. Check your internet connection and try again.');
    });
  }

  /* ---------- Keyboard input (typing or iOS keyboard dictation) ---------- */
  function cleanText() { return (inputEl.value || '').replace(/\s+/g, ' ').trim(); }
  function cancelPause() { if (pauseTimer) { clearTimeout(pauseTimer); pauseTimer = null; } }

  // After a successful translation the input is emptied so the next phrase can start right away.
  // Only clear if the box still holds exactly what was translated (never throw away newer typing).
  // Setting .value programmatically fires no 'input' event; the guard flag also covers browsers that do.
  var clearing = false;
  function clearInputAfterSuccess(text) {
    if (cleanText() !== text) return;
    clearing = true;
    inputEl.value = '';
    seenValue = '';
    clearing = false;
    lastDone = null;          // same phrase may be translated again
    // focus is left exactly as it is: still focused (keyboard open) after the pause path,
    // still blurred after Enter.
  }

  function go(force) {
    cancelPause();
    if (!mode) return;
    var text = cleanText();
    if (!text) { translateSeq++; lastDone = null; setLastOut(null); showOrig(mode, ''); setStatus('Ready', ''); showTr(MODES[mode].prompt, 'hint'); return; }
    if (!force && lastDone && lastDone.mode === mode && lastDone.text === text) return;
    if (force && lastDone && lastDone.mode === mode && lastDone.text === text && statusEl.className === 'ok') return;
    doTranslate(mode, text);
  }

  function onInput() {
    if (!mode || clearing) return;
    cancelPause();
    if (!cleanText()) {
      if (lastOut) { setStatus('Ready', ''); return; }   // output of the last translation stays up
      go(false); return;
    }
    translateSeq++;                              // an older translation must not overwrite newer typing
    setStatus('Typing… translates after a ' + (PAUSE_MS / 1000) + ' second pause', 'live');
    pauseTimer = setTimeout(function () { pauseTimer = null; go(false); }, PAUSE_MS);
  }

  function selectMode(key) {
    var m = MODES[key];
    var same = (mode === key);
    abortListen();                 // a mode switch discards any live recognition (no translate)
    if (same) {
      // Re-tapping the active mode (e.g. to bring the keyboard back) keeps whatever is typed or
      // dictated and lets the pending 2.5 s pause translation run. It no longer erases the text.
      if (cleanText() && !pauseTimer && !(lastDone && lastDone.mode === mode && lastDone.text === cleanText())) {
        pauseTimer = setTimeout(function () { pauseTimer = null; go(false); }, PAUSE_MS);
      }
    } else {
      mode = key;
      translateSeq++; lastDone = null; setLastOut(null); stopSpeaking(); showOrig(key, '');
      inputEl.value = '';
      showTr(m.prompt, 'hint');
    }
    setBtn('e2s', key === 'e2s'); setBtn('s2e', key === 's2e');
    inputEl.lang = m.lang;
    inputEl.setAttribute('lang', m.lang);
    inputEl.spellcheck = true;
    inputEl.setAttribute('spellcheck', 'true');
    inputEl.placeholder = m.ph;
    inputEl.setAttribute('autocapitalize', 'sentences');
    inputEl.setAttribute('autocorrect', 'on');
    inputEl.setAttribute('enterkeyhint', 'go');
    trEl.style.whiteSpace = 'pre-line';
    inputEl.disabled = false;      // enabled in the same tick, right before focus()
    micBtn.disabled = false; micBtn.textContent = m.micLabel; micHintEl.textContent = '';
    if (key === 's2e') kbTipOnce(); else kbTip(false);
    setStatus('Ready – type, or tap the keyboard mic', '');
    // focus synchronously inside the tap handler so iOS opens the keyboard
    try { inputEl.focus({ preventScroll: true }); } catch (e) { try { inputEl.focus(); } catch (e2) {} }
    if (document.activeElement !== inputEl) { try { inputEl.focus(); } catch (e3) {} }
  }

  btnE.addEventListener('click', function () { selectMode('e2s'); });
  btnS.addEventListener('click', function () { selectMode('s2e'); });
  // Pressing a big button must not move focus off the input (that blurs it, collapses the iOS
  // keyboard, then the click re-focuses it -> flicker, and sometimes the keyboard does not return).
  // Preventing the default of the press keeps the input focused; click still fires normally.
  [btnE, btnS].forEach(function (b) {
    b.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
    b.addEventListener('pointerdown', function (ev) { if (ev.pointerType === 'mouse') ev.preventDefault(); });
  });
  inputEl.addEventListener('input', onInput);
  inputEl.addEventListener('compositionend', onInput);
  // iOS keyboard dictation (and some autocorrect replacements) can update the field without an
  // 'input' event, so the 2.5 s pause translation would never start. While the field is focused,
  // notice value changes directly and treat them like typing.
  var seenValue = inputEl.value, watchId = null;
  function watchValue() {
    if (inputEl.value !== seenValue) {
      seenValue = inputEl.value;
      if (!inputEl.readOnly) onInput();
    }
  }
  inputEl.addEventListener('focus', function () {
    seenValue = inputEl.value;
    if (!watchId) watchId = setInterval(watchValue, 300);
  });
  inputEl.addEventListener('blur', function () {
    watchValue();
    if (watchId) { clearInterval(watchId); watchId = null; }
  });
  inputEl.addEventListener('keyup', watchValue);
  setInterval(function () { if (document.activeElement === inputEl) watchValue(); }, 500);
  formEl.addEventListener('submit', function (ev) {
    ev.preventDefault();                         // Enter / Return ("go")
    if (!mode) return;
    if (!cleanText()) { setStatus('Type or dictate something first', 'warn'); return; }
    go(true);
    inputEl.blur();                              // close keyboard so the big text is visible
  });

  /* ---------- Text to speech (reads the translation in the big output) ---------- */
  var ttsBtn = $('tts');
  var synth = window.speechSynthesis;
  var canSpeak = !!(synth && window.SpeechSynthesisUtterance);
  var speaking = false, voices = [], speakToken = 0;

  function loadVoices() { try { voices = synth.getVoices() || []; } catch (e) { voices = []; } }
  if (canSpeak) {
    loadVoices();
    if (synth.addEventListener) synth.addEventListener('voiceschanged', loadVoices);
    else if ('onvoiceschanged' in synth) synth.onvoiceschanged = loadVoices;
  }
  function norm(l) { return String(l || '').toLowerCase().replace('_', '-'); }
  // Natural-voice ranking: Premium/Enhanced/Siri > Google/Natural > any voice in the language.
  // Locale preference only breaks ties inside a tier (es: MX, US, ES, other es-*; en: en-US first).
  var LOCALE_PREF = { es: ['es-mx', 'es-us', 'es-es'], en: ['en-us'] };
  function tierOf(v) {
    var n = String(v.name || '');
    if (/premium|enhanced|siri/i.test(n)) return 0;
    if (/google|natural/i.test(n)) return 1;
    return 2;
  }
  function pickVoice(lang) {
    if (!voices.length) loadVoices();
    var base = norm(lang).split('-')[0], pref = LOCALE_PREF[base] || [];
    var best = null, bestScore = 1e9;
    for (var i = 0; i < voices.length; i++) {
      var v = voices[i], l = norm(v.lang);
      if (l !== base && l.indexOf(base + '-') !== 0) continue;           // wrong language
      var loc = pref.indexOf(l); if (loc < 0) loc = pref.length;          // unlisted locale ranks last
      var score = tierOf(v) * 100 + loc * 10 + (v.localService ? 0 : 1);
      if (score < bestScore) { bestScore = score; best = v; }
    }
    return best;
  }
  function setTtsBtn(on) {
    ttsBtn.classList.toggle('on', on);
    ttsBtn.textContent = on ? '■ Stop' : '🔊 Speak';
  }
  function stopSpeaking() {
    speakToken++;
    speaking = false;
    setTtsBtn(false);
    if (canSpeak) { try { synth.cancel(); } catch (e) {} }
  }
  function onTts() {
    if (session) abortListen();            // never let the mic pick up our own playback
    if (!canSpeak) { setStatus('Speech playback is not supported on this browser.', 'err'); return; }
    if (speaking) { stopSpeaking(); setStatus('Stopped', ''); return; }   // second tap stops
    if (!lastOut || !lastOut.text) { setStatus('Nothing to read yet', 'warn'); return; }
    var busy = false;
    try { busy = !!(synth.speaking || synth.pending || synth.paused); } catch (e) {}
    if (busy) { try { synth.cancel(); } catch (e) {} }                     // only cancel if something is queued
    var token = ++speakToken;
    var u = new window.SpeechSynthesisUtterance(lastOut.text);              // created inside the tap (iOS gesture rule)
    var v = pickVoice(lastOut.lang);
    u.lang = v ? v.lang : lastOut.lang;
    if (v) u.voice = v;
    u.rate = 0.95;           // slightly slower than default for clarity
    u.onstart = function () { if (token === speakToken) setStatus('Speaking…', 'live'); };
    u.onend = function () {
      if (token !== speakToken) return;
      speaking = false; setTtsBtn(false); setStatus('Done', 'ok');
    };
    u.onerror = function (ev) {
      if (token !== speakToken) return;
      speaking = false; setTtsBtn(false);
      var e = ev && ev.error;
      if (e === 'canceled' || e === 'interrupted') return;
      setStatus('Could not play audio. Check the volume and silent switch.', 'err');
    };
    speaking = true; setTtsBtn(true); setStatus('Speaking…', 'live');
    u.__started = false;
    var origStart = u.onstart;
    u.onstart = function (ev) { u.__started = true; origStart(ev); };
    function say() {
      try { synth.speak(u); try { if (synth.paused) synth.resume(); } catch (e) {} }
      catch (e) { speaking = false; setTtsBtn(false); setStatus('Could not play audio.', 'err'); }
    }
    if (busy && isIOS) setTimeout(function () { if (token === speakToken) say(); }, 60); else say();
    // iOS Safari sometimes silently drops speak(): if nothing started, retry once.
    setTimeout(function () {
      if (token !== speakToken || !speaking || u.__started) return;
      try { synth.cancel(); } catch (e) {}
      say();
    }, 1500);
  }
  // Keep the keyboard/focus as it is: don't let the tap pull focus off the input (mouse/Android).
  ttsBtn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  ttsBtn.addEventListener('click', onTts);
  if (!canSpeak) { ttsBtn.classList.add('na'); }
  window.addEventListener('pagehide', function () { if (canSpeak) { try { synth.cancel(); } catch (e) {} } });

  function speakDirect(text, lang) {
    if (!canSpeak) { setStatus('Speech playback is not supported on this browser.', 'err'); return false; }
    if (!text) return false;
    if (session) abortListen();
    stopSpeaking();
    var u = new window.SpeechSynthesisUtterance(text);
    var v = pickVoice(lang);
    u.lang = v ? v.lang : lang;
    if (v) u.voice = v;
    u.rate = 0.95;
    try { synth.speak(u); return true; } catch (e) { return false; }
  }

  /* ---------- Show Big overlay (full-screen, flip 180°, speak) ---------- */
  var bigView = $('bigView'), bigStage = $('bigStage'), bigText = $('bigText'), bigWrap = $('bigTextWrap'),
      bigOrig = $('bigOrig'), bigFlip = $('bigFlip'), bigSpeak = $('bigSpeak'), bigClose = $('bigClose');
  var bigFlipped = false;

  function fitBig() {
    if (!bigOpen) return;
    var lo = 20, hi = 260, best = 20;
    var maxH = bigWrap.clientHeight - 4;
    bigText.style.overflowWrap = 'normal';
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      bigText.style.fontSize = mid + 'px';
      if (bigText.scrollHeight <= maxH && bigText.scrollWidth <= bigText.clientWidth + 1) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    bigText.style.fontSize = best + 'px';
    bigText.style.overflowWrap = '';
  }
  function setBigFlip(on) {
    bigFlipped = !!on;
    bigStage.classList.toggle('flipped', bigFlipped);
    bigFlip.classList.toggle('on', bigFlipped);
    bigFlip.setAttribute('aria-pressed', bigFlipped ? 'true' : 'false');
  }
  function openBigView() {
    if (!lastOut || !lastOut.text) return;
    if (session) abortListen();
    try { inputEl.blur(); } catch (e) {}
    bigText.textContent = lastOut.text;
    bigOrig.textContent = lastOrigText;
    setBigFlip(false);
    bigView.classList.add('open');
    bigView.setAttribute('aria-hidden', 'false');
    bigOpen = true;
    fitBig();
    requestAnimationFrame(fitBig);
  }
  function closeBigView() {
    if (!bigView || !bigOpen) return;
    bigOpen = false;
    bigView.classList.remove('open');
    bigView.setAttribute('aria-hidden', 'true');
    setBigFlip(false);
  }
  bigBtn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  bigBtn.addEventListener('click', openBigView);
  bigFlip.addEventListener('click', function () { setBigFlip(!bigFlipped); });
  bigSpeak.addEventListener('click', onTts);          // same iOS-safe TTS as the main Speak button
  bigClose.addEventListener('click', closeBigView);
  bigView.addEventListener('click', function (ev) {   // tap the backdrop (outside text and buttons) closes
    if (ev.target === bigView || ev.target === bigStage || ev.target === bigWrap) closeBigView();
  });
  window.addEventListener('resize', function () { if (bigOpen) fitBig(); });
  window.addEventListener('orientationchange', function () { setTimeout(function () { if (bigOpen) fitBig(); }, 250); });

  /* ---------- Maintenance Phrasebook & Glossary sheet ---------- */
  var openPhrasesBtn = $('openPhrases'), closePhrasesBtn = $('closePhrases'),
      phraseSheet = $('phraseSheet'), phraseSearch = $('phraseSearch'),
      catBar = $('catBar'), phraseMeta = $('phraseMeta'), phraseList = $('phraseList');
  var activeCat = 'all';

  function renderCats() {
    catBar.textContent = '';
    var all = [{ id: 'all', en: 'All' }].concat(glossary.categories || []);
    for (var i = 0; i < all.length; i++) {
      (function (c) {
        var b = document.createElement('button');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.className = activeCat === c.id ? 'on' : '';
        b.textContent = c.en;
        b.addEventListener('click', function () { activeCat = c.id; renderCats(); renderPhrases(); });
        catBar.appendChild(b);
      })(all[i]);
    }
  }

  function catName(id) {
    var cs = glossary.categories || [];
    for (var i = 0; i < cs.length; i++) { if (cs[i].id === id) return cs[i].en; }
    return id;
  }

  function usePhraseInHero(entry) {
    var key = mode || 'e2s';
    var m = MODES[key];
    var src = key === 'e2s' ? entry.en : entry.es;
    var dst = key === 'e2s' ? entry.es : entry.en;
    cancelPause(); abortListen(); stopSpeaking();
    translateSeq++;
    if (!mode) {
      mode = key;
      setBtn('e2s', key === 'e2s'); setBtn('s2e', key === 's2e');
      inputEl.disabled = false;
      inputEl.lang = m.lang; inputEl.setAttribute('lang', m.lang);
      inputEl.placeholder = m.ph;
      micBtn.disabled = false; micBtn.textContent = m.micLabel;
    }
    inputEl.value = '';
    setStatus('Done · Glossary', 'ok');
    showOrig(key, src);
    showTr(dst);
    setLastOut({ text: dst, lang: m.to === 'es' ? 'es-MX' : 'en-US' });
    closePhraseSheet();
  }

  function renderPhrases() {
    var q = normKey(phraseSearch.value);
    var entries = glossary.entries || [];
    var hits = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      if (activeCat !== 'all' && e.cat !== activeCat) continue;
      if (q && normKey(e.en).indexOf(q) === -1 && normKey(e.es).indexOf(q) === -1 && normKey(catName(e.cat)).indexOf(q) === -1) continue;
      hits.push(e);
    }
    phraseMeta.textContent = hits.length + ' of ' + entries.length + ' entries · Tap a card to show big';
    phraseList.textContent = '';
    if (!hits.length) {
      var emp = document.createElement('div');
      emp.className = 'pEmpty';
      emp.textContent = 'No matching phrases or terms.';
      phraseList.appendChild(emp);
      return;
    }
    var frag = document.createDocumentFragment();
    for (var j = 0; j < hits.length; j++) {
      (function (e) {
        var card = document.createElement('div'); card.className = 'pCard';
        var body = document.createElement('div'); body.className = 'pCardBody';
        var en = document.createElement('div'); en.className = 'pEn'; en.textContent = e.en;
        var es = document.createElement('div'); es.className = 'pEs'; es.textContent = e.es;
        body.appendChild(en); body.appendChild(es);
        body.addEventListener('click', function () { usePhraseInHero(e); });

        var foot = document.createElement('div'); foot.className = 'pFoot';
        var tag = document.createElement('span'); tag.className = 'pTag'; tag.textContent = catName(e.cat);
        var btns = document.createElement('div'); btns.className = 'pBtns';
        var bEn = document.createElement('button'); bEn.type = 'button'; bEn.textContent = '🔊 EN';
        bEn.addEventListener('click', function (ev) { ev.stopPropagation(); speakDirect(e.en, 'en-US'); });
        var bEs = document.createElement('button'); bEs.type = 'button'; bEs.textContent = '🔊 ES';
        bEs.addEventListener('click', function (ev) { ev.stopPropagation(); speakDirect(e.es, 'es-MX'); });
        btns.appendChild(bEn); btns.appendChild(bEs);
        foot.appendChild(tag); foot.appendChild(btns);

        card.appendChild(body); card.appendChild(foot);
        frag.appendChild(card);
      })(hits[j]);
    }
    phraseList.appendChild(frag);
  }

  function openPhraseSheet() {
    if (session) abortListen();
    try { inputEl.blur(); } catch (e) {}
    phraseSheet.classList.add('open');
    phraseSheet.setAttribute('aria-hidden', 'false');
    loadGlossary().then(function () { renderCats(); renderPhrases(); });
  }
  function closePhraseSheet() {
    phraseSheet.classList.remove('open');
    phraseSheet.setAttribute('aria-hidden', 'true');
  }
  openPhrasesBtn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  openPhrasesBtn.addEventListener('click', openPhraseSheet);
  closePhrasesBtn.addEventListener('click', closePhraseSheet);
  phraseSearch.addEventListener('input', renderPhrases);

  /* ---------- Photo Translate sheet (lazy-loaded self-hosted OCR) ---------- */
  var openPhotoBtn = $('openPhoto'), closePhotoBtn = $('closePhoto'), photoSheet = $('photoSheet'),
      photoE2S = $('photoE2S'), photoS2E = $('photoS2E'), photoPickBtn = $('photoPickBtn'),
      photoFile = $('photoFile'), photoPreviewWrap = $('photoPreviewWrap'), photoPreview = $('photoPreview'),
      ocrStatus = $('ocrStatus'), ocrProgWrap = $('ocrProgWrap'), ocrProgBar = $('ocrProgBar'),
      ocrText = $('ocrText'), photoTranslateBtn = $('photoTranslateBtn'),
      photoSpeakBtn = $('photoSpeakBtn'), photoBigBtn = $('photoBigBtn'), photoOut = $('photoOut');
  var photoMode = 'e2s', photoResult = null, photoSeq = 0, ocrModPromise = null, previewUrl = null;

  function loadOcrModule() {
    if (window.SpanslatorOCR) return Promise.resolve(window.SpanslatorOCR);
    if (ocrModPromise) return ocrModPromise;
    ocrModPromise = new Promise(function (resolve, reject) {
      var sc = document.createElement('script');
      sc.src = 'ocr.js';
      sc.async = true;
      sc.onload = function () {
        if (window.SpanslatorOCR) resolve(window.SpanslatorOCR);
        else reject(new Error('OCR module failed to load'));
      };
      sc.onerror = function () { ocrModPromise = null; reject(new Error('Could not load OCR module')); };
      document.head.appendChild(sc);
    });
    return ocrModPromise;
  }

  function setPhotoMode(key) {
    photoMode = key;
    photoE2S.classList.toggle('on', key === 'e2s');
    photoS2E.classList.toggle('on', key === 's2e');
  }
  function setOcrStatus(text, cls, prog) {
    ocrStatus.className = cls || '';
    ocrStatus.textContent = text;
    if (typeof prog === 'number') {
      ocrProgWrap.classList.add('show');
      ocrProgBar.style.width = Math.max(0, Math.min(100, Math.round(prog * 100))) + '%';
    } else {
      ocrProgWrap.classList.remove('show');
    }
  }
  function setPhotoOut(text, cls) {
    photoOut.className = cls || '';
    photoOut.textContent = text;
  }
  function setPhotoResult(res) {
    photoResult = res;
    photoSpeakBtn.classList.toggle('idle', !res);
    photoBigBtn.classList.toggle('idle', !res);
  }

  function runPhotoTranslate() {
    var text = (ocrText.value || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
      setPhotoResult(null);
      setPhotoOut('Take a photo or type text above first.', 'hint');
      return;
    }
    var m = MODES[photoMode], seq = ++photoSeq;
    setPhotoResult(null);
    setPhotoOut('Translating…', 'hint');
    translateWithGlossary(text, m.from, m.to).then(function (res) {
      if (seq !== photoSeq) return;
      setPhotoOut(res.out, '');
      setPhotoResult({ mode: photoMode, src: text, out: res.out, lang: m.to === 'es' ? 'es-MX' : 'en-US' });
      if (res.source !== 'online') setOcrStatus('Translated · Glossary applied', 'live');
    }, function () {
      if (seq !== photoSeq) return;
      setPhotoOut('Could not translate. Check your internet connection and try again.', 'err');
    });
  }

  function handlePhotoFile(file) {
    if (!file) return;
    if (previewUrl) { try { URL.revokeObjectURL(previewUrl); } catch (e) {} }
    previewUrl = URL.createObjectURL(file);
    photoPreview.src = previewUrl;
    photoPreviewWrap.classList.add('show');
    setOcrStatus('Loading OCR…', 'live', 0.05);
    setPhotoResult(null);
    setPhotoOut('Reading photo…', 'hint');
    var srcLang = MODES[photoMode].from;
    loadOcrModule().then(function (ocr) {
      return ocr.recognize(file, srcLang, function (msg, p) { setOcrStatus(msg, 'live', p); });
    }).then(function (res) {
      var text = (res && res.text || '').trim();
      ocrText.value = text;
      if (text) {
        setOcrStatus('Text read — edit if needed', 'live');
        runPhotoTranslate();
      } else {
        setOcrStatus('No text found — try closer, brighter lighting, or type below', 'err');
        setPhotoOut('No readable text detected in that photo.', 'hint');
      }
    }, function (err) {
      setOcrStatus('OCR error: ' + (err && err.message ? err.message : 'could not read photo'), 'err');
      setPhotoOut('Could not read text from the photo. You can type or paste it above.', 'err');
    });
  }

  function openPhotoSheet() {
    if (session) abortListen();
    try { inputEl.blur(); } catch (e) {}
    setPhotoMode(mode || 'e2s');
    photoSheet.classList.add('open');
    photoSheet.setAttribute('aria-hidden', 'false');
  }
  function closePhotoSheet() {
    photoSheet.classList.remove('open');
    photoSheet.setAttribute('aria-hidden', 'true');
  }

  openPhotoBtn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  openPhotoBtn.addEventListener('click', openPhotoSheet);
  closePhotoBtn.addEventListener('click', closePhotoSheet);
  photoE2S.addEventListener('click', function () { setPhotoMode('e2s'); });
  photoS2E.addEventListener('click', function () { setPhotoMode('s2e'); });
  photoPickBtn.addEventListener('click', function () { photoFile.value = ''; photoFile.click(); });
  photoFile.addEventListener('change', function () { if (photoFile.files && photoFile.files[0]) handlePhotoFile(photoFile.files[0]); });
  photoTranslateBtn.addEventListener('click', runPhotoTranslate);
  photoSpeakBtn.addEventListener('click', function () {
    if (!photoResult) { setOcrStatus('Translate something first', 'err'); return; }
    speakDirect(photoResult.out, photoResult.lang);
  });
  photoBigBtn.addEventListener('click', function () {
    if (!photoResult) return;
    var key = photoResult.mode, m = MODES[key];
    if (!mode || mode !== key) {
      mode = key;
      setBtn('e2s', key === 'e2s'); setBtn('s2e', key === 's2e');
      inputEl.disabled = false; inputEl.lang = m.lang; inputEl.setAttribute('lang', m.lang);
      inputEl.placeholder = m.ph; micBtn.disabled = false; micBtn.textContent = m.micLabel;
    }
    setStatus('Done', 'ok');
    showOrig(key, photoResult.src.replace(/\s+/g, ' '));
    showTr(photoResult.out);
    setLastOut({ text: photoResult.out, lang: photoResult.lang });
    closePhotoSheet();
  });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { closePhraseSheet(); closePhotoSheet(); closeBigView(); }
  });

  /* ---------- Built-in speech recognition (mic button) ---------- */
  // Fresh SpeechRecognition per tap, wrapped in a session object. Every handler checks it still
  // belongs to the current session, so late events from an old/aborted recognizer do nothing.
  // finishListen() is the ONE teardown: idempotent, reachable from onend, onerror, tap-stop,
  // the watchdogs and page-hide, so the UI can never stay stuck on "Listening".
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
              (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var isStandalone = !!navigator.standalone ||
              (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  var IOS_HINT = 'Speech is unreliable in the home-screen app. Try Safari or the keyboard mic.';
  var T_START_WAIT = 15000;  // mic never started (permission prompt can take a while)
  var T_NO_SPEECH  = 8000;   // started, but nothing heard
  var T_STALL      = 4000;   // got interim text, but no more results and no onend
  var T_FINAL_WAIT = 1200;   // got a final result, but no onend
  var T_STOP_WAIT  = 1500;   // after tap-stop, onend did not arrive
  var session = null, sessionSeq = 0;

  function clearTimers(s) { if (s.timer) { clearTimeout(s.timer); s.timer = null; } }
  function arm(s, ms, fn) { clearTimers(s); s.timer = setTimeout(function () { if (session === s) fn(); }, ms); }
  function detach(s) {
    var r = s.rec;
    if (!r) return;
    r.onstart = r.onaudiostart = r.onspeechstart = r.onresult = r.onerror = r.onend = r.onnomatch = null;
    try { r.abort(); } catch (e) {}
    s.rec = null;
  }
  function setMicUi(on) {
    micBtn.classList.toggle('on', on);
    micBtn.textContent = on ? '■ Stop' : (mode ? MODES[mode].micLabel : '🎤 Listen');
    inputEl.readOnly = on;      // typing is paused while the recognizer owns the box
  }
  function maybeIosHint() { micHintEl.textContent = (isIOS && isStandalone) ? IOS_HINT : ''; }

  // Drop the session without translating (mode switch, TTS tap).
  function abortListen() {
    var s = session;
    if (!s) return;
    session = null;
    clearTimers(s);
    detach(s);
    setMicUi(false);
  }

  // Tear down the session; translate whatever was heard (final or last interim), else report.
  function finishListen(s, opts) {
    if (session !== s) return;
    opts = opts || {};
    session = null;
    clearTimers(s);
    detach(s);
    setMicUi(false);
    var text = (s.text || '').replace(/\s+/g, ' ').trim();
    try { inputEl.blur(); } catch (e) {}
    if (text) {
      micHintEl.textContent = '';
      inputEl.value = text;
      go(true);                          // same translate-and-clear flow as typing / Enter
      return;
    }
    inputEl.value = '';
    setLastOut(null); lastDone = null; showOrig(s.mode, '');
    maybeIosHint();
    if (s.mode === 's2e') kbTip(true);
    if (opts.error) {
      setStatus(opts.status || 'Problem', 'err');
      showError(opts.error);
    } else {
      setStatus('Heard nothing', 'warn');
      trEl.style.whiteSpace = 'pre-line';
      showTr("I didn't hear anything, tap and try again.\nNo oí nada. Toque e intente de nuevo.", 'hint');
    }
  }

  function startListening() {
    if (!mode) { setStatus('Tap E2S or S2E first', 'warn'); return; }
    if (!SR) {
      setStatus('Speech recognition is not available here – use the keyboard mic', 'err');
      maybeIosHint();
      return;
    }
    var cur = session;
    if (cur) {                           // second tap: stop and translate what we have
      if (cur.stopping) return;
      cur.stopping = true;
      setStatus('Stopping…', 'busy');
      try { if (cur.rec) cur.rec.stop(); } catch (e) {}
      arm(cur, T_STOP_WAIT, function () { finishListen(cur); });   // onend may never come on iOS
      return;
    }
    cancelPause(); stopSpeaking();
    translateSeq++; lastDone = null; setLastOut(null);   // cancel any in-flight translation
    micHintEl.textContent = '';
    showOrig(mode, '');
    inputEl.value = '';
    try { inputEl.blur(); } catch (e) {}               // close the keyboard; the recognizer owns the box now
    trEl.style.whiteSpace = 'pre-line';
    showTr(MODES[mode].listenMsg, 'hint');
    setStatus('Starting microphone…', 'busy');
    var s = { id: ++sessionSeq, mode: mode, text: '', gotFinal: false, recIndex: 0, stopping: false, rec: null, timer: null };
    session = s;
    setMicUi(true);
    listen(s);                           // synchronously inside the tap (iOS gesture rule)
  }

  function listen(s) {
    var m = MODES[s.mode];
    var r;
    try { r = new SR(); } catch (e) { finishListen(s, { error: 'Could not start the microphone. Try again.', status: 'Mic problem' }); return; }
    s.rec = r;
    r.lang = m.rec[s.recIndex];
    r.interimResults = true;
    r.continuous = false;
    r.maxAlternatives = 1;
    function mine() { return session === s && s.rec === r; }
    r.onstart = function () {
      if (!mine()) return;
      setStatus('Listening…', 'live');
      arm(s, T_NO_SPEECH, function () { finishListen(s); });
    };
    r.onspeechstart = function () { if (mine()) setStatus('Hearing you…', 'live'); };
    r.onresult = function (ev) {
      if (!mine()) return;
      var interim = '', fin = '';
      for (var i = 0; i < ev.results.length; i++) {
        var res = ev.results[i];
        if (!res || !res[0]) continue;
        if (res.isFinal) fin += res[0].transcript; else interim += res[0].transcript;
      }
      var text = (fin + ' ' + interim).replace(/\s+/g, ' ').trim();
      if (text) s.text = text;           // keep the last non-empty transcript (interim or final)
      if (fin) s.gotFinal = true;
      if (s.text) inputEl.value = s.text;            // live text in the box
      if (s.text) setStatus(s.gotFinal ? 'Got it…' : 'Hearing you…', 'live');
      if (!s.stopping) arm(s, s.gotFinal ? T_FINAL_WAIT : T_STALL, function () { finishListen(s); });
    };
    r.onerror = function (ev) {
      if (!mine()) return;
      var e = ev && ev.error;
      if (e === 'no-speech') { finishListen(s); return; }
      if (e === 'aborted') { finishListen(s, { error: 'Listening was interrupted. Tap Listen and try again.', status: 'Interrupted' }); return; }
      if (e === 'language-not-supported' && s.recIndex < m.rec.length - 1) {
        s.recIndex++;                    // bounded fallback: each locale tried at most once, no loop
        detach(s);
        listen(s);
        return;
      }
      var msg, st;
      if (e === 'not-allowed' || e === 'service-not-allowed') {
        st = 'Mic blocked';
        msg = 'Microphone or speech recognition is blocked. Allow it in Settings (Safari / Siri & Dictation), or use the keyboard mic.';
      } else if (e === 'audio-capture') {
        st = 'No microphone';
        msg = 'No microphone found, or another app is using it. Close other apps using the mic and try again.';
      } else if (e === 'network') {
        st = 'No connection';
        msg = 'Speech recognition needs an internet connection. Check your signal and try again.';
      } else if (e === 'language-not-supported') {
        st = 'Language not supported';
        msg = 'This phone does not support that language for speech. Use the keyboard mic instead.';
      } else {
        st = 'Speech error';
        msg = 'Speech error (' + e + '). Tap Listen again, or use the keyboard mic.';
      }
      finishListen(s, { error: msg, status: st });
    };
    r.onend = function () { if (mine()) finishListen(s); };
    arm(s, T_START_WAIT, function () {
      finishListen(s, { error: 'The microphone did not start. Check permission and tap Listen again.', status: 'Mic did not start' });
    });
    try { r.start(); }
    catch (e) { finishListen(s, { error: 'Could not start the microphone. Try again.', status: 'Mic problem' }); }
  }

  if (!SR) micBtn.classList.add('na');
  micBtn.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  micBtn.addEventListener('click', startListening);
  // Backgrounding the app kills the mic; never leave the UI stuck.
  document.addEventListener('visibilitychange', function () { if (document.hidden && session) finishListen(session); });
  window.addEventListener('pagehide', function () { if (session) finishListen(session); });

  // Keep layout fitted to the visible area when the on-screen keyboard opens/closes.
  function onViewport() {
    var vv = window.visualViewport;
    if (vv) {
      document.documentElement.style.setProperty('--vh', vv.height + 'px');
      document.body.classList.toggle('kb', vv.height < window.innerHeight - 120);
      if (document.body.classList.contains('kb')) window.scrollTo(0, 0);
    }
    if (trEl.className === '' ) fit();
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', onViewport);
    window.visualViewport.addEventListener('scroll', function () { window.scrollTo(0, 0); });
  }
  window.addEventListener('resize', onViewport);
  onViewport();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { scope: './', updateViaCache: 'none' }).then(function (reg) {
        try { reg.update(); } catch (e) {}
      }).catch(function () {});
    });
    // A new service worker took over (new app version). Never reload once the user has picked a mode
    // (that would reset the mode, drop focus and close the keyboard mid-use); the new version is used
    // on the next launch. Reload only if the page is still untouched.
    var hadController = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!hadController || reloaded) { hadController = true; return; }
      reloaded = true;
      if (!mode && !cleanText()) location.reload();
    });
  }
})();
