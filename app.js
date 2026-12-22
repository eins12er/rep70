'use strict';

/* =========================================================================
   Rep 70 – Bestleistungen
   Prinzip: leichtes Gewicht, bis zu 70 Wiederholungen. Sind 70 erreicht,
   wird das Gewicht erhöht. Gespeichert werden nur Bestleistungen:
   pro Übung, Ort und Gewicht die meisten Wiederholungen mit Datum.
   ========================================================================= */

const STORAGE_KEY = 'trainings-logbuch-v1';
// Versionsnummer: bei jeder veröffentlichten Änderung erhöhen (auch CACHE in sw.js)
const APP_VERSION = '1.7.1';
const APP_DATE = '2026-12-22';
// Impressum (Offenlegung § 25 MedienG) – leere Felder werden nicht angezeigt
const IMPRESSUM = {
  name: 'Andreas Lorber',
  ort: '8402 Werndorf, Österreich',
  kontakt: 'eins12er@gmail.com',
};
const CATEGORIES = ['Unterkörper', 'Brust', 'Rücken', 'Schultern', 'Oberarme'];
// Früherer Bereich „Oberkörper“ wurde in Brust und Rücken aufgeteilt – Zuordnung nach Namen.
// Passt keine Regel, landet die Übung unter „Ohne Bereich“ und kann im Tab Übungen zugeordnet werden.
const SPLIT_OBERKOERPER = [
  [/lat|ruder|row|klimmz|pull|(^|[^d])r(ü|ue)cken|hyperext|kreuzh|t-bar|shrug/i, 'Rücken'], // „rücken“, aber nicht „drücken“
  [/bank|brust|butterfly|fliege|dips|liegest|chest|press|drück|drueck|cross|pec/i, 'Brust'],
];
const splitOberkoerper = name => (SPLIT_OBERKOERPER.find(([re]) => re.test(name)) || [, ''])[1];
const LOCATIONS = ['Feldbach', 'Lieboch']; // Standard-Orte; weitere können hinzugefügt werden (db.locations)
const NEW_LOCATION = '__new__';
// Feste Bereichs-Zuordnung nach Namen – gilt immer, auch für neu angelegte Varianten
const CATEGORY_RULES = [
  [/beinbeuger/i, 'Unterkörper'],
];
const DEFAULT_TARGET = 70;
const DEFAULT_EXERCISES = {
  'Unterkörper': ['Kniebeuge', 'Kreuzheben', 'Beinpresse', 'Ausfallschritte', 'Beinstrecker', 'Beinbeuger', 'Wadenheben', 'Hip Thrust'],
  'Brust': ['Bankdrücken', 'Schrägbankdrücken', 'Negativ-Bankdrücken', 'Butterfly', 'Fliegende', 'Kabelzug-Crossover', 'Dips', 'Brustpresse'],
  'Rücken': ['Klimmzüge', 'Latzug', 'Rudern', 'Rudern am Kabel', 'Langhantelrudern', 'Einarmiges Kurzhantelrudern', 'Hyperextensions', 'Pullover'],
  'Schultern': ['Schulterdrücken', 'Seitheben', 'Frontheben', 'Reverse Butterfly', 'Face Pulls', 'Arnold Press', 'Aufrechtes Rudern', 'Schulterheben (Shrugs)'],
  'Oberarme': ['Bizepscurls', 'Hammercurls', 'Konzentrationscurls', 'Trizepsdrücken am Kabel', 'French Press', 'Trizeps-Kickbacks'],
};

/* ---------- Datenhaltung ----------
   { version: 2,
     exercises: { 'Kniebeuge': 'Unterkörper', ... },
     records:   [{ id, exercise, location, weight, reps, date }],   // eine Zeile je Übung+Ort+Gewicht
     lastLocation, targetReps } */
function load() {
  const raw = localStorage.getItem(STORAGE_KEY);
  try {
    const data = migrate(raw ? JSON.parse(raw) : null);
    if (data) return data;
  } catch (e) {
    console.error('Laden fehlgeschlagen', e);
    // Rohdaten nicht verlieren: Sicherungskopie anlegen
    if (raw) localStorage.setItem(STORAGE_KEY + '-backup-' + Date.now(), raw);
  }
  return migrate({});
}
function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(db)); }

// Bringt ältere Datenstände (Trainingstage mit Sätzen) auf das Bestleistungs-Modell
function migrate(data) {
  if (!data || typeof data !== 'object') return null;
  const out = {
    version: 2,
    exercises: (data.exercises && typeof data.exercises === 'object') ? data.exercises : {},
    // Nur gültige Einträge übernehmen (schützt vor beschädigten Import-Dateien)
    records: (Array.isArray(data.records) ? data.records : [])
      .filter(r => r && typeof r.exercise === 'string' && r.exercise.trim() && typeof r.location === 'string'
        && Number(r.reps) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.date))
      .map(r => ({ ...r, id: r.id || uid(), weight: Number(r.weight) || 0, reps: Math.round(Number(r.reps)) })),
    bodyweight: (Array.isArray(data.bodyweight) ? data.bodyweight : [])
      .filter(e => e && Number(e.kg) > 0 && /^\d{4}-\d{2}-\d{2}$/.test(e.date))
      .map(e => ({ ...e, id: e.id || uid(), kg: Number(e.kg) })),
    targetWeight: data.targetWeight > 0 ? data.targetWeight : undefined,
    height: data.height >= 100 && data.height <= 250 ? Number(data.height) : undefined, // Körpergröße in cm
    locations: Array.isArray(data.locations) ? data.locations.filter(l => typeof l === 'string' && l.trim()) : [...LOCATIONS],
    lastLocation: data.lastLocation,
    lastExport: data.lastExport,
    lastExportCount: data.lastExportCount, // Zahl der Einträge bei der letzten Sicherung
    backupSnooze: data.backupSnooze,       // Erinnerung an die Sicherung ruht bis zu diesem Tag
    bestCategory: data.bestCategory || '',
    historyCategory: data.historyCategory || '',
    targetReps: data.targetReps || DEFAULT_TARGET,
  };
  if (Array.isArray(data.workouts)) {
    [...data.workouts].sort((a, b) => a.date.localeCompare(b.date)).forEach(w =>
      (w.entries || []).forEach(e => (e.sets || []).forEach(s => {
        if (!s.reps) return;
        applyRecord(out.records, e.exercise, w.location || LOCATIONS[0], s.weight || 0, s.reps, w.date);
      })));
  }
  // Orte aus vorhandenen Bestleistungen ergänzen, mindestens ein Ort
  out.records.forEach(r => { if (r.location && !out.locations.includes(r.location)) out.locations.push(r.location); });
  if (!out.locations.length) out.locations = [...LOCATIONS];
  // Alter Bereich „Oberkörper“ → Brust / Rücken (bzw. ohne Bereich, wenn unklar)
  Object.keys(out.exercises).forEach(n => {
    if (out.exercises[n] === 'Oberkörper') out.exercises[n] = splitOberkoerper(n);
  });
  if (!CATEGORIES.includes(out.bestCategory)) out.bestCategory = '';
  if (!CATEGORIES.includes(out.historyCategory)) out.historyCategory = '';
  // Feste Zuordnungen anwenden (z. B. alle Beinbeuger-Übungen → Unterkörper)
  const names = new Set([...Object.keys(out.exercises), ...out.records.map(r => r.exercise)]);
  names.forEach(n => {
    const rule = CATEGORY_RULES.find(([re]) => re.test(n));
    if (rule) out.exercises[n] = rule[1];
  });
  return out;
}

