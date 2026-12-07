// Mutationsproben: Jede Probe baut einen bekannten Fehler in eine Kopie des Codes ein und erwartet,
// dass die Unit-Tests (node --test) ihn finden. Das Repository selbst bleibt unverändert.
//   node tools/mutationsproben.mjs
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const mutations = [
  {
    name: 'Kennung ohne test- angenommen',
    file: 'js/lizenz.js',
    from: "return typeof kid === 'string' && kid.startsWith(TEST_KEY_PREFIX);",
    to: "return typeof kid === 'string';",
  },
  {
    name: 'Signatur über falsche Bytes (base64-Text statt Inhalt)',
    file: 'js/lizenz.js',
    from: 'const sig = await sign(raw);',
    to: 'const sig = await sign(kodierung.utf8(kodierung.base64url(raw)));',
  },
  {
    name: 'Signatur über falsche Bytes (Inhalt ohne HTML-Maskierung)',
    file: 'js/lizenz.js',
    from: 'const sig = await sign(raw);',
    to: 'const sig = await sign(kodierung.utf8(JSON.stringify(JSON.parse(kodierung.fromUtf8(raw)))));',
  },
  {
    name: 'Feld in anderer Schreibweise angenommen',
    file: 'js/gojson.js',
    from: "      if (!names.includes(key)) throw new JsonError('Feld „' + key + '“ unbekannt (Schreibweise beachten)');\n      out.set(key, v);",
    to: "      const known = names.find((n) => n.toLowerCase() === key.toLowerCase());\n      if (!known) throw new JsonError('unbekannt');\n      out.set(known, v);",
  },
  {
    name: 'doppelter Schlüssel angenommen (letzter gilt)',
    file: 'js/gojson.js',
    from: "const allowDuplicates = Boolean(options && options.allowDuplicates);",
    to: 'const allowDuplicates = true;',
  },
  {
    name: 'Passphrase falsch und trotzdem entsperrt (Schlüssel ohne Passphrase abgeleitet)',
    file: 'js/schluessel.js',
    from: "kodierung.utf8(passphrase.normalize('NFC'))",
    to: "kodierung.utf8('')",
  },
  {
    name: 'Passphrase falsch und trotzdem entsperrt (nur die ersten Zeichen zählen)',
    file: 'js/schluessel.js',
    from: "kodierung.utf8(passphrase.normalize('NFC'))",
    to: "kodierung.utf8(passphrase.normalize('NFC').slice(0, 8))",
  },
  {
    name: 'Laufzeit in Tagen als Monate gerechnet (Aufgabe 206)',
    file: 'js/lizenz.js',
    from: 'return input.days > 0 ? new Date(t.getTime() + input.days * DAY_MS) : addMonths(t, input.months);',
    to: 'return input.days > 0 ? addMonths(t, input.days) : addMonths(t, input.months);',
  },
  {
    name: 'Monatsende nicht begrenzt, Überlauf in den Folgemonat (Aufgabe 459)',
    file: 'js/lizenz.js',
    from: 'Math.min(t.getUTCDate(), last)',
    to: 't.getUTCDate()',
  },
  {
    name: 'Monatsende um einen Tag zu früh begrenzt (Aufgabe 459)',
    file: 'js/lizenz.js',
    from: 'Math.min(t.getUTCDate(), last)',
    to: 'Math.min(t.getUTCDate(), last - 1)',
  },
  {
    name: 'Uhrzeit bei der Monatsrechnung verloren (Aufgabe 459)',
    file: 'js/lizenz.js',
    from: 't.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds());\n  }\n\n  // validUntilFor',
    to: '0, 0, 0);\n  }\n\n  // validUntilFor',
  },
  {
    name: 'Update-Zeitraum ohne Monatsbegrenzung (Aufgabe 459)',
    file: 'js/lizenz.js',
    from: 'addMonths(t, input.updateMonths) : undefined',
    to: 'utcDate(t.getUTCFullYear(), t.getUTCMonth() + input.updateMonths, t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds()) : undefined',
  },
  {
    name: 'Laufzeit in Tagen ohne Obergrenze (Aufgabe 206)',
    file: 'js/lizenz.js',
    from: 'if (days === null || days < 1 || days > MAX_DAYS)',
    to: 'if (days === null || days < 1)',
  },
  {
    name: 'ohne gewählte Einheit still in Monaten ausgestellt (Aufgabe 206)',
    file: 'js/lizenz.js',
    from: '} else if (type === TYPE_SUBSCRIPTION && v.unit === UNIT_MONTHS) {',
    to: '} else if (type === TYPE_SUBSCRIPTION) {',
  },
  {
    name: 'Schlüsseldatei ohne Kennungszeile angenommen (AL-18)',
    file: 'js/schluessel.js',
    from: 'if (kid === null) {',
    to: "if (kid === null && false) {",
  },
  {
    name: 'Wunsch-Laufzeit ohne Art subscription angenommen',
    file: 'js/lizenz.js',
    from: "w.type !== 'subscription' || !WISH_MONTHS.includes(w.months)",
    to: '!WISH_MONTHS.includes(w.months)',
  },
  {
    name: 'Wunsch-Laufzeit 2 Monate angenommen',
    file: 'js/lizenz.js',
    from: 'const WISH_MONTHS = [1, 3, 6, 12];',
    to: 'const WISH_MONTHS = [1, 2, 3, 6, 12];',
  },
  {
    name: 'Wunsch-Laufzeit bei der Vorbelegung ignoriert (immer 12 Monate)',
    file: 'js/lizenz.js',
    from: "if (w.type === 'subscription') return w.months !== 0 ? w.months : 12;",
    to: "if (w.type === 'subscription') return 12;",
  },
  {
    name: 'Wunsch-Laufzeit beim Lesen verworfen',
    file: 'js/lizenz.js',
    from: "months: gojson.asInt(wf.get('months')),",
    to: "months: 0,",
  },
];

const results = [];
for (const m of mutations) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mutation-'));
  try {
    cpSync(path.join(root, 'js'), path.join(dir, 'js'), { recursive: true });
    cpSync(path.join(root, 'tests'), path.join(dir, 'tests'), { recursive: true });
    for (const f of ['index.html', 'app.css', 'manifest.webmanifest']) cpSync(path.join(root, f), path.join(dir, f));
    cpSync(path.join(root, 'icons'), path.join(dir, 'icons'), { recursive: true });
    const file = path.join(dir, m.file);
    const src = readFileSync(file, 'utf8');
    if (src.split(m.from).length !== 2) throw new Error('Stelle nicht eindeutig gefunden: ' + m.name);
    writeFileSync(file, src.replace(m.from, m.to));
    const r = spawnSync(process.execPath, ['--test'], { cwd: dir, encoding: 'utf8' });
    const failed = /# fail (\d+)/.exec(r.stdout);
    results.push({ name: m.name, caught: r.status !== 0, detail: failed ? failed[1] + ' Tests rot' : 'Exitcode ' + r.status });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let missed = 0;
for (const r of results) {
  if (!r.caught) missed++;
  console.log((r.caught ? 'erkannt      ' : 'NICHT ERKANNT') + '  ' + r.name + ' (' + r.detail + ')');
}
console.log('\nMutationsproben: ' + (results.length - missed) + ' von ' + results.length + ' erkannt');
process.exit(missed === 0 ? 0 : 1);
