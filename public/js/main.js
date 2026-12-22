import { api } from './api.js';
import { h, toast } from './dom.js';
import { createMap } from './map.js';

const CATEGORIES = {
  home: { label: 'Heimatkennzeichen', hint: 'Das normale Kennzeichen vor Ort' },
  common: { label: 'Häufig', hint: 'Sieht man hier regelmäßig' },
  rare: { label: 'Selten, aber relevant', hint: 'Taucht hier eher auf als anderswo' },
};
const POSSIBLE = 'Im Zulassungsbezirk erhältlich';
const TYPES = { authority: 'Behörden- oder Sonderkennzeichen', expired: 'Wird nicht mehr ausgegeben' };
const FREQUENCIES = {
  always: { label: 'Immer', hint: 'Steht fest an dieser Stelle' },
  often: { label: 'Häufig', hint: 'Steht oft hier, aber nicht jedes Mal' },
};

const view = document.getElementById('view');
const go = (hash) => { location.hash = hash; };
const placeHref = (id) => `#/ort/${id}`;
const plateHref = (code) => `#/kennzeichen/${encodeURIComponent(code)}`;
const plural = (n, one, many) => `${n.toLocaleString('de')} ${n === 1 ? one : many}`;

const plates = await api.plates();
const plateByCode = new Map(plates.map((p) => [p.code, p]));

/* ---------- Bausteine ---------- */

function plateSign(code, { big = false, link = true } = {}) {
  const cls = ['plate', big && 'big', plateByCode.get(code)?.type === 'expired' && 'expired', code === 'Y' && 'bundeswehr'];
  return h(link ? 'a' : 'span', { class: cls.filter(Boolean).join(' '), href: link && plateHref(code) }, h('span', {}, code));
}

const swatch = (kind) => h('span', { class: `swatch ${kind}`, 'aria-hidden': 'true' });
const legend = (entries) => h('ul', { class: 'legend' }, entries.map(([kind, text]) => h('li', {}, swatch(kind), text)));

const voteText = (votes) => Object.entries(CATEGORIES)
  .filter(([key]) => votes[key]).map(([key, c]) => `${votes[key]}×\u00a0${c.label}`).join(', ');

function matchPlates(query, limit) {
  const code = query.trim().toUpperCase();
  const name = query.trim().toLowerCase();
  if (!code) return [];
  const rank = (p) => (p.code === code ? 0 : p.code.startsWith(code) ? 1
    : name.length > 2 && p.name.toLowerCase().includes(name) ? 2 : 9);
  return plates.map((p) => [rank(p), p]).filter(([r]) => r < 9)
    .sort((a, b) => a[0] - b[0] || a[1].code.length - b[1].code.length || a[1].code.localeCompare(b[1].code, 'de'))
    .slice(0, limit).map(([, p]) => p);
}

/** Kleinster Ausschnitt, der alle Flächen und Standorte zeigt. */
function extent(areas, spots) {
  const boxes = [...areas.map((a) => a.bbox), ...spots.map((s) => [s.lon, s.lat, s.lon, s.lat])];
  return boxes.length ? boxes.reduce((a, b) => [
    Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]) : null;
}

/** Vorschlagsliste mit Tastaturbedienung für die Suche und die Kennzeichen-Felder. */
function combobox(input, list, { find, option, pick, empty }) {
  let options = [];
  let active = -1;
  let request = 0;
  const close = () => {
    request++;
    list.hidden = true;
    active = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  };
  const highlight = (i) => {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', String(n === i)));
    if (i < 0) return;
    input.setAttribute('aria-activedescendant', list.children[i].id);
    list.children[i].scrollIntoView({ block: 'nearest' });
  };
  const choose = (i) => { const o = options[i]; close(); pick(o); };
  const update = async () => {
    if (!input.value.trim()) return close();
    const mine = ++request;
    const found = await find(input.value).catch((err) => { toast(err.message); return []; });
    if (mine !== request) return; // eine neuere Eingabe war schneller
    options = found;
    list.replaceChildren(...options.map((o, i) => h('li', {
      id: `${list.id}-${i}`, role: 'option', 'aria-selected': 'false',
      onmousedown: (e) => e.preventDefault(), onclick: () => choose(i),
    }, option(o))));
    if (!options.length) list.append(h('li', { class: 'empty' }, empty));
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (options.length) highlight(0);
  };
  input.addEventListener('input', update);
  input.addEventListener('focus', update);
  input.addEventListener('blur', close);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (list.hidden || !options.length) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); highlight((active + 1) % options.length); }
    if (e.key === 'ArrowUp') { e.preventDefault(); highlight((active - 1 + options.length) % options.length); }
    if (e.key === 'Enter' && active >= 0) { e.preventDefault(); choose(active); }
  });
}