function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
const todayISO = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
};
const fmtDate = iso => new Date(iso + 'T00:00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtKg = w => w ? `${Number(w).toLocaleString('de-DE')} kg` : 'ohne Gewicht';
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
const target = () => db.targetReps || DEFAULT_TARGET;

/* Bestleistung eintragen. Jede Verbesserung bleibt als eigener Eintrag erhalten (Verlauf).
   Rückgabe: 'new' (neues Gewicht), 'better' (mehr Wdh.), { result: 'none', record } (keine Verbesserung) */
function applyRecord(records, exercise, location, weight, reps, date) {
  const best = records
    .filter(x => same(x.exercise, exercise) && x.location === location && x.weight === weight)
    .sort((a, b) => b.reps - a.reps)[0];
  if (best && reps <= best.reps) return { result: 'none', record: best };
  records.push({ id: uid(), exercise, location, weight, reps, date });
  return best ? 'better' : 'new';
}
// Vorherige Bestleistung beim selben Gewicht (für „+x Wdh.“ im Verlauf)
function previousRecord(r) {
  return db.records
    .filter(x => x !== r && same(x.exercise, r.exercise) && x.location === r.location && x.weight === r.weight && x.reps < r.reps)
    .sort((a, b) => b.reps - a.reps)[0] || null;
}
// Pro Gewicht nur die beste Leistung, höchstes Gewicht zuerst
function bestPerWeight(exercise, location) {
  const seen = new Set();
  return recordsFor(exercise, location).filter(r => !seen.has(r.weight) && seen.add(r.weight));
}

function recordsFor(exercise, location) {
  return db.records
    .filter(r => same(r.exercise, exercise) && (!location || r.location === location))
    .sort((a, b) => b.weight - a.weight || b.reps - a.reps);
}
// Aktueller Stand = höchstes Gewicht mit seiner besten Wiederholungszahl
const currentRecord = (exercise, location) => recordsFor(exercise, location)[0] || null;

function allExercises(location) {
  const byKey = new Map(); // klein geschrieben → Originalname (Groß/Klein egal)
  db.records.forEach(r => {
    if (location && r.location !== location) return;
    const k = r.exercise.toLowerCase();
    if (!byKey.has(k)) byKey.set(k, r.exercise);
  });
  return [...byKey.values()].sort((a, b) => a.localeCompare(b, 'de'));
}
function categoryOf(name) {
  const rule = CATEGORY_RULES.find(([re]) => re.test(name));
  if (rule) return rule[1];
  const stored = Object.keys(db.exercises).find(n => same(n, name));
  if (stored) return db.exercises[stored];
  return CATEGORIES.find(c => DEFAULT_EXERCISES[c].some(n => same(n, name))) || '';
}
function setCategory(name, cat) {
  Object.keys(db.exercises).forEach(n => { if (same(n, name)) delete db.exercises[n]; });
  db.exercises[name] = cat;
}
function suggestionsFor(cat) {
  const own = allExercises().filter(n => categoryOf(n) === cat);
  const defaults = (DEFAULT_EXERCISES[cat] || []).filter(n => !own.some(o => same(o, n)));
  return [...own, ...defaults].sort((a, b) => a.localeCompare(b, 'de'));
}
const catClass = c => 'cat-' + (c || '').toLowerCase().replace('ö', 'oe').replace('ä', 'ae').replace('ü', 'ue');
const badge = c => c ? `<span class="badge ${catClass(c)}">${c}</span>` : '';

let db = load();

/* ---------- Design: Farbwelt (Reiter Design) und hell/dunkel ---------- */
// Farben und Formen stehen in style.css unter [data-design="…"].
// bar = Farbe der Handy-Statusleiste (hell), sparks = Funkeln beim Start
const DESIGNS = [
  { id: 'glut', name: 'Glut', info: 'Orange, das Original', bar: '#ff5e3a', sparks: ['#ffd27a', '#ffffff', '#ffb02e', '#ff8a5c'] },
  { id: 'ozean', name: 'Ozean', info: 'Blau und Türkis, weich', bar: '#1768c9', sparks: ['#7cc9ff', '#ffffff', '#2dd4bf', '#4db5f5'] },
  { id: 'neon', name: 'Neon', info: 'Violett und Pink, leuchtend', bar: '#7c3aed', sparks: ['#d07bff', '#ffffff', '#ff5fc4', '#a97bff'] },
  { id: 'pink', name: 'Pink', info: 'Knallpink mit Glitzer', bar: '#d61a7c', sparks: ['#ff6cb8', '#ffffff', '#ffb0da', '#ffd9ec'] },
  { id: 'eisen', name: 'Eisen', info: 'Graphit und Gelb, kantig', bar: '#facc15', sparks: ['#facc15', '#ffffff', '#ffe066', '#c4c7cc'] },
  { id: 'papier', name: 'Papier', info: 'Wie ein Trainingsbuch', bar: '#9b2c2c', sparks: ['#d97766', '#f0c36a', '#e9978a', '#c9a45c'] },
  { id: 'siebziger', name: 'Siebziger', info: 'Braun, Orange und Senf', bar: '#b8470e', sparks: ['#e39a1c', '#f07a3a', '#5fc6bb', '#f8e8cb'] },
  { id: 'comic', name: 'Comic', info: 'Bunt mit dicken Umrissen', bar: '#d41c1c', sparks: ['#ffe04d', '#ffffff', '#ff5a5a', '#5a9bff'] },
  { id: 'edelgold', name: 'Edelgold', info: 'Schwarz und Gold, elegant', bar: '#14120e', sparks: ['#f6e2a0', '#ffffff', '#d4a73a', '#e6c062'] },
];
const rootEl = document.documentElement;
if (!DESIGNS.some(d => d.id === rootEl.dataset.design)) rootEl.dataset.design = DESIGNS[0].id;
const currentDesign = () => DESIGNS.find(d => d.id === rootEl.dataset.design);

const designGrid = document.getElementById('design-grid');
designGrid.innerHTML = DESIGNS.map(d => `
  <label class="design-opt">
    <input type="radio" name="design" value="${d.id}"${d.id === rootEl.dataset.design ? ' checked' : ''}>
    <div class="design-box">
      <div class="dp" data-design="${d.id}" aria-hidden="true">
        <div class="dp-logo">Rep <span class="logo-num">70</span></div>
        <div class="dp-card"><div class="dp-val">20 kg × 55</div><div class="dp-bar"><i></i></div><span class="dp-btn">Speichern</span></div>
      </div>
      <div class="design-info"><div class="design-name">${d.name}<span class="on">✓ aktiv</span></div><div class="muted">${d.info}</div></div>
    </div>
  </label>`).join('');

// Vorschauen und Statusleiste an die aktuelle Wahl anpassen
function syncDesign() {
  const t = rootEl.dataset.theme;
  designGrid.querySelectorAll('.dp').forEach(p => { p.dataset.theme = t; });
  document.querySelector('meta[name="theme-color"]').content =
    t === 'dark' ? getComputedStyle(rootEl).getPropertyValue('--card').trim() : currentDesign().bar;
}
designGrid.addEventListener('change', ev => {
  rootEl.dataset.design = ev.target.value;
  localStorage.setItem('trainings-design', ev.target.value);
  syncDesign();
});

const themeToggle = document.getElementById('theme-toggle');
themeToggle.checked = rootEl.dataset.theme === 'dark';
themeToggle.addEventListener('change', () => {
  const t = themeToggle.checked ? 'dark' : 'light';
  rootEl.dataset.theme = t;
  localStorage.setItem('trainings-theme', t);
  syncDesign();
});
syncDesign();

/* ---------- Navigation ---------- */
const $ = sel => document.querySelector(sel);
document.querySelectorAll('.tab').forEach(btn => btn.addEventListener('click', () => showView(btn.dataset.view)));
function showView(name) {
  document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
  window.scrollTo(0, 0);
  render();
}

/* ---------- Bestleistungen ---------- */
const locationInput = $('#location');
const locOptions = () => db.locations.map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l)}</option>`).join('');
// Alle Ort-Auswahlen neu befüllen (gewählte Werte bleiben erhalten)
function fillLocationSelects() {
  const cur = db.locations.includes(db.lastLocation) ? db.lastLocation : db.locations[0];
  locationInput.innerHTML = locOptions() + `<option value="${NEW_LOCATION}">＋ Neuer Ort …</option>`;
  locationInput.value = cur;
  document.querySelectorAll('.location-filter').forEach(sel => {
    const v = sel.value;
    sel.innerHTML = '<option value="">Alle Orte</option>' + locOptions();
    sel.value = db.locations.includes(v) ? v : '';
  });
}
// Neuen Ort anlegen; gibt den Namen zurück oder null
function addLocation(raw) {
  const name = (raw || '').trim().replace(/\s+/g, ' ');
  if (!name) return null;
  const existing = db.locations.find(l => same(l, name));
  if (existing) return existing;
  db.locations.push(name);
  return name;
}
fillLocationSelects();
locationInput.addEventListener('change', () => {
  if (locationInput.value === NEW_LOCATION) {
    const name = addLocation(prompt('Name des neuen Trainingsorts:'));
    if (name) db.lastLocation = name;
    save(); fillLocationSelects(); render();
    return;
  }
  db.lastLocation = locationInput.value; save(); render();
});

const targetInput = $('#target-reps');
targetInput.value = target();
targetInput.addEventListener('change', () => {
  const v = parseInt(targetInput.value, 10);
  db.targetReps = v > 0 ? v : DEFAULT_TARGET;
  targetInput.value = db.targetReps;
  save(); render();
});

document.querySelectorAll('.location-filter').forEach(sel => sel.addEventListener('change', render));

const categoryInput = $('#category-input');
categoryInput.innerHTML = CATEGORIES.map(c => `<option>${c}</option>`).join('');
categoryInput.addEventListener('change', fillDatalist);
$('#exercise-input').addEventListener('change', ev => {
  const cat = categoryOf(ev.target.value.trim());
  if (cat) categoryInput.value = cat;
});
function fillDatalist() {
  $('#exercise-list').innerHTML = suggestionsFor(categoryInput.value).map(n => `<option value="${escapeHtml(n)}">`).join('');
}

// Leeres Gewichtsfeld bei einer Übung, die sonst mit Gewicht läuft: nachfragen statt „ohne Gewicht“ speichern.
// Wer wirklich ohne Gewicht trainiert hat, trägt 0 ein. Rückgabe: true = Gewicht fehlt
function weightMissing(input, cur, feedback) {
  if (input.value.trim() !== '' || !cur || !(cur.weight > 0)) return false;
  feedback.className = 'feedback warn';
  feedback.textContent = `Nicht gespeichert: Bitte das Gewicht eintragen (zuletzt ${fmtKg(cur.weight)}). Ohne Gewicht trainiert? Dann 0 eingeben.`;
  input.focus();
  return true;
}

const addForm = $('#add-exercise-form');
const addFeedback = $('#add-feedback');
const clearAddFeedback = () => { addFeedback.className = 'feedback'; addFeedback.textContent = ''; };
addForm.addEventListener('input', clearAddFeedback);
$('#add-card').addEventListener('toggle', clearAddFeedback);
locationInput.addEventListener('change', clearAddFeedback); // Meldung gilt nur für den Ort, an dem sie entstand
addForm.date.value = todayISO();
addForm.addEventListener('submit', ev => {
  ev.preventDefault();
  const name = $('#exercise-input').value.trim();
  const reps = parseInt(addForm.reps.value, 10);
  if (!name || !(reps > 0)) return;
  const known = allExercises().find(x => same(x, name))
    || CATEGORIES.flatMap(c => DEFAULT_EXERCISES[c]).find(x => same(x, name));
  const exercise = known || name;
  if (weightMissing(addForm.weight, currentRecord(exercise, locationInput.value), addFeedback)) return;
  const weight = parseFloat(addForm.weight.value) || 0;
  const res = applyRecord(db.records, exercise, locationInput.value, weight, reps, addForm.date.value);
  if (res.result === 'none') { // Eingaben stehen lassen und sagen, warum nichts gespeichert wurde
    addFeedback.className = 'feedback warn';
    addFeedback.textContent = `Nicht gespeichert: ${exercise} gibt es hier schon, mit ${fmtKg(weight)} stehen ${res.record.reps} Wdh. (${fmtDate(res.record.date)}).`;
    return;
  }
  setCategory(exercise, categoryInput.value);
  save();
  addForm.reset();
  addForm.date.value = todayISO();
  $('#add-card').open = false;
  render();
});

// Motivationssprüche in 5-%-Schritten ab 50 % der Ziel-Wiederholungen ({ziel} = Ziel, z. B. 70)
const MOTIVATION = [
  '💪 50 % – die Hälfte ist geschafft, ab jetzt geht es Richtung Ziel!',      // 50 %
  '👊 55 % – mehr als die Hälfte liegt hinter dir. Weiter so!',               // 55 %
  '🌱 60 % – du wirst stärker, Training für Training!',                       // 60 %
  '🎯 65 % – rund zwei Drittel. Das Ziel rückt näher!',                       // 65 %
  '🔥 70 % – das Brennen heißt: es wirkt. Dranbleiben!',                      // 70 %
  '⭐ 75 % – drei Viertel geschafft, jetzt beginnt der Endspurt!',            // 75 %
  '⚡ 80 % – starke Leistung, jetzt nicht nachlassen!',                       // 80 %
  '🦾 85 % – jede weitere Wiederholung zählt doppelt!',                       // 85 %
  '🚀 90 % – die {ziel} ist zum Greifen nah!',                                // 90 %
  '🏁 95 % – nur noch ein Hauch. Beim nächsten Mal fällt die {ziel}!',        // 95 %
];
// Unter 50 %: ein Spruch fürs Aufbauen
const MOTIVATION_START = '🏋️ Jede Wiederholung zählt – Schritt für Schritt zur {ziel}!';
function motivationLevel(reps) {
  if (reps >= target()) return -1;
  const step = Math.floor(reps * 20 / target()) - 10; // 20 Stufen zu je 5 %, Stufe 0 = 50 %
  return step < 0 ? 'start' : step;
}
function motivation(reps) {
  const step = motivationLevel(reps);
  if (step === -1) return '';
  return (step === 'start' ? MOTIVATION_START : MOTIVATION[step]).replace('{ziel}', target());
}

// Bereichs-Auswahl: Alle | Unterkörper | Brust | Rücken | Schultern | Oberarme (mit Anzahl)
function renderCatChips(el, names, sel) {
  const count = c => c ? names.filter(n => categoryOf(n) === c).length : names.length;
  el.innerHTML = ['', ...CATEGORIES].map(c =>
    `<button type="button" class="range-btn${c ? ' ' + catClass(c) : ''}${c === sel ? ' active' : ''}" data-cat="${c}">` +
    `${c || 'Alle'} <span class="cnt">${count(c)}</span></button>`).join('');
}
$('#best-cats').addEventListener('click', ev => {
  const b = ev.target.closest('button[data-cat]');
  if (!b) return;
  db.bestCategory = b.dataset.cat;
  if (db.bestCategory) { categoryInput.value = db.bestCategory; fillDatalist(); }
  save(); render();
});
if (db.bestCategory) categoryInput.value = db.bestCategory;

function renderBest() {
  const location = locationInput.value;
  const list = $('#best-list');
  list.innerHTML = '';
  const allNames = allExercises(location);
  const sel = db.bestCategory || '';
  renderCatChips($('#best-cats'), allNames, sel);
  const names = sel ? allNames.filter(n => categoryOf(n) === sel) : allNames;
  const empty = $('#empty-best');
  empty.style.display = names.length ? 'none' : '';
  empty.textContent = allNames.length && sel
    ? `Noch keine Übungen im Bereich ${sel} an diesem Ort. Lege oben eine an.`
    : 'Noch keine Bestleistungen an diesem Ort. Lege oben eine Übung an.';
  const tpl = $('#card-template');

  [...CATEGORIES, ''].forEach(cat => {
    const group = names.filter(n => (categoryOf(n) || '') === cat);
    if (!group.length) return;
    const h = document.createElement('h3');
    h.className = 'group-title';
    h.textContent = cat || 'Ohne Bereich – im Tab Übungen zuordnen';
    list.appendChild(h);

    group.forEach(name => {
      const cur = currentRecord(name, location);
      const node = tpl.content.firstElementChild.cloneNode(true);
      node.dataset.exercise = name;
      node.querySelector('.entry-name').textContent = name;
      const b = node.querySelector('.badge');
      if (cat) { b.textContent = cat; b.classList.add(catClass(cat)); } else b.remove();

      const done = cur.reps >= target();
      node.querySelector('.current-value').innerHTML = `<strong>${fmtKg(cur.weight)}</strong> × <strong>${cur.reps}</strong> Wdh.`;
      node.querySelector('.current-date').textContent = `Bestleistung vom ${fmtDate(cur.date)}`;
      const bar = node.querySelector('.progress-bar');
      bar.style.width = Math.min(100, cur.reps / target() * 100) + '%';
      if (done) node.classList.add('done');
      const hint = node.querySelector('.hint');
      hint.textContent = done
        ? `✓ ${target()} Wiederholungen erreicht – Gewicht erhöhen!`
        : `Noch ${target() - cur.reps} Wdh. bis ${target()}.`;
      const quote = done ? '' : motivation(cur.reps);
      if (quote) {
        const m = document.createElement('span');
        m.className = 'motivation lvl-' + motivationLevel(cur.reps);
        m.textContent = quote;
        hint.append(' ', m);
      }

      const form = node.querySelector('.add-set');
      form.weight.value = done ? '' : (cur.weight || '');
      form.date.value = todayISO();
      if (done) form.weight.placeholder = `> ${cur.weight}`;
      const feedback = node.querySelector('.feedback');
      form.addEventListener('input', () => { feedback.className = 'feedback'; feedback.textContent = ''; });
      form.addEventListener('submit', ev => {
        ev.preventDefault();
        const reps = parseInt(form.reps.value, 10);
        const weight = parseFloat(form.weight.value) || 0;
        if (!(reps > 0) || weightMissing(form.weight, cur, feedback)) return;
        const res = applyRecord(db.records, name, location, weight, reps, form.date.value);
        if (res.result === 'none') {
          feedback.className = 'feedback warn';
          feedback.textContent = `Keine neue Bestleistung – mit ${fmtKg(weight)} stehen schon ${res.record.reps} Wdh. (${fmtDate(res.record.date)}).`;
          return;
        }
        save(); render();
      });

      const earlier = bestPerWeight(name, location).slice(1);
      const e = node.querySelector('.earlier');
      if (earlier.length) e.textContent = 'Frühere Gewichte: ' + earlier.map(r => `${fmtKg(r.weight)} × ${r.reps} (${fmtDate(r.date)})`).join(' · ');
      else e.remove();

      list.appendChild(node);
    });
  });
  fillDatalist();
}

/* ---------- Verlauf: alle Bestleistungen nach Datum ---------- */
const historyExercise = $('#history-exercise');
historyExercise.addEventListener('change', renderHistory);
$('#history-cats').addEventListener('click', ev => {
  const b = ev.target.closest('button[data-cat]');
  if (!b) return;
  db.historyCategory = b.dataset.cat;
  save(); renderHistory();
});
const catRank = n => { const i = CATEGORIES.indexOf(categoryOf(n)); return i < 0 ? CATEGORIES.length : i; };

function renderHistory() {
  const loc = $('#history-location').value;
  const sel = db.historyCategory || '';
  // Bereichs-Auswahl: Anzahl der Übungen mit Bestleistungen (am gewählten Ort)
  const recNames = [...new Set(db.records.filter(r => !loc || r.location === loc).map(r => r.exercise))];
  renderCatChips($('#history-cats'), recNames, sel);
  // Übungsauswahl nach Bereich gruppiert (nur gewählter Bereich); Auswahl bleibt erhalten
  const names = allExercises(loc).filter(n => !sel || categoryOf(n) === sel);
  const chosen = historyExercise.value;
  historyExercise.innerHTML = `<option value="">Alle Übungen${sel ? ' – ' + sel : ''}</option>` + [...CATEGORIES, ''].filter(c => !sel || c === sel).map(cat => {
    const list = names.filter(n => (categoryOf(n) || '') === cat);
    return list.length ? `<optgroup label="${cat || 'Ohne Bereich'}">${list.map(n => `<option>${escapeHtml(n)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  historyExercise.value = names.includes(chosen) ? chosen : '';
  const ex = historyExercise.value;

  const list = db.records
    .filter(r => (!loc || r.location === loc) && (!sel || categoryOf(r.exercise) === sel) && (!ex || same(r.exercise, ex)))
    .sort((a, b) => b.date.localeCompare(a.date) || catRank(a.exercise) - catRank(b.exercise) || a.exercise.localeCompare(b.exercise, 'de'));
  const empty = $('#empty-history');
  empty.style.display = list.length ? 'none' : '';
  empty.textContent = db.records.length
    ? 'Keine Bestleistungen für diese Auswahl.'
    : 'Noch keine Bestleistungen gespeichert.';
  // nach Datum gruppieren
  const byDate = new Map();
  list.forEach(r => { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); });
  $('#history').innerHTML = [...byDate].map(([date, recs]) => `
    <article class="card">
      <h2>${fmtDate(date)}</h2>
      <ul class="summary-list">${recs.map(r => `
        <li class="h-row"><span class="h-name">${escapeHtml(r.exercise)}</span>
            <span class="h-meta">${badge(categoryOf(r.exercise))}<span class="location">📍 ${escapeHtml(r.location)}</span></span>
            <span class="h-val">${fmtKg(r.weight)} × ${r.reps} Wdh.</span><span class="h-tag">${progressTag(r)}</span></li>`).join('')}
      </ul>
    </article>`).join('');
}

// Kennzeichnung im Verlauf: Steigerung gegenüber der vorherigen Bestleistung oder neues Gewicht
function progressTag(r) {
  const prev = previousRecord(r);
  if (prev) return `<span class="cmp up">▲ +${r.reps - prev.reps}</span>`;
  const lighter = db.records.some(x => same(x.exercise, r.exercise) && x.location === r.location && x.weight < r.weight);
  return lighter ? '<span class="cmp up">neues Gewicht</span>' : '<span class="cmp same">erster Eintrag</span>';
}

/* ---------- Übungen: alle Stufen je Ort, bearbeiten/löschen ---------- */
const exerciseSelect = $('#exercise-select');
const exerciseCategory = $('#exercise-category');
exerciseCategory.innerHTML = '<option value="" disabled>– Bereich wählen –</option>' + CATEGORIES.map(c => `<option>${c}</option>`).join('');
exerciseSelect.addEventListener('change', renderExerciseDetail);
exerciseCategory.addEventListener('change', () => {
  if (!exerciseSelect.value) return;
  setCategory(exerciseSelect.value, exerciseCategory.value);
  save(); renderExercises();
});

// Übung umbenennen: alle Bestleistungen (alle Orte) wandern mit.
// Gibt es den neuen Namen schon, werden beide Übungen nach Rückfrage zusammengeführt.
$('#exercise-rename').addEventListener('click', () => {
  const old = exerciseSelect.value;
  if (!old) return;
  const name = (prompt(`Neuer Name für „${old}“:`, old) || '').trim().replace(/\s+/g, ' ');
  if (!name || name === old) return;
  const other = allExercises().find(n => same(n, name) && !same(n, old));
  if (other && !confirm(`„${other}“ gibt es schon. Beide Übungen zusammenführen? Alle Bestleistungen stehen dann unter „${other}“.`)) return;
  const newName = other || name;
  const cat = other ? categoryOf(other) : categoryOf(old);
  db.records.forEach(r => { if (same(r.exercise, old)) r.exercise = newName; });
  Object.keys(db.exercises).forEach(n => { if (same(n, old)) delete db.exercises[n]; });
  setCategory(newName, cat);
  save();
  renderExercises();
  exerciseSelect.value = allExercises().find(n => same(n, newName)) || '';
  renderExerciseDetail();
});

function renderExercises() {
  const names = allExercises();
  const current = exerciseSelect.value;
  exerciseSelect.innerHTML = names.length
    ? [...CATEGORIES, ''].map(cat => {
        const list = names.filter(n => (categoryOf(n) || '') === cat);
        return list.length ? `<optgroup label="${cat || 'Ohne Bereich'}">${list.map(n => `<option>${escapeHtml(n)}</option>`).join('')}</optgroup>` : '';
      }).join('')
    : '<option value="">– noch keine Übungen –</option>';
  if (names.includes(current)) exerciseSelect.value = current;
  renderExerciseDetail();
}

function renderExerciseDetail() {
  const name = exerciseSelect.value;
  const out = $('#exercise-detail');
  exerciseCategory.disabled = !name;
  $('#exercise-rename').disabled = !name;
  if (!name) { out.innerHTML = ''; return; }
  exerciseCategory.value = categoryOf(name) || '';

  out.innerHTML = db.locations.map(loc => {
    const recs = recordsFor(name, loc);
    if (!recs.length) return `<div class="card"><h2>📍 ${escapeHtml(loc)}</h2><p class="muted">Hier noch nicht trainiert.</p></div>`;
    const best = new Set(bestPerWeight(name, loc));
    return `
      <div class="card">
        <h2>📍 ${escapeHtml(loc)}</h2>
        <table class="sets">
          <thead><tr><th>Gewicht</th><th>Wdh.</th><th>Datum</th><th></th></tr></thead>
          <tbody>${recs.map(r => `
            <tr class="${r.reps >= target() ? 'done-row' : ''} ${best.has(r) ? '' : 'older-row'}">
              <td>${fmtKg(r.weight)}</td><td>${r.reps}${r.reps >= target() ? ' ✓' : ''}</td><td>${fmtDate(r.date)}</td>
              <td><button class="icon-btn danger" data-del="${r.id}" title="Eintrag löschen">✕</button></td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  }).join('');

  out.querySelectorAll('[data-del]').forEach(btn => btn.addEventListener('click', () => {
    const r = db.records.find(x => x.id === btn.dataset.del);
    if (!r || !confirm(`Eintrag ${fmtKg(r.weight)} × ${r.reps} (${fmtDate(r.date)}, ${r.location}) löschen?`)) return;
    db.records = db.records.filter(x => x !== r);
    save(); renderExercises();
  }));
}


/* ---------- Körpergewicht: Eingabe, Kennzahlen, Verlaufsdiagramm, Liste ---------- */
const bwForm = $('#bw-form');
bwForm.date.value = todayISO();
let bwRange = 0; // Tage, 0 = alles
const fmtW = v => v.toLocaleString('de-DE', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtDiff = d => (d > 0 ? '+' : d < 0 ? '−' : '±') + fmtW(Math.abs(d)) + ' kg';
const bwSorted = () => [...db.bodyweight].sort((a, b) => a.date.localeCompare(b.date));

bwForm.addEventListener('submit', ev => {
  ev.preventDefault();
  const kg = Math.round(parseFloat(bwForm.kg.value) * 10) / 10;
  const date = bwForm.date.value;
  if (!(kg > 0) || !date) return;
  // pro Tag ein Eintrag – ein zweiter Eintrag am selben Tag ersetzt den ersten
  const existing = db.bodyweight.find(e => e.date === date);
  if (existing) existing.kg = kg; else db.bodyweight.push({ id: uid(), date, kg });
  save();
  const fb = $('#bw-feedback');
  fb.className = 'feedback ok';
  fb.textContent = existing ? `Eintrag vom ${fmtDate(date)} aktualisiert.` : `${fmtW(kg)} kg gespeichert.`;
  bwForm.kg.value = '';
  renderBodyweight();
});

const bwRangeBtns = document.querySelectorAll('#bw-range .range-btn');
bwRangeBtns.forEach(b => b.addEventListener('click', () => {
  bwRange = +b.dataset.range;
  bwRangeBtns.forEach(x => x.classList.toggle('active', x === b));
  renderBodyweight();
}));

// Zielgewicht
$('#bw-goal-form').addEventListener('submit', ev => {
  ev.preventDefault();
  const v = Math.round(parseFloat(ev.target.goal.value) * 10) / 10;
  const fb = $('#bw-goal-feedback');
  if (!(v > 0)) { fb.className = 'feedback warn'; fb.textContent = 'Bitte ein Zielgewicht in kg eingeben.'; return; }
  db.targetWeight = v;
  save();
  fb.className = 'feedback ok'; fb.textContent = `Ziel ${fmtW(v)} kg gespeichert.`;
  renderBodyweight();
});
$('#bw-goal-clear').addEventListener('click', () => {
  delete db.targetWeight;
  save();
  const fb = $('#bw-goal-feedback');
  fb.className = 'feedback'; fb.textContent = 'Ziel entfernt.';
  renderBodyweight();
});
// Körpergröße (für den BMI)
$('#bw-height-form').addEventListener('submit', ev => {
  ev.preventDefault();
  const v = parseFloat(ev.target.height.value);
  const fb = $('#bw-height-feedback');
  if (!(v >= 100 && v <= 250)) { fb.className = 'feedback warn'; fb.textContent = 'Bitte die Größe in cm eingeben, z. B. 180.'; return; }
  db.height = v;
  save();
  fb.className = 'feedback ok'; fb.textContent = `Größe ${v.toLocaleString('de-DE')} cm gespeichert.`;
  renderBodyweight();
});
// Kennzahl BMI = kg / m², Einteilung für Erwachsene nach WHO
function bmiTile(cur) {
  if (!db.height) return '<div class="stat"><div class="label">BMI</div><div class="value">–</div><div class="sub">Körpergröße eintragen</div></div>';
  const bmi = Math.round(cur.kg / (db.height / 100) ** 2 * 10) / 10; // Einteilung passend zum angezeigten Wert
  const level = bmi < 18.5 ? 'Untergewicht' : bmi < 25 ? 'Normalgewicht' : bmi < 30 ? 'Übergewicht' : 'Adipositas';
  return `<div class="stat"><div class="label">BMI</div><div class="value">${fmtW(bmi)}</div><div class="sub">${level}</div></div>`;
}
// Kennzahl „Bis zum Ziel“ – erkennt selbst, ob ab- oder zugenommen werden soll
function goalTile(cur) {
  const g = db.targetWeight;
  if (!g) return '';
  const rest = g - cur.kg;
  const reached = Math.abs(rest) < 0.05;
  const start = bwSorted()[0];
  const wantDown = g < start.kg;
  const done = reached || (wantDown ? cur.kg <= g : cur.kg >= g);
  const value = done ? '✓ erreicht' : fmtDiff(rest);
  return `<div class="stat goal${done ? ' reached' : ''}"><div class="label">Bis zum Ziel</div><div class="value">${value}</div><div class="sub">Ziel ${fmtW(g)} kg</div></div>`;
}

function bwInRange() {
  const all = bwSorted();
  if (!bwRange || !all.length) return all;
  const last = new Date(all[all.length - 1].date + 'T00:00:00');
  const from = new Date(last); from.setDate(from.getDate() - bwRange);
  const fromIso = new Date(from.getTime() - from.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return all.filter(e => e.date >= fromIso);
}

function renderBodyweight() {
  const all = bwSorted();
  const list = bwInRange();

  // Kennzahlen
  const stats = $('#bw-stats');
  if (!all.length) stats.innerHTML = '';
  else {
    const cur = all[all.length - 1], first = list[0];
    const min = Math.min(...list.map(e => e.kg)), max = Math.max(...list.map(e => e.kg));
    const d = cur.kg - first.kg;
    stats.innerHTML = `
      <div class="stat"><div class="label">Aktuell</div><div class="value">${fmtW(cur.kg)} kg</div><div class="sub">${fmtDate(cur.date)}</div></div>
      <div class="stat"><div class="label">Veränderung im Zeitraum</div><div class="value">${list.length > 1 ? fmtDiff(d) : '–'}</div><div class="sub">seit ${fmtDate(first.date)}</div></div>
      <div class="stat"><div class="label">Spanne im Zeitraum</div><div class="value">${fmtW(min)}–${fmtW(max)}</div><div class="sub">kg, ${list.length} Einträge</div></div>
      ${bmiTile(cur)}
      ${goalTile(cur)}`;
  }
  const goalInput = $('#bw-goal-form').goal;
  if (document.activeElement !== goalInput) goalInput.value = db.targetWeight ?? '';
  $('#bw-goal-clear').style.display = db.targetWeight ? '' : 'none';
  const heightInput = $('#bw-height-form').height;
  if (document.activeElement !== heightInput) heightInput.value = db.height ?? '';
  $('#bmi-note').hidden = !(all.length && db.height);

  drawBwChart(list);

  // Liste (neueste zuerst) mit Veränderung zum vorherigen Eintrag
  const tbody = $('#bw-table tbody');
  tbody.innerHTML = '';
  $('#bw-empty').style.display = all.length ? 'none' : '';
  $('#bw-table').style.display = all.length ? '' : 'none';
  [...all].reverse().forEach((e, i, arr) => {
    const prev = arr[i + 1];
    const tr = document.createElement('tr');
    const diff = prev ? e.kg - prev.kg : null;
    const cls = diff == null ? '' : diff < 0 ? 'bw-down' : diff > 0 ? 'bw-up' : '';
    tr.innerHTML = `<td>${fmtDate(e.date)}</td><td><strong>${fmtW(e.kg)} kg</strong></td>
      <td class="${cls}">${diff == null ? '–' : fmtDiff(diff)}</td>
      <td><button class="icon-btn danger" title="Eintrag löschen">✕</button></td>`;
    tr.querySelector('button').addEventListener('click', () => {
      if (!confirm(`Eintrag ${fmtW(e.kg)} kg vom ${fmtDate(e.date)} löschen?`)) return;
      db.bodyweight = db.bodyweight.filter(x => x !== e);
      save(); renderBodyweight();
    });
    tbody.appendChild(tr);
  });
}

// Liniendiagramm als SVG – ohne externe Bibliothek, funktioniert offline
function drawBwChart(list) {
  const box = $('#bw-chart');
  const tip = $('#bw-tip');
  tip.hidden = true;
  if (list.length < 2) {
    box.innerHTML = `<p class="empty">${list.length ? 'Ab zwei Einträgen erscheint hier der Verlauf.' : 'Trage dein Körpergewicht ein – hier erscheint dann der Verlauf.'}</p>`;
    return;
  }
  const W = Math.max(300, box.clientWidth || 600), H = 260;
  const m = { t: 16, r: 56, b: 30, l: 44 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const t = e => new Date(e.date + 'T00:00:00').getTime();
  const t0 = t(list[0]), t1 = t(list[list.length - 1]);
  const goal = db.targetWeight;
  // Zielgewicht gehört mit in den sichtbaren Bereich
  const vals = list.map(e => e.kg).concat(goal ? [goal] : []);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  // „schöne“ Achsenschritte, mindestens 2 kg Spanne
  const span = Math.max(2, hi - lo);
  const step = [0.5, 1, 2, 5, 10, 20].find(s => span / s <= 5) || 50;
  lo = Math.floor((lo - span * 0.1) / step) * step;
  hi = Math.ceil((hi + span * 0.1) / step) * step;
  const x = e => m.l + (t1 === t0 ? iw / 2 : (t(e) - t0) / (t1 - t0) * iw);
  const y = v => m.t + (1 - (v - lo) / (hi - lo)) * ih;
  const axisNum = v => (Number.isInteger(v) ? v : v.toFixed(1)).toString().replace('.', ',');

  let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Verlauf des Körpergewichts">`;
  for (let v = lo; v <= hi + 1e-9; v += step) {
    svg += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
    svg += `<text class="axis" x="${m.l - 8}" y="${y(v) + 4}" text-anchor="end">${axisNum(Math.round(v * 10) / 10)}</text>`;
  }
  // X-Achse: Datumsmarken gleichmäßig über die Zeit verteilt (überlappen nicht)
  // bei kurzen Zeiträumen höchstens eine Marke pro Tag, nie dasselbe Datum doppelt
  const days = Math.round((t1 - t0) / 86400000);
  const ticks = Math.max(2, Math.min(5, Math.floor(iw / 90), days + 1));
  const seen = new Set();
  for (let i = 0; i < ticks; i++) {
    const d = new Date(t0 + (t1 - t0) * i / (ticks - 1));
    d.setHours(0, 0, 0, 0);
    const label = d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' });
    if (seen.has(label)) continue;
    seen.add(label);
    const px = m.l + (t1 === t0 ? iw / 2 : (d.getTime() - t0) / (t1 - t0) * iw);
    svg += `<text class="axis" x="${px}" y="${H - 8}" text-anchor="middle">${label}</text>`;
  }
  // Ziellinie: gestrichelt über die ganze Breite, Beschriftung links oben an der Linie
  if (goal) {
    svg += `<line class="goal-line" x1="${m.l}" x2="${W - m.r}" y1="${y(goal)}" y2="${y(goal)}"/>`;
    const below = y(goal) - m.t < 18; // ganz oben → Beschriftung unter die Linie
    svg += `<text class="goal-label" x="${m.l + 6}" y="${y(goal) + (below ? 15 : -6)}">Ziel ${fmtW(goal)} kg</text>`;
  }
  const pts = list.map(e => `${x(e).toFixed(1)},${y(e.kg).toFixed(1)}`).join(' ');
  svg += `<polyline class="line" points="${pts}"/>`;
  if (list.length <= 60) list.forEach(e => { svg += `<circle class="dot" cx="${x(e)}" cy="${y(e.kg)}" r="4"/>`; });
  const last = list[list.length - 1];
  svg += `<circle class="dot" cx="${x(last)}" cy="${y(last.kg)}" r="5"/>`;
  svg += `<text class="end-label" x="${x(last) + 9}" y="${y(last.kg) + 4}">${fmtW(last.kg)}</text>`;
  svg += `<line class="cross" id="bw-cross" x1="0" x2="0" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>`;
  svg += `<circle class="dot hover" id="bw-hover" r="6" visibility="hidden"/>`;
  svg += `<rect class="hit" x="${m.l}" y="${m.t}" width="${iw}" height="${ih}" tabindex="0"/>`;
  svg += `</svg>`;
  box.innerHTML = svg;

  // Fadenkreuz + Tooltip: rastet auf den nächsten Eintrag ein
  const el = box.querySelector('svg'), hit = el.querySelector('.hit');
  const cross = el.querySelector('#bw-cross'), hov = el.querySelector('#bw-hover');
  let idx = list.length - 1;
  const show = i => {
    idx = Math.max(0, Math.min(list.length - 1, i));
    const e = list[idx], px = x(e), py = y(e.kg);
    cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.setAttribute('visibility', 'visible');
    hov.setAttribute('cx', px); hov.setAttribute('cy', py); hov.setAttribute('visibility', 'visible');
    const prev = list[idx - 1];
    tip.innerHTML = '';
    const v = document.createElement('strong'); v.textContent = fmtW(e.kg) + ' kg';
    const d = document.createElement('span'); d.textContent = fmtDate(e.date) + (prev ? ' · ' + fmtDiff(e.kg - prev.kg) : '');
    tip.append(v, d);
    tip.hidden = false;
    // Tooltip seitlich neben den Punkt (rechte Hälfte → links davon), damit Punkt und Wert frei bleiben
    const rw = el.getBoundingClientRect().width, scale = rw / W;
    const tw = tip.offsetWidth, th = tip.offsetHeight, gap = 14, pad = 16;
    const sx = px * scale, sy = py * scale;
    let left = sx > rw / 2 ? sx - tw - gap : sx + gap;
    left = Math.min(Math.max(0, left), rw - tw);
    const top = Math.min(Math.max(0, sy - th / 2), H * scale - th);
    tip.style.left = left + pad + 'px';
    tip.style.top = top + pad + 'px';
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); hov.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  hit.addEventListener('pointermove', ev => {
    const r = el.getBoundingClientRect();
    const px = (ev.clientX - r.left) * W / r.width;
    let best = 0, bd = Infinity;
    list.forEach((e, i) => { const dd = Math.abs(x(e) - px); if (dd < bd) { bd = dd; best = i; } });
    show(best);
  });
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('focus', () => show(idx));
  hit.addEventListener('blur', hide);
  hit.addEventListener('keydown', ev => {
    if (ev.key === 'ArrowLeft') { show(idx - 1); ev.preventDefault(); }
    if (ev.key === 'ArrowRight') { show(idx + 1); ev.preventDefault(); }
  });
}
let bwResizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(bwResizeTimer);
  bwResizeTimer = setTimeout(() => {
    if (document.querySelector('.tab.active').dataset.view === 'gewicht') drawBwChart(bwInRange());
  }, 150);
});

/* ---------- Daten ---------- */
function exportData() {
  // vor dem Schreiben setzen, damit die Angaben auch in der Sicherungsdatei stehen
  db.lastExport = todayISO();
  db.lastExportCount = entryCount();
  delete db.backupSnooze;
  save();
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `rep70-sicherung-${todayISO()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  render();
}
$('#export-btn').addEventListener('click', exportData);

/* ---------- Schutz der Daten ---------- */
const BACKUP_DAYS = 30;       // so alt darf die letzte Sicherung sein
const BACKUP_SNOOZE_DAYS = 7; // „Später“ verschiebt die Erinnerung
const BACKUP_MIN_ENTRIES = 5; // ohne bisherige Sicherung erst ab so vielen Einträgen erinnern
function entryCount() { return db.records.length + db.bodyweight.length; }
const daysSince = iso => Math.round((new Date(todayISO() + 'T00:00:00') - new Date(iso + 'T00:00:00')) / 86400000);
function backupReminder() {
  const n = entryCount();
  if (!n || (db.backupSnooze && todayISO() < db.backupSnooze)) return '';
  if (!db.lastExport) return n >= BACKUP_MIN_ENTRIES ? 'Deine Einträge gibt es bisher nur auf diesem Gerät.' : '';
  const days = daysSince(db.lastExport);
  // nur erinnern, wenn seither etwas dazugekommen (oder weggefallen) ist
  return days >= BACKUP_DAYS && n !== db.lastExportCount ? `Die letzte ist ${days} Tage alt, seither hat sich etwas geändert.` : '';
}
function renderBackupNotice(view) {
  const text = view === 'best' ? backupReminder() : '';
  $('#backup-notice').hidden = !text;
  $('#backup-text').textContent = text;
}
$('#backup-now').addEventListener('click', exportData);
$('#backup-later').addEventListener('click', () => {
  const d = new Date();
  d.setDate(d.getDate() + BACKUP_SNOOZE_DAYS);
  db.backupSnooze = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  save(); render();
});
// Browser bitten, die Daten auch bei vollem Gerätespeicher zu behalten
async function protectStorage() {
  if (!navigator.storage?.persist) return;
  try {
    const kept = await navigator.storage.persisted() || (entryCount() > 0 && await navigator.storage.persist());
    $('#persist-info').textContent = kept
      ? '🔒 Dauerhafter Speicher ist aktiv: Der Browser löscht deine Daten nicht von selbst.'
      : 'Dauerhafter Speicher ist noch nicht aktiv. Installiere Rep 70 als App und sichere deine Daten regelmäßig.';
  } catch (e) { /* nicht unterstützt: Erinnerung an die Sicherung genügt */ }
}

$('#import-file').addEventListener('change', async ev => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try {
    const data = migrate(JSON.parse(await file.text()));
    if (!data) throw new Error('Ungültiges Format');
    if (!confirm(`${data.records.length} Bestleistungen importieren? Die aktuellen Daten werden ersetzt.`)) return;
    // Vorherigen Stand aufheben (eine Kopie), falls der Import ein Versehen war
    localStorage.setItem(STORAGE_KEY + '-vor-import', JSON.stringify(db));
    db = data;
    save(); render();
    alert('Import erfolgreich.');
  } catch (e) {
    alert('Import fehlgeschlagen: ' + e.message);
  }
});

/* ---------- Orte verwalten ---------- */
$('#loc-form').addEventListener('submit', ev => {
  ev.preventDefault();
  const input = ev.target.name;
  const before = db.locations.length;
  const name = addLocation(input.value);
  if (!name) return;
  $('#loc-feedback').textContent = db.locations.length > before ? `„${name}“ hinzugefügt.` : `„${name}“ gibt es schon.`;
  input.value = '';
  save(); fillLocationSelects(); renderData();
});
$('#loc-list').addEventListener('click', ev => {
  const btn = ev.target.closest('button[data-loc]');
  if (!btn) return;
  const loc = btn.dataset.loc;
  if (btn.dataset.act === 'rename') {
    const name = (prompt(`Neuer Name für „${loc}“:`, loc) || '').trim().replace(/\s+/g, ' ');
    if (!name || name === loc) return;
    if (db.locations.some(l => l !== loc && same(l, name))) { alert(`„${name}“ gibt es schon.`); return; }
    db.locations = db.locations.map(l => l === loc ? name : l);
    db.records.forEach(r => { if (r.location === loc) r.location = name; });
    if (db.lastLocation === loc) db.lastLocation = name;
  } else {
    if (db.locations.length <= 1) return;
    const n = db.records.filter(r => r.location === loc).length;
    const msg = n
      ? `Ort „${loc}“ löschen?

Dabei werden auch alle ${n} Bestleistung${n === 1 ? '' : 'en'} an diesem Ort gelöscht. Das lässt sich nicht rückgängig machen – exportiere vorher eine Sicherung, wenn du sie behalten willst.`
      : `Ort „${loc}“ löschen?`;
    if (!confirm(msg)) return;
    // Sicherheitskopie des Stands vor dem Löschen (eine, wird jeweils überschrieben)
    if (n) localStorage.setItem(STORAGE_KEY + '-vor-ort-loeschen', JSON.stringify(db));
    db.records = db.records.filter(r => r.location !== loc);
    db.locations = db.locations.filter(l => l !== loc);
    $('#loc-feedback').textContent = `„${loc}“ gelöscht${n ? ` (mit ${n} Bestleistung${n === 1 ? '' : 'en'})` : ''}.`;
    if (db.lastLocation === loc) db.lastLocation = db.locations[0];
  }
  save(); fillLocationSelects(); renderData();
});

function renderData() {
  $('#loc-list').innerHTML = db.locations.map(l => {
    const n = db.records.filter(r => r.location === l).length;
    const canDel = db.locations.length > 1; // mindestens ein Ort bleibt
    return `<li><span>📍 ${escapeHtml(l)} <span class="muted">· ${n} Bestleistung${n === 1 ? '' : 'en'}</span></span>
      <span><button class="icon-btn" data-loc="${escapeHtml(l)}" data-act="rename" title="Umbenennen">✎</button>
      ${canDel ? `<button class="icon-btn danger" data-loc="${escapeHtml(l)}" data-act="del" title="Ort löschen">✕</button>` : ''}</span></li>`;
  }).join('');
  $('#data-info').textContent = `Gespeichert: ${allExercises().length} Übungen, ${db.records.length} Bestleistungen, ${db.bodyweight.length} Gewichtseinträge. `
    + (db.lastExport ? `Letzte Sicherung: ${fmtDate(db.lastExport)}.` : 'Noch keine Sicherung exportiert.');
}

/* ---------- Hilfen ---------- */
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let shownToday = todayISO();
function refreshDates() {
  const t = todayISO();
  document.querySelectorAll('input[type="date"]').forEach(i => {
    i.max = t;
    if (i.value === shownToday || !i.value) i.value = t; // „heute“ bleibt heute, eigene Wahl bleibt
  });
  shownToday = t;
}
// App bleibt über Mitternacht offen → beim Zurückkehren das Datum nachziehen
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && todayISO() !== shownToday) { refreshDates(); render(); }
});

function render() {
  fillLocationSelects();
  if (document.activeElement !== targetInput) targetInput.value = target();
  const active = document.querySelector('.tab.active').dataset.view;
  if (active === 'best') renderBest();
  if (active === 'verlauf') renderHistory();
  if (active === 'gewicht') renderBodyweight();
  if (active === 'uebungen') renderExercises();
  if (active === 'daten') renderData();
  renderBackupNotice(active);
  refreshDates();
}

/* ---------- Version & Impressum ---------- */
document.querySelectorAll('.app-version').forEach(e => { e.textContent = APP_VERSION; });
$('#app-date').textContent = fmtDate(APP_DATE);
{
  const rows = [['Medieninhaber', IMPRESSUM.name], ['Ort', IMPRESSUM.ort], ['Kontakt', IMPRESSUM.kontakt]].filter(([, v]) => v);
  $('#impressum-data').innerHTML = rows.length
    ? '<dl class="imp">' + rows.map(([k, v]) => `<dt>${k}</dt><dd>${v.includes('@') ? `<a href="mailto:${escapeHtml(v)}">${escapeHtml(v)}</a>` : escapeHtml(v)}</dd>`).join('') + '</dl>'
    : '<p class="muted">– Angaben folgen –</p>';
}
$('#footer-impressum').addEventListener('click', ev => {
  ev.preventDefault();
  showView('daten');
  $('#about').scrollIntoView({ block: 'start' }); // Ansicht ist schon aufgebaut → direkt springen
});

save(); // gespeicherten Stand ggf. ins neue Format überführen
render();
protectStorage();
playSplash();

/* ---------- Start-Animation: 0 → 70 hochzählen, Balken füllen, ausblenden ---------- */
function playSplash() {
  const splash = document.getElementById('splash');
  if (!splash) return;
  const num = document.getElementById('splash-num');
  const fill = document.getElementById('splash-fill');
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    splash.classList.add('hide');
    setTimeout(() => splash.remove(), 500);
  };
  splash.addEventListener('click', finish);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { finish(); return; }

  // Leichtes Funkeln rund um das Logo
  const inner = splash.querySelector('.splash-inner');
  const COLORS = currentDesign().sparks;
  const sparkle = (x, y, size, extra = {}) => {
    const s = document.createElement('span');
    s.className = 'sparkle' + (extra.burst ? ' burst' : '');
    s.style.left = x + '%';
    s.style.top = y + '%';
    s.style.setProperty('--s', size + 'px');
    s.style.setProperty('--c', COLORS[Math.floor(Math.random() * COLORS.length)]);
    if (extra.delay != null) s.style.setProperty('--delay', extra.delay + 's');
    if (extra.dur != null) s.style.setProperty('--d', extra.dur + 's');
    if (extra.burst) { s.style.setProperty('--dx', extra.dx + 'px'); s.style.setProperty('--dy', extra.dy + 'px'); }
    inner.appendChild(s);
    return s;
  };
  for (let i = 0; i < 14; i++) {
    // Rand um das Logo herum, nicht mitten auf der Schrift
    const angle = Math.random() * Math.PI * 2;
    const rx = 55 + Math.random() * 15, ry = 60 + Math.random() * 30;
    sparkle(50 + Math.cos(angle) * rx, 45 + Math.sin(angle) * ry, 14 + Math.random() * 16,
      { delay: Math.random() * 1.2, dur: 0.9 + Math.random() * 0.8 });
  }
  const burst = () => {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + Math.random() * 0.3;
      const dist = 90 + Math.random() * 70;
      sparkle(62, 38, 12 + Math.random() * 14, { burst: true, dx: Math.cos(a) * dist, dy: Math.sin(a) * dist });
    }
  };

  const DURATION = 1100;
  const start = performance.now() + 250; // kurz nach dem Aufploppen loslegen
  const ease = t => 1 - Math.pow(1 - t, 3);
  function frame(now) {
    if (finished) return;
    const t = Math.min(1, Math.max(0, (now - start) / DURATION));
    num.textContent = Math.round(ease(t) * 70);
    fill.style.width = ease(t) * 100 + '%';
    if (t < 1) requestAnimationFrame(frame);
    else { num.classList.add('pulse'); burst(); setTimeout(finish, 650); }
  }
  requestAnimationFrame(frame);
}

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // Die App startet aus dem Speicher; neue Versionen lädt der Service Worker im Hintergrund.
  // Danach nur melden, wenn wirklich eine andere Version bereitliegt als die laufende.
  navigator.serviceWorker.addEventListener('controllerchange', async () => {
    try {
      const code = await (await fetch('app.js')).text();
      const v = (code.match(/APP_VERSION = '([^']+)'/) || [])[1];
      if (v && v !== APP_VERSION) $('#update-notice').hidden = false;
    } catch (e) { /* offline: beim nächsten Start */ }
  });
  $('#update-reload').addEventListener('click', () => location.reload());
  navigator.serviceWorker.register('sw.js').then(reg => {
    // App bleibt oft tagelang im Hintergrund offen → beim Zurückkehren nach Updates sehen
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
