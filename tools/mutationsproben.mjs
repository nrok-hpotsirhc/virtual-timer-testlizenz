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
    name: 'Protokoll: requestCreated ohne Bruchteil der Sekunde (466b)',
    file: 'js/lizenz.js',
    from: "return created.frac ? text.slice(0, -1) + '.' + created.frac + 'Z' : text;",
    to: 'return text;',
  },
  {
    name: 'Protokoll: requestVersion fehlt (466b)',
    file: 'js/lizenz.js',
    from: "requestVersion: req.version === '' ? undefined : req.version,",
    to: 'requestVersion: undefined,',
  },
  {
    name: 'Protokoll: hardware mit unbekannten Schlüsseln (466b)',
    file: 'js/lizenz.js',
    from: 'new Map(known.map(([k]) => [k, req.hardware.get(k)]))',
    to: 'new Map(Array.from(req.hardware))',
  },
  {
    name: 'Protokoll: licenseChecksum über die ganze Hülle statt der Payload-Bytes (466b)',
    file: 'js/lizenz.js',
    from: 'await sha256Hex(encoded.payloadBytes, opts.subtle)',
    to: 'await sha256Hex(encoded.bytes, opts.subtle)',
  },
  {
    name: 'Protokoll: licenseChecksum fehlt (466b)',
    file: 'js/lizenz.js',
    from: '      licenseChecksum: checksum,',
    to: '      licenseChecksum: undefined,',
  },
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
  {
    name: "hardware: machine-id im Klartext angenommen",
    file: 'js/lizenz.js',
    from: "if (!HARDWARE_KEY.test(key) || key === HARDWARE_FORBIDDEN_KEY) throw bad();",
    to: "if (!HARDWARE_KEY.test(key)) throw bad();",
  },
  {
    name: "hardware: 17 Einträge angenommen",
    file: 'js/lizenz.js',
    from: "node.fields.length > MAX_HARDWARE_ENTRIES",
    to: "node.fields.length > MAX_HARDWARE_ENTRIES + 1",
  },
  {
    name: "hardware: Wertlänge in UTF-16-Einheiten statt Codepunkten",
    file: 'js/lizenz.js',
    from: "const n = runeCount(value);",
    to: "const n = value.length;",
  },
  {
    name: "hardware: Wert mit 97 Codepunkten angenommen",
    file: 'js/lizenz.js',
    from: "const MAX_HARDWARE_VALUE = 96;",
    to: "const MAX_HARDWARE_VALUE = 97;",
  },
  {
    name: "hardware: leerer Wert angenommen",
    file: 'js/lizenz.js',
    from: "if (n < 1 || n > MAX_HARDWARE_VALUE) return false;",
    to: "if (n > MAX_HARDWARE_VALUE) return false;",
  },
  {
    name: "hardware: Leerraum am Anfang angenommen",
    file: 'js/lizenz.js',
    from: "if (isSpace(value.codePointAt(0)) || isSpace(value.codePointAt(value.length - 1))) return false;",
    to: "if (isSpace(value.codePointAt(value.length - 1))) return false;",
  },
  {
    name: "hardware: Leerraum am Ende angenommen",
    file: 'js/lizenz.js',
    from: "if (isSpace(value.codePointAt(0)) || isSpace(value.codePointAt(value.length - 1))) return false;",
    to: "if (isSpace(value.codePointAt(0))) return false;",
  },
  {
    name: "hardware: Steuerzeichen angenommen",
    file: 'js/lizenz.js',
    from: "/[\\p{Cc}\\p{Cf}\\p{Cs}\\ufffd]/u",
    to: "/[\\p{Cf}\\p{Cs}\\ufffd]/u",
  },
  {
    name: "hardware: Formatzeichen (U+202E) angenommen",
    file: 'js/lizenz.js',
    from: "/[\\p{Cc}\\p{Cf}\\p{Cs}\\ufffd]/u",
    to: "/[\\p{Cc}\\p{Cs}\\ufffd]/u",
  },
  {
    name: "hardware: Ersatzzeichen U+FFFD angenommen",
    file: 'js/lizenz.js',
    from: "/[\\p{Cc}\\p{Cf}\\p{Cs}\\ufffd]/u",
    to: "/[\\p{Cc}\\p{Cf}\\p{Cs}]/u",
  },
  {
    name: "hardware: Schlüssel mit 33 Zeichen angenommen",
    file: 'js/lizenz.js',
    from: "/^[a-z][a-z0-9._-]{0,31}$/",
    to: "/^[a-z][a-z0-9._-]{0,32}$/",
  },
  {
    name: "hardware: Schlüssel in Großbuchstaben angenommen",
    file: 'js/lizenz.js',
    from: "/^[a-z][a-z0-9._-]{0,31}$/",
    to: "/^[a-zA-Z][a-zA-Z0-9._-]{0,31}$/",
  },
  {
    name: "hardware: null oder Nicht-Objekt angenommen",
    file: 'js/lizenz.js',
    from: "if (node.kind !== 'object' || node.fields.length",
    to: "if ((node.kind !== 'object' && node.kind !== 'null') || (node.fields || []).length",
  },
  {
    name: "hardware: Zahl als Wert angenommen",
    file: 'js/lizenz.js',
    from: "if (v.kind !== 'string' || !validHardwareValue(v.value)) throw bad();",
    to: "if (v.kind === 'string' && !validHardwareValue(v.value)) throw bad();",
  },
  {
    name: "hardware: Feld beim Lesen verworfen",
    file: 'js/lizenz.js',
    from: "req.hardware = decodeHardware(f.get('hardware'));",
    to: "req.hardware = null;",
  },
  {
    name: "hardware: Feld nicht in der Liste bekannter Felder (Anfrage mit hardware abgewiesen)",
    file: 'js/lizenz.js',
    from: "'wishes', 'hardware']);",
    to: "'wishes']);",
  },
  {
    name: "hardware: unbekannter Schlüssel wird angezeigt",
    file: 'js/lizenz.js',
    from: "return HARDWARE_NAMES.filter(([key]) => req.hardware.has(key)).map(([key, name]) => [name, key, req.hardware.get(key)]);",
    to: "return [...req.hardware].map(([key, value]) => [key, key, value]);",
  },
  {
    name: "hardware: Anzeigereihenfolge der Datei statt der Positivliste",
    file: 'js/lizenz.js',
    from: "return HARDWARE_NAMES.filter(([key]) => req.hardware.has(key)).map(([key, name]) => [name, key, req.hardware.get(key)]);",
    to: "return [...req.hardware].filter(([key]) => HARDWARE_NAMES.some(([k]) => k === key)).map(([key, value]) => [HARDWARE_NAMES.find(([k]) => k === key)[1], key, value]);",
  },
  {
    name: "hardware: Meldung mit Wiederholung des Werts",
    file: 'js/lizenz.js',
    from: "const bad = () => new LicenseError('hardware', MSG_HARDWARE);",
    to: "const bad = () => new LicenseError('hardware', MSG_HARDWARE + ': ' + JSON.stringify(node.fields));",
  },
  {
    name: "Paket anzeige im Wunsch zusammen mit anderen angenommen",
    file: 'js/lizenz.js',
    from: "if (w.packages.includes(PACKAGE_DISPLAY) && w.packages.length > 1) throw new LicenseError('wishes', MSG_WISHES);",
    to: "",
  },
  {
    name: "Paket anzeige ausstellbar mit mehreren Plätzen",
    file: 'js/lizenz.js',
    from: "(packages.length !== 1 || seats !== 1)",
    to: "(packages.length !== 1)",
  },
  {
    name: "Paket anzeige ausstellbar mit weiterem Paket",
    file: 'js/lizenz.js',
    from: "(packages.length !== 1 || seats !== 1)",
    to: "(seats !== 1)",
  },
  {
    name: "Paket anzeige: Prüfung im Formular fehlt",
    file: 'js/lizenz.js',
    from: "    checkDisplay(packages, seats);\n    const contingent",
    to: "    const contingent",
  },
  {
    name: "Paket anzeige: Prüfung beim Ausstellen fehlt",
    file: 'js/lizenz.js',
    from: "    checkDisplay(input.packages, input.seats);\n",
    to: "",
  },
  {
    name: "Paket anzeige unbekannt (Wunsch abgewiesen)",
    file: 'js/lizenz.js',
    from: "const PACKAGES = [PACKAGE_TRP, PACKAGE_DISPLAY_MASTER, PACKAGE_DISPLAY];",
    to: "const PACKAGES = [PACKAGE_TRP, PACKAGE_DISPLAY_MASTER];",
  },
  {
    name: "Vorbelegung bei anzeige mit mehreren Plätzen",
    file: 'js/lizenz.js',
    from: "if (v.packages.includes(PACKAGE_DISPLAY)) v.seats = '1'; // ein Platz je Rechner",
    to: "",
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