const plateOption = (p) => [plateSign(p.code, { link: false }), h('span', {}, p.name)];

function plateField(value = '') {
  const list = h('ul', { id: 'plate-options', role: 'listbox', hidden: true });
  const input = h('input', {
    id: 'plate', required: true, value, autocomplete: 'off', spellcheck: 'false', placeholder: 'Kürzel, z. B. HH',
    role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'plate-options', 'aria-autocomplete': 'list',
  });
  combobox(input, list, {
    find: async (q) => matchPlates(q, 6),
    option: plateOption,
    pick: (p) => { input.value = p.code; },
    empty: 'Kein passendes Kürzel gefunden',
  });
  return {
    el: h('div', { class: 'search' }, h('label', { for: 'plate' }, 'Kennzeichen'), input, list),
    read() {
      const code = input.value.trim().toUpperCase();
      if (!plateByCode.has(code)) throw new Error(`„${input.value.trim()}“ ist kein bekanntes Kürzel. Bitte nur das Kürzel eingeben, z. B. HH.`);
      return code;
    },
  };
}

const choices = (legendText, name, options, checked) => h('fieldset', {},
  h('legend', {}, legendText),
  h('div', { class: 'choices' }, Object.entries(options).map(([value, { label, hint }]) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name, value, required: true, checked: value === checked }),
    h('span', {}, h('b', {}, label), h('span', { class: 'small' }, hint))))));

/** Formular, das Fehler an Ort und Stelle zeigt und doppeltes Absenden verhindert. */
function form(submitLabel, fields, onSubmit, extra) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const button = h('button', { class: 'btn' }, submitLabel);
  return h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      error.hidden = true;
      button.disabled = true;
      try {
        await onSubmit(new FormData(e.target));
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        button.disabled = false;
      }
    },
  }, fields, error, h('div', { class: 'row' }, button, extra));
}

const attempt = (fn) => async () => { try { await fn(); } catch (err) { toast(err.message); } };

const spotItem = (s) => h('li', {},
  swatch('spot'),
  h('div', { class: 'grow' },
    h('span', { class: 'name' }, s.note || 'Ohne Notiz'),
    h('span', { class: 'small' }, FREQUENCIES[s.frequency].label, ', eingetragen am ',
      new Date(`${s.created_at.replace(' ', 'T')}Z`).toLocaleDateString('de'))),
  s.mine && h('button', {
    class: 'link danger', type: 'button',
    onclick: attempt(async () => { await api.dropSpot(s.id); toast('Punkt gelöscht'); await render(); }),
  }, 'Löschen'),
  h('button', { class: 'link', type: 'button', onclick: () => map.showPoint(s) }, 'Zeigen'));

/* ---------- Ansichten ---------- */

async function startView() {
  const { areas, spots } = await api.overview();
  return {
    title: null,
    paint: [areas.map((a) => ({ id: a.id, category: 'any' })), spots],
    nodes: [
      h('div', {},
        h('h1', {}, 'Wo findet man welches Kennzeichen?'),
        h('p', { class: 'sub' }, 'Such nach einem Kennzeichen, um seine Verbreitung zu sehen. Oder klick auf der Karte einen Ort an und trag ein, was dort herumfährt.')),
      h('section', {},
        legend([
          ['any', areas.length ? plural(areas.length, 'Ort mit Einträgen', 'Orte mit Einträgen') : 'Orte mit Einträgen, noch keine vorhanden'],
          ['spot', spots.length ? plural(spots.length, 'fester Standort', 'feste Standorte') : 'Feste Standorte, noch keine vorhanden'],
        ])),
      h('section', {},
        h('h2', {}, 'Steht ein Kennzeichen immer an derselben Stelle?'),
        h('p', { class: 'small' }, 'Das lohnt sich vor allem für erloschene und bundesweite Kürzel.'),
        h('p', { class: 'row', style: 'margin-top: 10px' }, h('a', { class: 'btn', href: '#/punkt' }, 'Standort eintragen'))),
    ],
  };
}

