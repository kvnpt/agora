// Where an event or a service is held, chosen — the one control every form
// that asks uses: a rule's form, Add schedule, an event's edit dialog and the
// add-event editor's cards (in the app and in /admin).
//
// Three answers, as worker/lib/venues.mjs reads them:
//
//   At the parish     nothing set; the parish's church
//   Another parish    one parish on file, chosen from the one list every
//                     parish is chosen from (parish-picker.js), nearest first
//   Somewhere else    the place in words, and a pin: found on Google Maps
//                     (POST /api/admin/places, the parish form's Find), a
//                     Google Maps link pasted in its place, or put on the door
//                     by hand where the host offers a map (`pickPin`). What
//                     Google cannot find is looked up from the address on
//                     OpenStreetMap (POST /api/admin/geocode), as before.
//                     Typing new words drops a looked-up pin — it described
//                     the old address — but never a hand-placed one or a
//                     place picked on Google Maps, the rule the parish form
//                     keeps.
//
// Kevin, 20 Dec 2026: the Night Run at "Darling Square, Darling Harbour" had
// only "Look up the address", which asks OpenStreetMap, and OpenStreetMap had
// nothing for those words; Google Maps had the place, and his share link.
//
// The value is the four fields a request sends: location_parish_id,
// location_override, location_lat, location_lng. `onChange` hears every change.
(function (root) {
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const EMPTY = { location_parish_id: null, location_override: null, location_lat: null, location_lng: null };
  // The list of parishes, and the suburb a row of it shows (parish-picker.js).
  const picker = () => (typeof module === 'object' && module.exports ? require('./parish-picker.js') : root.AgoraParishPicker);
  const suburbOf = (address) => picker().suburbOf(address);

  /** Which of the three a value is. */
  const modeOf = (v) => (v.location_parish_id ? 'parish'
    : (v.location_override || v.location_lat != null) ? 'custom' : 'home');

  /**
   * @param {HTMLElement} el
   * @param {object} o
   *   value      the four fields, as stored
   *   host       the parish running it: {id, name, lat, lng}
   *   parishes   every parish on file: [{id, name, address, lat, lng, jurisdiction}]
   *   places     async (words, near) => {places: [{name, address, lat, lng}], error?}
   *              — Google Maps, through the Worker; omitted, OpenStreetMap only
   *   geocode    async (address, near) => {lat, lng} | null — omitted, no lookup
   *   pickPin    ({lat, lng, title}, done) => void — omitted, no map
   *   onChange   (value) => void
   */
  function mount(el, o) {
    const st = {
      v: { ...EMPTY, ...(o.value || {}) },
      mode: null,
      q: '',
      manualPin: false,
      // The pin is the place picked on Google Maps (kept like one placed by hand).
      fromMaps: false,
      // What Google Maps found for the words, to pick from; which was picked.
      results: [],
      chosen: -1,
      status: '',
    };
    st.mode = modeOf(st.v);
    let host = o.host || {};
    const othersOf = () => (o.parishes || []).filter(p => p && p.id && p.id !== host.id && p.id !== '_unassigned');

    el.classList.add('vp');
    el.innerHTML = `
      <div class="vp-modes" role="radiogroup" aria-label="Where it is held">
        <button type="button" role="radio" data-vp-mode="home">At ${esc(host.name ? 'the parish' : 'home')}</button>
        <button type="button" role="radio" data-vp-mode="parish">Another parish</button>
        <button type="button" role="radio" data-vp-mode="custom">Somewhere else</button>
      </div>
      <div class="vp-pane" data-vp-pane="parish" hidden><div data-vp-parish></div></div>
      <div class="vp-pane" data-vp-pane="custom" hidden>
        <input class="vp-text" placeholder="The place and its address — Bankstown Sports Club, 8 Greenfield Pde, Bankstown" autocomplete="off">
        <div class="vp-actions">
          ${o.places || o.geocode ? '<button type="button" class="vp-btn" data-vp-act="find">Find on Google Maps</button>' : ''}
          ${o.pickPin ? '<button type="button" class="vp-btn" data-vp-act="pin">Move the pin</button>' : ''}
        </div>
        <div class="vp-results" data-vp-results></div>
        <div class="vp-status" aria-live="polite"></div>
      </div>`;
    const $ = (sel) => el.querySelector(sel);
    $('.vp-text').value = st.v.location_override || '';

    const emit = () => { if (o.onChange) o.onChange({ ...st.v }); };
    const P = () => root.AgoraPlaces || null;
    // A box drawn again changes only what differs (shared/morph.js).
    const paint = (box, html) => { if (root.AgoraMorph) root.AgoraMorph.morph(box, html); else box.innerHTML = html; };

    // Which parish: what is chosen, and a tap opens the list.
    // The other parishes, nearest the one running it first.
    const around = () => ({
      parishes: othersOf(),
      origin: host.lat != null ? { lat: host.lat, lng: host.lng, label: host.name || 'the parish' } : null,
      first: host.jurisdiction || null,
    });
    const which = picker().field($('[data-vp-parish]'), {
      ...around(), value: st.v.location_parish_id, title: 'Another parish', placeholder: 'Choose the parish…',
      onChange: (id) => { st.v = { ...EMPTY, location_parish_id: id }; emit(); },
    });

    // Words that only name a room of the parish's church ("Church Hall",
    // shared/places.js): shown under the parish, with its pin and its Maps place.
    const roomHere = (words) => !!(words && root.AgoraPlaces && root.AgoraPlaces.roomOf(words, host) != null);
    function renderStatus() {
      const v = st.v;
      $('.vp-status').textContent = st.status
        || (st.results.length && st.chosen < 0 ? 'Tap the place it is.' : '')
        || (roomHere(v.location_override)
          ? `“${v.location_override}” reads as part of the parish's own church: the card shows it under the parish, and Google Maps opens the parish.`
          : '')
        || (v.location_lat != null
          ? `Pin: ${v.location_lat.toFixed(5)}, ${v.location_lng.toFixed(5)}${st.fromMaps ? ' (from Google Maps)' : st.manualPin ? ' (placed by hand)' : ''} — it shows on the map as its own marker.`
          : (v.location_override ? 'No pin yet. Find it on Google Maps, or place it by hand.'
            : 'Type the place and its address, or paste its Google Maps link.'));
    }
    // What Google Maps found: a row each, the one picked marked.
    function paintResults() {
      paint($('[data-vp-results]'), st.results.map((pl, i) => {
        const title = pl.name || pl.address || '';
        return `<button type="button" class="vp-result${i === st.chosen ? ' chosen' : ''}" data-key="${esc(pl.id || `${pl.lat},${pl.lng}`)}" data-vp-pick="${i}">`
          + `<b>${esc(title)}</b>${pl.name && pl.address ? `<small>${esc(pl.address)}</small>` : ''}</button>`;
      }).join(''));
    }
    const pinned = (pl) => pl && pl.lat != null && pl.lng != null && pl.lat !== '' && pl.lng !== ''
      && isFinite(pl.lat) && isFinite(pl.lng);

    /**
     * A place picked on Google Maps: its name and address become the words
     * (shared/places.js placeWords), and its pin the place's own, kept like
     * one placed by hand, so tidying the words afterwards keeps it.
     */
    function take(pl, i) {
      const words = P() ? P().placeWords(pl) : [pl.name, pl.address].filter(Boolean).join(', ');
      st.chosen = i == null ? -1 : i;
      st.manualPin = true;
      st.fromMaps = true;
      st.status = words ? '' : 'Pin from the Google Maps link. Say where it is in words too.';
      $('.vp-text').value = words;
      st.v = { ...st.v, location_override: words || null, location_lat: Number(pl.lat), location_lng: Number(pl.lng) };
      paintResults();
      renderStatus();
      emit();
    }

    /**
     * Find the words (or a pasted link) on Google Maps: a list to pick from,
     * or, for a link, its place straight away. Nothing from Google (no key,
     * a refusal, no match): OpenStreetMap's pin for the address, as the box
     * did before.
     */
    async function find() {
      const btn = $('[data-vp-act="find"]');
      const words = $('.vp-text').value.trim();
      if (!words) { st.status = 'Type the place or its address first, or paste its Google Maps link.'; renderStatus(); return; }
      // A room of the parish's church is the parish's place, never looked up.
      if (roomHere(words)) { st.status = ''; renderStatus(); return; }
      const link = !!(P() && P().isMapsLink(words));
      // Around the parish first, as the save looks it up.
      const near = host.lat != null ? { lat: host.lat, lng: host.lng } : null;
      if (btn) btn.disabled = true;
      st.results = [];
      st.chosen = -1;
      paintResults();
      let r = null;
      if (o.places) {
        st.status = link ? 'Opening that Google Maps link…' : 'Searching Google Maps…';
        renderStatus();
        try { r = await o.places(words, near); } catch { r = null; }
      }
      const all = (r && r.places) || [];
      const found = all.filter(pinned);
      if (found.length) {
        if (btn) btn.disabled = false;
        if (link) return take(found[0]);
        st.results = found;
        st.status = '';
        paintResults();
        renderStatus();
        return;
      }
      // A link Google could not be asked about still says its place in words:
      // those are the place's, and OpenStreetMap is asked for their pin.
      let q = words;
      if (link) {
        q = all[0] && P() ? P().placeWords(all[0]) : '';
        if (!q) {
          if (btn) btn.disabled = false;
          st.status = (r && r.error) || 'That link does not say which place it is. Search for the place by its name instead.';
          renderStatus();
          return;
        }
        $('.vp-text').value = q;
        st.v = { ...st.v, location_override: q,
          location_lat: st.manualPin ? st.v.location_lat : null, location_lng: st.manualPin ? st.v.location_lng : null };
        emit();
      }
      let c = null;
      if (o.geocode) {
        st.status = 'Looking that address up…';
        renderStatus();
        try { c = await o.geocode(q, near); } catch { c = null; }
      }
      if (btn) btn.disabled = false;
      if (!c) {
        st.status = link ? ''
          : 'No match for those words. Try the place’s name and suburb, paste its Google Maps link, or place the pin by hand.';
        renderStatus();
        return;
      }
      st.status = '';
      st.manualPin = false;
      st.fromMaps = false;
      st.v = { ...st.v, location_override: q, location_lat: c.lat, location_lng: c.lng };
      renderStatus();
      emit();
    }

    function render() {
      el.querySelectorAll('[data-vp-mode]').forEach(b => {
        const on = b.dataset.vpMode === st.mode;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', String(on));
      });
      el.querySelectorAll('[data-vp-pane]').forEach(p => { p.hidden = p.dataset.vpPane !== st.mode; });
      if (st.mode === 'parish') which.set(st.v.location_parish_id);
      if (st.mode === 'custom') renderStatus();
    }

    el.addEventListener('click', async (e) => {
      const m = e.target.closest('[data-vp-mode]');
      if (m) {
        st.mode = m.dataset.vpMode;
        st.status = '';
        // Each answer is the whole place: choosing one forgets the others.
        if (st.mode === 'home') st.v = { ...EMPTY };
        else if (st.mode === 'parish') st.v = { ...EMPTY, location_parish_id: st.v.location_parish_id || null };
        else st.v = { ...EMPTY, location_override: $('.vp-text').value.trim() || null,
          location_lat: st.v.location_parish_id ? null : st.v.location_lat,
          location_lng: st.v.location_parish_id ? null : st.v.location_lng };
        render();
        emit();
        // Another parish, and none yet: the list, straight away.
        if (st.mode === 'parish' && !st.v.location_parish_id) which.open();
        if (st.mode === 'custom') $('.vp-text').focus({ preventScroll: true });
        return;
      }
      const pick = e.target.closest('[data-vp-pick]');
      if (pick) { const i = Number(pick.dataset.vpPick); if (st.results[i]) take(st.results[i], i); return; }
      const act = e.target.closest('[data-vp-act]');
      if (!act) return;
      if (act.dataset.vpAct === 'find') {
        await find();
      } else if (act.dataset.vpAct === 'pin') {
        const start = st.v.location_lat != null ? { lat: st.v.location_lat, lng: st.v.location_lng }
          : (host.lat != null ? { lat: host.lat, lng: host.lng } : null);
        o.pickPin({ ...(start || {}), title: st.v.location_override || 'Where it is held' }, (c) => {
          if (!c) return;
          st.manualPin = true;
          st.fromMaps = false;
          st.chosen = -1;
          paintResults();
          st.status = '';
          st.v = { ...st.v, location_override: $('.vp-text').value.trim() || st.v.location_override, location_lat: c.lat, location_lng: c.lng };
          renderStatus();
          emit();
        });
      }
    });

    $('.vp-text').addEventListener('input', (e) => {
      const words = e.target.value.trim() || null;
      // A looked-up pin described the old words; a hand-placed one, or a
      // place picked on Google Maps, stays.
      const keep = st.manualPin;
      st.v = { ...st.v, location_override: words,
        location_lat: keep ? st.v.location_lat : null, location_lng: keep ? st.v.location_lng : null };
      if (!keep) st.fromMaps = false;
      // What Google found was for the words as they were.
      if (st.results.length && st.chosen < 0) { st.results = []; paintResults(); }
      st.status = '';
      renderStatus();
      emit();
    });
    // A Google Maps link pasted in is its place, found straight away.
    $('.vp-text').addEventListener('paste', () => setTimeout(() => {
      if (o.places && P() && P().isMapsLink($('.vp-text').value)) find();
    }, 0));

    render();
    return {
      get: () => ({ ...st.v }),
      set(v) {
        st.v = { ...EMPTY, ...(v || {}) };
        st.mode = modeOf(st.v);
        st.results = [];
        st.chosen = -1;
        st.fromMaps = false;
        $('.vp-text').value = st.v.location_override || '';
        paintResults();
        render();
      },
      /** Another parish runs it now (a draft moved): the list is the rest, from there. */
      setHost(h) { host = h || {}; which.update(around()); },
    };
  }

  const api = { mount, modeOf, suburbOf, EMPTY };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root) root.AgoraVenuePicker = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
