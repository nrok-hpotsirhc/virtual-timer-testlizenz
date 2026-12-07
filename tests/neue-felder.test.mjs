// Aufgabe 466 (Paket P3): lesbare Angaben `hardware` im License Request File (anfrage.md 3) und
// Paket `anzeige` (anfrage.md 2, ausstellung.md 8.1). Die Fälle entsprechen den Testvektoren Satz 2
// des Produkts (docs/formate/testvektoren-satz2); die Vektoren selbst prüft tools/gegenprobe.mjs
// gegen die Dateien des Produkts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const lizenz = require('../js/lizenz.js');
const kodierung = require('../js/kodierung.js');
const { subtle } = globalThis.crypto;

const BASE = '{"format":"timerd-license-request/1","installationId":"0123456789abcdef0123456789abcdef"';
const parse = (tail) => lizenz.parseRequest(kodierung.utf8(BASE + tail));
const hw = (obj) => ',"hardware":' + JSON.stringify(obj) + '}';
const invalid = (tail, code = 'hardware') => assert.throws(() => parse(tail), (e) => e instanceof lizenz.LicenseError && e.code === code, tail);

const PC = { 'os.name': 'Debian GNU/Linux 12 (bookworm)', 'os.kernel': '6.1.0-13-amd64', 'cpu.arch': 'amd64', 'cpu.model': 'Beispiel CPU 8 Core Processor',
  'cpu.cores': '16', 'mem.gib': '32', 'dmi.sys_vendor': 'Beispiel Computer GmbH', 'dmi.product_name': 'Beispiel PC 7000', 'dmi.board_vendor': 'Beispiel Boards',
  'dmi.board_name': 'BB-B760' };

test('hardware: gültig, Reihenfolge der Positivliste, ohne Wirkung auf den Rest', () => {
  assert.equal(parse('}').hardware, null);
  assert.deepEqual(lizenz.hardwareRows(parse('}')), []);
  const r = parse(hw({ ...PC, 'device.model': 'Raspberry Pi 4 Model B Rev 1.5' }));
  assert.equal(r.hardware.size, 11);
  const rows = lizenz.hardwareRows(r);
  assert.deepEqual(rows.map((x) => x[1]), ['os.name', 'os.kernel', 'cpu.arch', 'cpu.model', 'cpu.cores', 'mem.gib', 'dmi.sys_vendor',
    'dmi.product_name', 'dmi.board_vendor', 'dmi.board_name', 'device.model']);
  assert.deepEqual(rows[0], ['Betriebssystem', 'os.name', 'Debian GNU/Linux 12 (bookworm)']);
  // `{}`: keine Angaben, gültig
  assert.equal(parse(',"hardware":{}}').hardware.size, 0);
  assert.deepEqual(lizenz.hardwareRows(parse(',"hardware":{}}')), []);
  // Reihenfolge in der Datei egal
  assert.deepEqual(lizenz.hardwareRows(parse(hw({ 'mem.gib': '4', 'cpu.arch': 'arm64' }))).map((x) => x[1]), ['cpu.arch', 'mem.gib']);
});

test('hardware: unbekannte Schlüssel angenommen, aber nicht angezeigt', () => {
  const r = parse(hw({ 'cpu.arch': 'amd64', 'gpu.model': 'Beispiel GPU', z: 'x' }));
  assert.equal(r.hardware.size, 3);
  assert.deepEqual(lizenz.hardwareRows(r), [['Architektur', 'cpu.arch', 'amd64']]);
});

test('hardware: Grenzen (16 Einträge, Schlüssel 1 und 32 Zeichen, Wert 96 Codepunkte mit Zeichen außerhalb der BMP)', () => {
  const sixteen = {};
  for (let i = 0; i < 16; i++) sixteen['k' + i] = 'v';
  assert.equal(parse(hw(sixteen)).hardware.size, 16);
  assert.doesNotThrow(() => parse(hw({ z: 'a', ['x' + 'y'.repeat(31)]: 'b' })));
  const v96 = '😀'.repeat(6) + 'x'.repeat(90);
  assert.equal(Array.from(v96).length, 96);
  assert.ok(v96.length > 96, 'UTF-16-Länge über 96: es zählen Codepunkte');
  assert.equal(parse(hw({ 'cpu.model': v96 })).hardware.get('cpu.model'), v96);
  // Innerer Leerraum und Zeichen wie < & " sind erlaubt; Anzeige nur als Text
  assert.doesNotThrow(() => parse(hw({ 'cpu.model': 'A  B <b>"&' })));
});