async function placeView(id) {
  const place = await api.place(id);

  const resultItem = (r) => h('li', {},
    plateSign(r.plate),
    h('div', { class: 'grow' },
      h('span', { class: 'name' }, plateByCode.get(r.plate)?.name),
      h('span', { class: 'small' }, r.preset ? 'Vorgabe laut Zulassungsbezirk, noch keine Stimmen' : voteText(r.votes))),
    r.mine
      ? h('button', { class: 'link danger', type: 'button', onclick: attempt(async () => { await api.unvote(id, r.plate); toast('Deine Stimme ist zurückgezogen'); await render(); }) }, 'Zurückziehen')
      : h('button', { class: 'link', type: 'button', onclick: attempt(async () => {
        await api.vote(id, r.plate, r.category === 'possible' ? 'home' : r.category);
        toast(`${r.plate} bestätigt`);
        await render();
      }) }, r.category === 'possible' ? 'Ist Heimat' : 'Bestätigen'));

  const groups = Object.entries(CATEGORIES).map(([key, { label }]) => {
    const rows = place.results.filter((r) => r.category === key);
    return rows.length > 0 && h('section', {}, h('h2', {}, swatch(key), label), h('ul', { class: 'items' }, rows.map(resultItem)));
  });

  const possible = place.results.filter((r) => r.category === 'possible');
  if (possible.length) {
    groups.push(h('section', {}, h('h2', {}, swatch('any'), POSSIBLE),
      h('p', { class: 'small', style: 'margin-bottom: 8px' }, 'Welches Kürzel vor Ort überwiegt, ist noch offen.'),
      h('ul', { class: 'items' }, possible.map(resultItem))));
  }

  const field = plateField();
  const addForm = form('Eintragen', [
    h('h2', {}, 'Kennzeichen eintragen'), field.el, choices('Wie oft sieht man es hier?', 'category', CATEGORIES),
  ], async (data) => {
    const code = field.read();
    await api.vote(id, code, data.get('category'));
    toast(`${code} für ${place.name} eingetragen`);
    await render();
  });

  const withData = place.districts.filter((d) => d.results.length);
  const without = place.districts.filter((d) => !d.results.length);
  return {
    title: place.name,
    selected: place.id,
    box: place.bbox,
    paint: [[], (await api.overview()).spots],
    nodes: [
      h('div', {},
        h('h1', {}, place.name),
        h('p', { class: 'sub' }, place.parent
          ? ['Ortsteil von ', h('a', { href: placeHref(place.parent.id) }, place.parent.name)]
          : place.context)),
      ...groups,
      !place.results.length && h('p', { class: 'sub' }, 'Hier hat noch niemand etwas eingetragen.'),
      addForm,
      withData.length > 0 && h('section', {}, h('h2', {}, 'Einträge in Ortsteilen'),
        h('ul', { class: 'items' }, withData.map((d) => h('li', {}, h('div', { class: 'grow' },
          h('a', { href: placeHref(d.id) }, d.name),
          h('div', { class: 'chips' }, d.results.map((r) => plateSign(r.plate)))))))),
      without.length > 0 && h('details', {}, h('summary', {}, plural(without.length, 'Ortsteil ohne Einträge', 'Ortsteile ohne Einträge')),
        h('ul', { class: 'items' }, without.map((d) => h('li', {}, h('a', { href: placeHref(d.id) }, d.name))))),
    ],
  };
}

async function plateView(code) {
  const plate = await api.plate(code);
  const districts = [...Map.groupBy(plate.presets, (p) => `${p.district}|${p.category}`).values()];
  const districtItem = (group) => h('li', {}, swatch(group[0].category === 'home' ? 'home' : 'any'),
    h('div', { class: 'grow' },
      group.length === 1 ? h('a', { class: 'name', href: placeHref(group[0].id) }, group[0].name) : h('span', { class: 'name' }, group[0].district),
      h('span', { class: 'small' }, group.length > 1 && `${group.length} Gemeinden, `,
        group[0].category === 'home' ? 'einziges Kürzel im Bezirk' : 'eines von mehreren Kürzeln')));
  return {
    title: plate.code,
    box: extent([...plate.areas, ...plate.presets], plate.spots),
    paint: [[...plate.presets, ...plate.areas], plate.spots],
    nodes: [
      h('div', { class: 'title' }, plateSign(plate.code, { big: true, link: false }),
        h('div', {}, h('h1', { style: 'font-size: 1.25rem' }, plate.name),
          h('p', { class: 'sub' }, [TYPES[plate.type], plate.state].filter(Boolean).join(', ')))),
      legend([...Object.entries(CATEGORIES).map(([k, c]) => [k, c.label]),
        ...(plate.presets.some((p) => p.category === 'possible') ? [['any', POSSIBLE]] : []), ['spot', 'Fester Standort']]),
      districts.length > 0 && h('section', {}, h('h2', {}, 'Zulassungsbezirk'),
        h('p', { class: 'small', style: 'margin-bottom: 8px' }, 'Vorgabe, bis jemand für den Ort abstimmt.'),
        h('ul', { class: 'items' }, districts.map(districtItem))),
      h('section', {}, h('h2', {}, 'Einträge der Community'),
        plate.areas.length
          ? h('ul', { class: 'items' }, plate.areas.map((a) => h('li', {}, swatch(a.category),
            h('div', { class: 'grow' },
              h('a', { class: 'name', href: placeHref(a.id) }, a.name),
              h('span', { class: 'small' }, a.viaDistricts ? 'Aus Ortsteilen: ' : `${a.context ? `${a.context}. ` : ''}`, voteText(a.votes))))))
          : h('p', { class: 'sub' }, 'Noch keine Orte eingetragen. Klick auf der Karte einen Ort an, um den ersten Eintrag zu machen.')),
      h('section', {}, h('h2', {}, 'Feste Standorte'),
        plate.spots.length
          ? h('ul', { class: 'items' }, plate.spots.map(spotItem))
          : h('p', { class: 'sub' }, 'Noch keine Standorte eingetragen.'),
        h('p', { class: 'row', style: 'margin-top: 12px' },
          h('a', { class: 'btn quiet', href: `#/punkt/${encodeURIComponent(plate.code)}` }, `Standort für ${plate.code} eintragen`))),
    ],
  };
}

