// A time of day, picked from a list in quarter-hours or typed — instead of the
// system's time picker, which on a phone is a wheel of every minute and on a
// desktop a box of segments that will not take "6:30pm".
//
// Like kind-picker.js it DRESSES a real field rather than replacing it: an
// <input type="hidden" data-time-field> holding 'HH:MM' (or '' for none) stays
// in the form, and every reader of `.value` keeps working untouched. The
// visible box shows "9:30 am"; tapping it opens the quarter-hours, the first
// entry of which is "Custom time", for the 6:05 Vespers nobody rounds. Typing
// works too — straight away with a keyboard, and on a phone once "Custom
// time" has asked for one (the box holds back the on-screen keyboard until
// then, since most picks are a tap on the list).
//
//   data-tf-optional     the field may be empty; the list offers "No time"
//   data-tf-none="…"     what that entry says ("No end time")
//   data-tf-name="…"     its name, for data-tf-near on another field
//   data-tf-near="…"     opened empty, the list starts an hour after that one
//   data-tf-label="…"    what a screen reader calls the box
//
// Classic script, the dual shape of its neighbours: the parsing is a module
// export for the tests (d1/time-field.test.mjs), the dressing a browser global.
(function (root) {
  const STEP = 15;

  /**
   * 'HH:MM' for what somebody typed, or null if it is not a time.
   * "9", "9am", "9:30", "930", "0930", "9.30 pm", "18:05", "noon", "midnight".
   */
  function parseTime(text) {
    let s = String(text == null ? '' : text).trim().toLowerCase();
    if (!s) return null;
    if (s === 'noon' || s === 'midday') return '12:00';
    if (s === 'midnight') return '00:00';
    // "p.m." first, so its dots are not read as the hour's.
    s = s.replace(/([ap])\.?\s*m\.?$/, '$1m').replace(/\./g, ':').replace(/\s+/g, '');
    const m = s.match(/^(\d{1,2})(?::?(\d{2}))?(am|pm|a|p)?$/);
    if (!m) return null;
    let h = Number(m[1]);
    const min = m[2] == null ? 0 : Number(m[2]);
    const mer = m[3] ? m[3][0] : null;
    if (min > 59) return null;
    if (mer) {
      if (h < 1 || h > 12) return null;
      if (mer === 'p' && h !== 12) h += 12;
      if (mer === 'a' && h === 12) h = 0;
    } else if (h > 23) {
      return null;
    }
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  /** '18:30' → '6:30 pm'; '' for anything that is not 'HH:MM'. */
  function formatTime(hhmm) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return '';
    const h = Number(m[1]);
    return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
  }

  /** Every quarter-hour of the day, as 'HH:MM'. */
  function slots(step = STEP) {
    const out = [];
    for (let t = 0; t < 24 * 60; t += step) {
      out.push(`${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`);
    }
    return out;
  }

  /** The slot to scroll to for `hhmm`: itself, or the one before it. */
  function nearestSlot(hhmm, step = STEP) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const t = Math.floor((Number(m[1]) * 60 + Number(m[2])) / step) * step;
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }

  /** `hhmm` plus `mins`, within the day. */
  function addMinutes(hhmm, mins) {
    const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    const t = Math.min(24 * 60 - STEP, Math.max(0, Number(m[1]) * 60 + Number(m[2]) + mins));
    return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  }

  const api = { parseTime, formatTime, slots, nearestSlot, addMinutes };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.AgoraTimeField = api;
  if (typeof document === 'undefined') return;

  // ── the dressing ──

  const SEL = 'input[data-time-field]';
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const CHEVRON = '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6.5 8 10.5 12 6.5"/></svg>';

  function dress(field) {
    if (!field || field.dataset.tfDressed) return;
    field.dataset.tfDressed = '1';
    const optional = field.hasAttribute('data-tf-optional');
    const noneLabel = field.dataset.tfNone || 'No time';

    const wrap = document.createElement('div');
    wrap.className = 'tf';
    wrap.innerHTML = `<input type="text" class="tf-text" autocomplete="off" autocapitalize="off" spellcheck="false"
        inputmode="none" enterkeyhint="done" placeholder="${optional ? esc(noneLabel) : 'Pick or type a time'}"
        aria-label="${esc(field.dataset.tfLabel || 'Time')}" aria-haspopup="listbox" aria-expanded="false">
      <button type="button" class="tf-btn" tabindex="-1" aria-hidden="true">${CHEVRON}</button>
      <div class="tf-list" role="listbox" hidden></div>`;
    field.after(wrap);
    const text = wrap.querySelector('.tf-text');
    const list = wrap.querySelector('.tf-list');
    const scope = () => field.closest('form, .detail-edit-form, [data-tf-scope]') || document;

    const proto = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    const show = () => {
      text.value = formatTime(proto.get.call(field));
      wrap.classList.remove('tf-bad');
    };
    // Code that sets .value directly fires no event; follow it anyway.
    Object.defineProperty(field, 'value', {
      configurable: true,
      get() { return proto.get.call(this); },
      set(v) { proto.set.call(this, v); show(); },
    });

    const set = (v) => {
      const was = proto.get.call(field);
      proto.set.call(field, v || '');
      show();
      if (was !== (v || '')) {
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new Event('change', { bubbles: true }));
      }
    };

    const renderList = () => { list.innerHTML = listHTML(field, proto.get.call(field)); };

    const open = () => {
      if (!list.hidden) return;
      renderList();
      list.hidden = false;
      wrap.classList.add('open');
      text.setAttribute('aria-expanded', 'true');
      const r = wrap.getBoundingClientRect();
      wrap.classList.toggle('tf-up', r.bottom + 240 > root.innerHeight && r.top > 260);
      scrollNear(list, nearOf(field, proto.get.call(field), scope()));
    };
    const close = () => {
      if (list.hidden) return;
      list.hidden = true;
      list.innerHTML = '';
      wrap.classList.remove('open', 'tf-up');
      text.setAttribute('aria-expanded', 'false');
    };
    // What was typed, taken when the box is left or Enter is pressed. A time
    // that will not read keeps the box red and the field as it was, so Save
    // sends nothing invented.
    const commit = () => {
      const typed = text.value.trim();
      if (!typed) {
        if (optional) set('');
        else show();
        return true;
      }
      const t = parseTime(typed);
      if (t) { set(t); return true; }
      wrap.classList.add('tf-bad');
      return false;
    };
    const typing = () => {
      text.setAttribute('inputmode', 'text');
      close();
      // A fresh focus is what brings the on-screen keyboard up.
      text.blur();
      text.focus();
      text.select();
    };

    text.addEventListener('focus', () => { if (text.getAttribute('inputmode') === 'none') open(); });
    text.addEventListener('click', open);
    wrap.querySelector('.tf-btn').addEventListener('click', () => (list.hidden ? open() : close()));
    text.addEventListener('input', () => { wrap.classList.remove('tf-bad'); close(); });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); commit(); close(); }
      else if (e.key === 'Escape' && !list.hidden) { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); open(); }
    });
    text.addEventListener('blur', () => {
      // Leaving for the list is not leaving.
      setTimeout(() => {
        if (wrap.contains(document.activeElement)) return;
        commit();
        text.setAttribute('inputmode', 'none');
      }, 0);
    });
    // pointerdown, so a tap on the list does not first blur the box.
    list.addEventListener('pointerdown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      if (e.target.closest('[data-tf-custom]')) { typing(); return; }
      const item = e.target.closest('[data-tf-value]');
      if (!item) return;
      set(item.dataset.tfValue);
      close();
      text.setAttribute('inputmode', 'none');
      text.blur();
    });

    wrap._tfClose = close;
    wrap._tfCommit = commit;
    field._tfSet = set;
    show();
  }

  // The quarter-hours scroll between what stays put: "No end time" above
  // them, and "Custom time" at the foot (Kevin, 1 Dec 2026), so the way to
  // type a time is never scrolled out of sight.
  function listHTML(field, cur, note = '') {
    const optional = field.hasAttribute('data-tf-optional');
    return (note ? `<div class="tf-note">${esc(note)}</div>` : '')
      + (optional ? `<div class="tf-head"><button type="button" class="tf-item tf-none${cur ? '' : ' on'}" data-tf-value="">${esc(field.dataset.tfNone || 'No time')}</button></div>` : '')
      + `<div class="tf-slots">`
      + slots().map(s => `<button type="button" class="tf-item${s === cur ? ' on' : ''}" role="option" aria-selected="${s === cur}" data-tf-value="${s}">${formatTime(s)}</button>`).join('')
      + '</div><div class="tf-foot"><button type="button" class="tf-item tf-custom" data-tf-custom>Custom time…</button></div>';
  }

  /** Where the list opens: the time it holds, or for an empty end time an hour after the start. */
  function nearOf(field, cur, scope) {
    if (cur) return cur;
    if (!field.dataset.tfNear) return null;
    const other = scope.querySelector(`[data-time-field][data-tf-name="${CSS.escape(field.dataset.tfNear)}"]`);
    return other && other.value ? addMinutes(other.value, 60) : null;
  }

  /** The quarter-hours scrolled to `near`, or to the morning. */
  function scrollNear(list, near) {
    const pane = list.querySelector('.tf-slots');
    const target = pane && pane.querySelector(`[data-tf-value="${nearestSlot(near || '09:00')}"]`);
    if (target) pane.scrollTop = target.offsetTop - pane.offsetTop - pane.clientHeight / 2 + target.offsetHeight / 2;
    return target;
  }

  /** The field's value set as a pick sets it: the box follows, and the form hears of it. */
  function setValue(field, v) {
    if (field._tfSet) return field._tfSet(v);
    if (field.value === (v || '')) return;
    field.value = v || '';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // ── out of the words on an event card (card-face.js) ──
  //
  // Kevin, 1 Dec 2026: "skip the drawer and just have the time drop downs
  // get summoned straight from the time text." The same quarter-hours as a
  // box's, opened under the words that show a time, for the field behind
  // them. Custom time… makes those words the box to type in (typeIn): the
  // card draws a box where they were and hands it over.
  //
  //   near      the time to open at, when the field is empty (a date of a
  //             service shows its service's)
  //   note      words over the list: what the poster's reader said of it
  //   onCustom  Custom time… was picked
  //   onClose   the list went, picked from or not

  let floating = null;
  function closeFloat() {
    if (!floating) return;
    const f = floating;
    floating = null;
    document.removeEventListener('pointerdown', f._outside, true);
    document.removeEventListener('keydown', f._key, true);
    document.removeEventListener('scroll', f._scroll, true);
    if (f._anchor) f._anchor.setAttribute('aria-expanded', 'false');
    f.remove();
    if (f._onClose) f._onClose();
  }

  function pickAt(field, anchor, { near = null, note = '', onCustom = null, onClose = null } = {}) {
    const again = floating && floating._anchor === anchor;
    closeFloat();
    if (again) return null;   // a second tap on the words shuts it
    const cur = field.value;
    const list = document.createElement('div');
    list.className = 'tf-list tf-float';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', field.dataset.tfLabel || 'Time');
    list.innerHTML = listHTML(field, cur, note);
    document.body.appendChild(list);
    // Under the words, or over them when there is more room there; its
    // left edge on theirs, kept on the screen, and no taller than the room.
    const r = anchor.getBoundingClientRect();
    const vw = root.innerWidth, vh = (root.visualViewport && root.visualViewport.height) || root.innerHeight;
    const want = list.offsetHeight;
    const below = vh - r.bottom - 16, above = r.top - 16;
    const down = below >= Math.min(want, 240) || below >= above;
    list.style.left = `${Math.max(10, Math.min(r.left - 12, vw - list.offsetWidth - 10))}px`;
    list.style.maxHeight = `${Math.max(160, Math.min(want, down ? below : above))}px`;
    if (down) list.style.top = `${r.bottom + 6}px`;
    else list.style.bottom = `${root.innerHeight - r.top + 6}px`;
    const scope = field.closest('form, .detail-edit-form, [data-tf-scope]') || document;
    const target = scrollNear(list, nearOf(field, cur || near, scope));
    list._anchor = anchor;
    list._onClose = onClose;
    anchor.setAttribute('aria-haspopup', 'listbox');
    anchor.setAttribute('aria-expanded', 'true');
    // pointerdown, so a tap on the list does not take the focus from where it is.
    list.addEventListener('pointerdown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      if (e.target.closest('[data-tf-custom]')) { closeFloat(); if (onCustom) onCustom(field); return; }
      const item = e.target.closest('[data-tf-value]');
      if (!item) return;
      setValue(field, item.dataset.tfValue);
      closeFloat();
    });
    list._outside = (e) => { if (!list.contains(e.target) && !anchor.contains(e.target)) closeFloat(); };
    list._key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeFloat(); anchor.focus({ preventScroll: true }); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        const items = Array.from(list.querySelectorAll('.tf-item'));
        const i = items.indexOf(document.activeElement);
        const next = items[Math.max(0, Math.min(items.length - 1, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
        if (next) { e.preventDefault(); next.focus({ preventScroll: false }); }
      }
    };
    // The card scrolled under it: the list goes, once its words have moved
    // (a scroll that settles just after the tap leaves them where they were).
    list._scroll = (e) => {
      if (list.contains(e.target)) return;
      if (!anchor.isConnected || Math.abs(anchor.getBoundingClientRect().top - r.top) > 4) closeFloat();
    };
    document.addEventListener('pointerdown', list._outside, true);
    document.addEventListener('keydown', list._key, true);
    document.addEventListener('scroll', list._scroll, { capture: true, passive: true });
    floating = list;
    // A keyboard's way in: the time it holds, else the first row.
    const first = (cur && target) || list.querySelector('.tf-item');
    if (first && !(root.matchMedia && root.matchMedia('(pointer: coarse)').matches)) first.focus({ preventScroll: true });
    return closeFloat;
  }

  /**
   * A box the card drew where a time's words were, made the place to type
   * it ("6:05 pm"): Return or leaving it takes the time; Escape, or leaving
   * it empty where a time is needed, puts the words back as they were. A
   * time that will not read keeps the box, red, and the field as it was, so
   * Save says so (commitAll) rather than send anything invented. `done` is
   * told once, when the box is finished with.
   */
  function typeIn(input, field, { value = '', done = null } = {}) {
    const optional = field.hasAttribute('data-tf-optional');
    input.classList.add('tf-inline');
    input.value = formatTime(field.value || value);
    let over = false;
    const finish = () => { if (over) return; over = true; input._tfCommit = null; if (done) done(); };
    const commit = () => {
      if (over) return true;
      const typed = input.value.trim();
      if (!typed) {
        if (optional) setValue(field, '');
        finish();
        return true;
      }
      const t = parseTime(typed);
      if (t) { setValue(field, t); finish(); return true; }
      input.classList.add('tf-bad');
      return false;
    };
    input._tfCommit = commit;
    input.addEventListener('input', () => input.classList.remove('tf-bad'));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (commit()) input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(); }
    });
    input.addEventListener('blur', () => { commit(); });
    input.focus();
    input.select();
  }

  function dressAll(scope = document) {
    if (scope.matches && scope.matches(SEL)) dress(scope);
    if (scope.querySelectorAll) scope.querySelectorAll(SEL).forEach(dress);
  }

  /** Commit every box under `scope`; false if one holds something that is not a time. */
  function commitAll(scope = document) {
    let ok = true;
    scope.querySelectorAll('.tf, .tf-inline').forEach(w => { if (w._tfCommit && !w._tfCommit()) ok = false; });
    return ok;
  }

  const start = () => {
    document.addEventListener('pointerdown', (e) => {
      document.querySelectorAll('.tf.open').forEach(w => { if (!w.contains(e.target)) w._tfClose(); });
    }, true);
    dressAll(document);
    new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) dressAll(n);
    }).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  Object.assign(api, { dress, dressAll, commitAll, pickAt, typeIn, closePick: closeFloat });
})(typeof globalThis !== 'undefined' ? globalThis : this);