test('hardware: ungültig je Regel aus anfrage.md 3.1', () => {
  const seventeen = {};
  for (let i = 0; i < 17; i++) seventeen['k' + i] = 'v';
  invalid(hw(seventeen));
  invalid(hw({ 'CPU.model': 'x' }));
  invalid(hw({ ['x' + 'y'.repeat(32)]: 'x' }));
  invalid(hw({ '1abc': 'x' }));
  invalid(hw({ '': 'x' }));
  invalid(hw({ 'cpu model': 'x' }));
  invalid(hw({ 'machine-id': 'x' }));
  invalid(hw({ 'cpu.model': 'x'.repeat(97) }));
  invalid(hw({ 'cpu.model': '😀'.repeat(97) }));
  invalid(hw({ 'cpu.model': '' }));
  for (const bad of [' x', 'x ', ' x', 'x　', '\u0085x', 'x ', ' x', 'x ']) invalid(hw({ 'cpu.model': bad }));
  for (const bad of ['a\tb', 'a\nb', 'a\u0000b', 'a\u007fb', 'a\u0085b']) invalid(hw({ 'cpu.model': bad }));
  for (const bad of ['a‮b', 'a​b', 'a﻿b', 'a­b', 'a⁦b']) invalid(hw({ 'cpu.model': bad }));
  invalid(hw({ 'cpu.model': 'a�b' }));
  // einzelnes Surrogat als Escape (Go liest U+FFFD, JavaScript ein einzelnes Surrogat; beide ungültig)
  invalid(',"hardware":{"cpu.model":"a\\ud800b"}}');
  invalid(',"hardware":{"cpu.model":"a\\udc00b"}}');
  invalid(',"hardware":{"cpu.model":"a\\ud800\\u0041"}}');
  // Typen
  invalid(',"hardware":{"mem.gib":16}}');
  invalid(',"hardware":{"mem.gib":null}}');
  invalid(',"hardware":{"mem.gib":true}}');
  invalid(',"hardware":{"mem.gib":["16"]}}');
  invalid(',"hardware":null}');
  invalid(',"hardware":[]}');
  invalid(',"hardware":["cpu.arch"]}');
  invalid(',"hardware":"cpu.arch"}');
  invalid(',"hardware":5}');
  invalid(',"hardware":true}');
});

test('hardware: doppelter Schlüssel und Schreibweise des Feldnamens (strenges JSON)', () => {
  invalid(',"hardware":{"cpu.arch":"amd64","cpu.arch":"arm64"}}', 'format');
  invalid(',"Hardware":{"cpu.arch":"amd64"}}', 'format');
  invalid(',"hardware":{"cpu.arch":"amd64"},"hardware":{}}', 'format');
});

test('hardware: Regel 1, ungültiges UTF-8 in der Datei, auch ohne hardware', () => {
  const raw = kodierung.utf8(BASE + ',"hardware":{"cpu.model":"X"}}');
  raw[raw.length - 4] = 0xff;
  assert.throws(() => lizenz.parseRequest(raw), (e) => e.code === 'format' && /UTF-8/.test(e.message));
});

test('hardware: Meldung nennt den Wert nicht', () => {
  try {
    parse(hw({ 'cpu.model': 'GEHEIM-WERT\t' }));
    assert.fail('muss abweisen');
  } catch (e) {
    assert.equal(e.code, 'hardware');
    assert.equal(e.message, 'Angaben zur Hardware ungültig');
  }
});

test('hardware: Anfrage ohne neue Felder bleibt gleich gültig', () => {
  const r = parse(',"features":{"a":"b"},"wishes":{"type":"subscription","months":6,"seats":2,"packages":["trp"]}}');
  assert.equal(r.hardware, null);
  assert.deepEqual(r.wishes.packages, ['trp']);
});

test('Paket anzeige im Wunsch: nur allein', () => {
  const r = parse(',"wishes":{"type":"perpetual","packages":["anzeige"]}}');
  assert.deepEqual(r.wishes.packages, ['anzeige']);
  assert.equal(lizenz.wishesText(r.wishes), 'Dauerlizenz, Pakete Anzeige');
  for (const list of [['anzeige', 'trp'], ['trp', 'anzeige'], ['mtdoe', 'anzeige'], ['anzeige', 'anzeige']]) {
    invalid(',"wishes":{"packages":' + JSON.stringify(list) + '}}', 'wishes');
  }
  invalid(',"wishes":{"packages":["Anzeige"]}}', 'wishes');
  invalid(',"wishes":{"packages":["display"]}}', 'wishes');
  // ältere Pakete unverändert
  assert.doesNotThrow(() => parse(',"wishes":{"packages":["trp","mtdoe"]}}'));
});

test('Vorbelegung bei Wunsch anzeige: ein Platz, nur dieses Paket', () => {
  const v = lizenz.prefill(parse(',"wishes":{"type":"subscription","months":12,"seats":5,"packages":["anzeige"]}}'));
  assert.deepEqual([v.packages, v.seats, v.months], [['anzeige'], '1', '12']);
});