let dropped = null;
let onDropped = () => {};

async function spotView(code = '') {
  dropped = null;
  const hint = h('p', { class: 'sub' }, 'Klick auf der Karte genau die Stelle an. Zoom vorher möglichst weit hinein.');
  onDropped = () => { hint.textContent = 'Stelle markiert. Ein weiterer Klick auf die Karte verschiebt sie.'; };
  const field = plateField(plateByCode.has(code) ? code : '');
  return {
    title: 'Standort eintragen',
    placing: true,
    paint: [[], (await api.overview()).spots],
    nodes: [
      h('div', {}, h('h1', {}, 'Standort eintragen'), hint),
      form('Standort speichern', [
        field.el,
        choices('Wie oft steht es hier?', 'frequency', FREQUENCIES),
        h('div', {}, h('label', { for: 'note' }, 'Notiz (freiwillig)'),
          h('textarea', { id: 'note', name: 'note', maxlength: 200, placeholder: 'z. B. Parkplatz hinter der Kaserne' }),
          h('p', { class: 'small', style: 'margin-top: 4px' }, 'Bitte nur das Kürzel nennen, nie ein vollständiges Kennzeichen.')),
      ], async (data) => {
        const plate = field.read();
        if (!dropped) throw new Error('Markiere zuerst die Stelle auf der Karte.');
        await api.addSpot({ plate, ...dropped, frequency: data.get('frequency'), note: data.get('note') });
        toast('Standort gespeichert');
        go(plateHref(plate));
      }, h('a', { class: 'btn quiet', href: '#/' }, 'Abbrechen')),
    ],
  };
}

/* ---------- Navigation: die Adresse bestimmt die Ansicht, damit Links teilbar sind ---------- */

const ROUTES = { '': startView, ort: placeView, kennzeichen: plateView, punkt: spotView };
let current = null;
let renderId = 0;

async function render() {
  const hash = location.hash;
  const [name = '', arg] = hash.replace(/^#\/?/, '').split('/');
  const mine = ++renderId;
  let page;
  try {
    page = await (ROUTES[name] ?? startView)(arg && decodeURIComponent(arg));
  } catch (err) {
    page = { title: 'Fehler', paint: [[], []], nodes: [h('h1', {}, 'Das ging nicht'), h('p', {}, err.message), h('a', { href: '#/' }, 'Zur Startseite')] };
  }
  if (mine !== renderId) return;
  const navigated = hash !== current;
  current = hash;
  document.title = page.title ? `${page.title} – Kennzeichensammler-Wiki` : 'Kennzeichensammler-Wiki';
  view.replaceChildren(...page.nodes.filter(Boolean));
  map.setPlacing(Boolean(page.placing));
  map.select(page.selected ?? null);
  map.paint(...page.paint);
  if (navigated) {
    view.scrollTop = 0;
    if (page.box && !clickedOnMap) map.showBox(page.box);
  }
  clickedOnMap = false;
}

let clickedOnMap = false;
const map = await createMap({
  onPlace: (id) => { if (placeHref(id) !== location.hash) { clickedOnMap = true; go(placeHref(id)); } },
  onSpot: (spot) => { if (plateHref(spot.plate) !== location.hash) { clickedOnMap = true; go(plateHref(spot.plate)); } },
  onDrop: (point) => { dropped = point; map.setDraft(point); onDropped(); },
});

const search = document.getElementById('search');
combobox(search, document.getElementById('search-results'), {
  find: async (q) => {
    const found = await api.search(q);
    return [...matchPlates(q, 4).map((plate) => ({ plate })), ...found.map((place) => ({ place }))];
  },
  option: ({ plate, place }) => (plate ? plateOption(plate)
    : [h('span', {}, place.name, h('small', {}, place.kind === 'district' ? `Ortsteil von ${place.context}` : place.context))]),
  pick: ({ plate, place }) => {
    search.value = '';
    search.blur();
    go(plate ? plateHref(plate.code) : placeHref(place.id));
  },
  empty: 'Nichts gefunden',
});

addEventListener('hashchange', render);
await render();