const form = (over) => ({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', unit: 'months', months: '12', days: '7', updates: '12', seats: '1', packages: [], contingent: '', ...over });

test('Ausstellung anzeige: nur allein und mit genau einem Platz', () => {
  const ok = lizenz.checkForm(form({ packages: ['anzeige'] }));
  assert.deepEqual([ok.packages, ok.seats], [['anzeige'], 1]);
  for (const over of [{ packages: ['anzeige'], seats: '2' }, { packages: ['anzeige'], seats: '9999' }, { packages: ['anzeige', 'trp'] },
    { packages: ['trp', 'anzeige'] }, { packages: ['anzeige', 'mtdoe'] }]) {
    assert.throws(() => lizenz.checkForm(form(over)), (e) => e.code === 'packages', JSON.stringify(over));
  }
  assert.throws(() => lizenz.checkForm(form({ packages: ['display'] })), (e) => e.code === 'packages');
  assert.deepEqual(lizenz.checkForm(form({ packages: ['trp'], seats: '7' })).packages, ['trp']);
});

const PAIR = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const PUB = new Uint8Array(await subtle.exportKey('raw', PAIR.publicKey));
const KEY = { kid: 'test-neue-felder', publicRaw: PUB, sign: async (b) => new Uint8Array(await subtle.sign({ name: 'Ed25519' }, PAIR.privateKey, b)) };
const OPTS = { now: new Date('2026-11-18T10:00:00Z'), idBytes: new Uint8Array(8).fill(7), subtle };

test('issue: Lizenz mit anzeige, ein Platz, prüft sich selbst und trägt das Paket', async () => {
  const r = parse(',"wishes":{"type":"subscription","packages":["anzeige"]}' + ',"hardware":{"cpu.arch":"arm64"}}');
  const out = await lizenz.issue(KEY, r, lizenz.checkForm(form({ packages: ['anzeige'] })), OPTS);
  const v = await lizenz.verifyLicense(out.bytes, new Map([[KEY.kid, PUB]]), subtle);
  assert.deepEqual([v.payload.packages, v.payload.seats], [['anzeige'], 1]);
  assert.equal(JSON.parse(out.ledgerLine).packages[0], 'anzeige');
  // hardware kommt nicht in die Lizenz (N-12); ins Protokoll nur die Positivliste (Aufgabe 466b)
  assert.ok(!kodierung.fromUtf8(v.payloadBytes).includes('arm64'));
  assert.deepEqual(JSON.parse(out.ledgerLine).hardware, { 'cpu.arch': 'arm64' });
});

test('Protokollzeile: requestCreated, requestVersion, hardware (Positivliste) und licenseChecksum in Reihenfolge wie ledgerEntry', async () => {
  const tail = ',"version":"1.2.3","created":"2026-11-18T08:00:00.5Z","hardware":{"os.name":"Debian","zzz.unbekannt":"x","cpu.arch":"amd64"}}';
  const out = await lizenz.issue(KEY, parse(tail), lizenz.checkForm(form({})), OPTS);
  const sum = Array.from(new Uint8Array(await subtle.digest('SHA-256', out.payloadBytes ?? kodierung.fromBase64url(JSON.parse(out.text).payload))), (b) => b.toString(16).padStart(2, '0')).join('');
  const line = JSON.parse(out.ledgerLine);
  assert.deepEqual(Object.keys(line).slice(-4), ['requestCreated', 'requestVersion', 'hardware', 'licenseChecksum']);
  assert.equal(line.requestCreated, '2026-11-18T08:00:00.5Z');
  assert.equal(line.requestVersion, '1.2.3');
  assert.deepEqual(line.hardware, { 'cpu.arch': 'amd64', 'os.name': 'Debian' });
  assert.equal(line.licenseChecksum, sum);
  assert.ok(!out.ledgerLine.includes('zzz.unbekannt'));
  assert.ok(!('version' in line) && !('hardware' in JSON.parse((await lizenz.issue(KEY, parse('}'), lizenz.checkForm(form({})), OPTS)).ledgerLine)));
});

test('issue: anzeige mit zwei Plätzen oder mit weiterem Paket scheitert auch ohne das Formular', async () => {
  const r = parse('}');
  const input = lizenz.checkForm(form({ packages: ['anzeige'] }));
  for (const bad of [{ ...input, seats: 2 }, { ...input, packages: ['anzeige', 'trp'] }]) {
    await assert.rejects(lizenz.issue(KEY, r, bad, OPTS), (e) => e.code === 'packages');
  }
});

test('issue: ohne Zertifikat, Dateiname und Ergebnis unverändert (F2)', async () => {
  const r = parse(hw(PC));
  const out = await lizenz.issue(KEY, r, lizenz.checkForm(form()), OPTS);
  assert.deepEqual(Object.keys(out).sort(), ['bytes', 'fileName', 'ledgerLine', 'payload', 'text']);
  assert.match(out.fileName, /^virtualtimer-license-response-01234567-20261118\.json$/);
});
