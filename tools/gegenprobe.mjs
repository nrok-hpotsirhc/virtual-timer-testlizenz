// Gegenprobe mit dem echten Produkt; Aufruf über tools/gegenprobe.sh (baut licensectl, erzeugt
// Schlüssel A mit licensectl keygen). Prüft mit demselben Code, den die Seite im Browser nutzt:
//   a  Schlüsseldatei A importieren (verschlüsselt ablegen, entsperren), Lizenz signieren,
//      licensectl verify;
//   b  Schlüssel B im Werkzeug erzeugen, timerd mit A und B bauen (trustedKeysFlag), Lizenz aus dem
//      License Request File von timerd ausstellen und mit timerd license import einspielen;
//   c  Bytegleichheit mit licensectl sign: gleiche Werte, Lizenz-ID und Zeitpunkt aus der Datei von
//      licensectl, Schlüssel A → identische Datei (Ed25519 ist deterministisch) und gleiche Zeile im
//      Ausgabeprotokoll (ohne issuedBy, licensectlVersion);
//   d  Gegenüberstellung der Prüfung des License Request File mit licensectl sign an Grenzfällen;
//   e  Testvektoren des Produkts nachrechnen (Inhalt neu kodiert, Signatur aus dem Seed);
//   f  Ausgabeprotokoll des Werkzeugs in licensectl: Kontingent wird gezählt (auch mit einer Zeile
//      einer Lizenz mit Laufzeit in Tagen);
//   g  Laufzeit in Tagen (Aufgabe 206, licensectl kennt nur Monate): licensectl verify liest
//      validUntil = Ausstellung + Tage × 24 h, timerd nimmt die Lizenz an und zeigt das Ablaufdatum,
//      Inhalt und Protokollzeile gleichen licensectl sign bis auf validUntil;
//   h  Testvektoren Satz 2 (Aufgabe 466): Anfragen mit hardware und Paket anzeige gegen die Erwartungen
//      in index.json, Aufträge O-A1 bis O-A4 gegen die Ausstellungsregeln; mit einem Produktstand, der
//      hardware und anzeige kennt, zusätzlich Entscheidung und License Response File Byte für Byte
//      wie licensectl sign.
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const kodierung = require(path.join(root, 'js/kodierung.js'));
const gojson = require(path.join(root, 'js/gojson.js'));
const lizenz = require(path.join(root, 'js/lizenz.js'));
const schluessel = require(path.join(root, 'js/schluessel.js'));
const { subtle } = globalThis.crypto;

const [work, toolchain, entryA] = process.argv.slice(2);
if (!work || !toolchain || !entryA) throw new Error('Aufruf über tools/gegenprobe.sh');
const bin = (n) => path.join(work, 'bin', n);
const out = (n) => path.join(work, 'out', n);
mkdirSync(path.join(work, 'out'), { recursive: true });

const results = [];
function check(group, name, ok, detail) {
  results.push({ group, name, ok: Boolean(ok), detail: ok ? '' : String(detail || '') });
}
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return { status: r.status, out: r.stdout || '', err: (r.stderr || '') + (r.error ? String(r.error) : '') };
}
const timerdEnv = (dir) => ({ ...process.env, TIMERD_DATA_DIR: dir, TIMERD_HTTP_ADDR: '127.0.0.1:9', TIMERD_AUDIT: 'on' });
const randomHex = (n) => kodierung.hex(globalThis.crypto.getRandomValues(new Uint8Array(n)));
// Passphrase nur im Speicher dieses Laufs
const PASS = 'gegenprobe ' + randomHex(16);

async function toolKey(material) {
  const record = await schluessel.seal(material, PASS, new Date());
  return schluessel.unlock(record, PASS);
}

function form(over) {
  return lizenz.checkForm({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', unit: 'months', months: '12', updates: '12', seats: '1', packages: [], contingent: '', ...over });
}

// signGo ruft licensectl sign mit denselben Werten wie das Formular auf.
function signGo(v, requestFile, outFile, ledger) {
  const args = ['sign', '-key', path.join(work, 'keys/test-gegenprobe-a.key'), '-kid', 'test-gegenprobe-a', '-request', requestFile,
    '-ledger', ledger, '-betriebsart', 'test', '-out', outFile];
  args.push(v.buyer === 'privat' ? '-kundennummer' : '-customer', v.customer);
  args.push('-type', v.type, '-seats', v.seats);
  if (v.type === 'subscription') args.push('-months', v.months);
  else args.push('-update-months', v.updates);
  if (v.packages && v.packages.length) args.push('-packages', v.packages.join(','));
  if (v.contingent) args.push('-contingent', v.contingent);
  // v.jetzt (RFC 3339): Ausstellungszeitpunkt festlegen, dafür die Fassung mit Uhr aus der Umgebung (Aufgabe 459)
  if (v.jetzt) return run(bin('licensectl-zeit'), args, { env: { ...process.env, LICENSECTL_JETZT: v.jetzt } });
  return run(bin('licensectl'), args);
}

// fromGo liest Lizenz-ID und Ausstellung aus einer Datei von licensectl.
function fromGo(bytes) {
  const env = JSON.parse(kodierung.fromUtf8(bytes));
  const p = JSON.parse(kodierung.fromUtf8(kodierung.fromBase64url(env.payload)));
  return { idBytes: kodierung.fromHex(p.licenseId.slice(2)), now: new Date(p.issued) };
}

function stripGoOnly(line) {
  return line.replace(/,"issuedBy":"(?:[^"\\]|\\.)*"/, '').replace(/,"licensectlVersion":"(?:[^"\\]|\\.)*"/, '');
}

function lastLine(file) {
  const lines = readFileSync(file, 'utf8').split('\n').filter((l) => l !== '');
  return lines[lines.length - 1];
}

// ---------- Schlüssel ----------
const keyFileText = readFileSync(path.join(work, 'keys/test-gegenprobe-a.key'), 'utf8');
const matA = await schluessel.fromKeyFile(keyFileText);
check('a', 'Schlüsseldatei aus keygen importiert, öffentlicher Schlüssel wie keygen', schluessel.formatKey(matA.kid, matA.publicRaw) === entryA,
  schluessel.formatKey(matA.kid, matA.publicRaw) + ' ≠ ' + entryA);
const keyA = await toolKey(matA);
check('a', 'entsperrter Schlüssel nicht exportierbar', keyA.privateKey.extractable === false);
const matB = await schluessel.generate(new Date());
const entryB = schluessel.formatKey(matB.kid, matB.publicRaw);
const keyB = await toolKey(matB);
console.log('Schlüssel A (keygen): ' + entryA);
console.log('Schlüssel B (Werkzeug): ' + entryB);

// ---------- timerd mit A und B bauen ----------
console.log('Baue timerd (Testbuild, Version 0.1.0-dev) mit beiden Testschlüsseln');
const build = run('go', ['build', '-trimpath', '-ldflags', '-X virtualtimer/internal/license.trustedKeysFlag=' + entryA + ',' + entryB, '-o', bin('timerd'), './cmd/timerd'],
  { cwd: path.join(work, 'src'), env: { ...process.env, GOTOOLCHAIN: toolchain, CGO_ENABLED: '0' } });
if (build.status !== 0) throw new Error('timerd-Build: ' + build.err);

const dataDir = path.join(work, 'timerd-daten');
mkdirSync(dataDir, { recursive: true });
const reqRun = run(bin('timerd'), ['license', 'request', '-reference', 'Gegenprobe', '-type', 'subscription', '-seats', '3', '-packages', 'trp,mtdoe'], { env: timerdEnv(dataDir) });
check('b', 'timerd license request', reqRun.status === 0, reqRun.err);
const reqFile = out('request.json');
writeFileSync(reqFile, reqRun.out);
const req = lizenz.parseRequest(kodierung.utf8(reqRun.out));
check('b', 'License Request File von timerd gelesen, Wünsche übernommen', lizenz.wishesText(req.wishes) === 'Laufzeitlizenz 12 Monate, 3 Bedienplätze, Pakete TRP, Anzeigen-Master', lizenz.wishesText(req.wishes));

// Echte Anfragen von timerd mit Wunsch-Laufzeit (Aufgabe 410 im Produkt): gelesen, Vorbelegung, Ausstellung gleich licensectl
for (const m of ['3', '6']) {
  const rr = run(bin('timerd'), ['license', 'request', '-reference', 'Gegenprobe', '-type', 'subscription', '-months', m], { env: timerdEnv(dataDir) });
  check('b', 'timerd license request -months ' + m, rr.status === 0, rr.err);
  const parsed = lizenz.parseRequest(kodierung.utf8(rr.out));
  check('b', 'Wunsch-Laufzeit ' + m + ' Monate gelesen, Vorbelegung und Text', parsed.wishes.months === Number(m) && lizenz.prefill(parsed).months === m &&
    lizenz.wishesText(parsed.wishes) === 'Laufzeitlizenz ' + m + ' Monate', JSON.stringify(parsed.wishes));
}

// ---------- a: Import, signieren, licensectl verify ----------
const v1 = { ...lizenz.prefill(req), buyer: 'firma', customer: 'Hardwaretest' };
const issuedA = await lizenz.issue(keyA, req, lizenz.checkForm(v1), { now: new Date(), idBytes: globalThis.crypto.getRandomValues(new Uint8Array(8)), subtle });
writeFileSync(out(issuedA.fileName), issuedA.bytes);
const ver = run(bin('licensectl'), ['verify', '-keys', entryA, out(issuedA.fileName)]);
check('a', 'licensectl verify nimmt die Lizenz an', ver.status === 0, ver.err);
if (ver.status === 0) {
  const p = JSON.parse(ver.out);
  check('a', 'licensectl verify liest dieselben Werte', p.licenseId === issuedA.payload.licenseId && p.customer === 'Hardwaretest' && p.seats === 3 &&
    p.packages.join() === 'trp,mtdoe' && p.installationId === req.installationId && p.type === 'subscription', ver.out);
}
const verWrong = run(bin('licensectl'), ['verify', '-keys', entryB.replace(matB.kid, 'test-gegenprobe-a'), out(issuedA.fileName)]);
check('a', 'licensectl verify weist sie mit falschem Schlüssel ab', verWrong.status !== 0 && /Signatur/.test(verWrong.err), verWrong.err);

// ---------- b: Schlüssel aus dem Werkzeug, Einspielen in timerd ----------
const issuedB = await lizenz.issue(keyB, req, lizenz.checkForm(v1), { now: new Date(), idBytes: globalThis.crypto.getRandomValues(new Uint8Array(8)), subtle });
const fileB = out('b-' + issuedB.fileName);
writeFileSync(fileB, issuedB.bytes);
const imp = run(bin('timerd'), ['license', 'import', fileB], { env: timerdEnv(dataDir) });
check('b', 'timerd license import nimmt die Lizenz an (Schlüssel aus dem Werkzeug)', imp.status === 0 && /Zustand:\s+valid/.test(imp.out), imp.out + imp.err);
check('b', 'timerd zeigt Lizenz, Plätze und Pakete', imp.out.includes(issuedB.payload.licenseId) && /Bedienplaetze:\s+3/.test(imp.out) && /Pakete:\s+trp, mtdoe/.test(imp.out), imp.out);
const impA = run(bin('timerd'), ['license', 'import', out(issuedA.fileName)], { env: timerdEnv(dataDir) });
check('b', 'timerd license import nimmt auch die Lizenz mit Schlüssel A an', impA.status === 0 && /Zustand:\s+valid/.test(impA.out), impA.out + impA.err);
const env = JSON.parse(issuedB.text);
const tampered = { ...env, payload: env.payload.slice(0, 20) + (env.payload[20] === 'A' ? 'B' : 'A') + env.payload.slice(21) };
writeFileSync(out('veraendert.json'), JSON.stringify(tampered, null, 2));
const impBad = run(bin('timerd'), ['license', 'import', out('veraendert.json')], { env: timerdEnv(dataDir) });
check('b', 'timerd weist eine veränderte Lizenz ab', impBad.status !== 0, impBad.out);
const status = run(bin('timerd'), ['license', 'status'], { env: timerdEnv(dataDir) });
check('b', 'timerd license status: weiterhin gültig mit Lizenz A', /Zustand:\s+valid/.test(status.out) && status.out.includes(issuedA.payload.licenseId), status.out);

// ---------- g: Laufzeit in Tagen (Aufgabe 206) ----------
// Nach b: Die Einspielungen ersetzen die Lizenz im Datenverzeichnis von b.
const DAY_MS = 24 * 3600 * 1000;
for (const days of [366, 3, 1]) {
  const issued = await lizenz.issue(keyB, req, lizenz.checkForm({ ...v1, unit: 'days', days: String(days) }),
    { now: new Date(), idBytes: globalThis.crypto.getRandomValues(new Uint8Array(8)), subtle });
  const want = gojson.formatTime(new Date(issued.payload.issued.getTime() + days * DAY_MS));
  const label = days + (days === 1 ? ' Tag' : ' Tage');
  const file = out('g-' + days + '-' + issued.fileName);
  writeFileSync(file, issued.bytes);
  const gv = run(bin('licensectl'), ['verify', '-keys', entryB, file]);
  check('g', label + ': licensectl verify nimmt an, validUntil ' + want + ' = Ausstellung + ' + days + ' × 24 h',
    gv.status === 0 && JSON.parse(gv.out).validUntil === want, gv.out + gv.err);
  const gi = run(bin('timerd'), ['license', 'import', file], { env: timerdEnv(dataDir) });
  // L-12: Warnung ab 30 Tagen vor dem Ablauf, also bei kurzen Laufzeiten von Anfang an
  const state = days <= 30 ? 'warning' : 'valid';
  check('g', label + ': timerd license import nimmt an, Zustand ' + state + ', Gültig bis ' + want.slice(0, 10),
    gi.status === 0 && new RegExp('Zustand:\\s+' + state + '\\n').test(gi.out) && new RegExp('Gueltig bis:\\s+' + want.slice(0, 10) + '\\n').test(gi.out) &&
    gi.out.includes(issued.payload.licenseId), gi.out + gi.err);
}
{
  // gleiche Lizenz-ID und Ausstellung wie eine Event-Lizenz aus licensectl sign
  const ledgerG = out('ausgabeprotokoll-tage.jsonl');
  const goFile = out('g-go.json');
  const g = signGo({ ...v1, months: '1' }, reqFile, goFile, ledgerG);
  if (g.status !== 0) {
    check('g', 'licensectl sign (Event-Lizenz als Vergleich)', false, g.err);
  } else {
    const goBytes = new Uint8Array(readFileSync(goFile));
    const fixed = fromGo(goBytes);
    const mine = await lizenz.issue(keyA, req, lizenz.checkForm({ ...v1, unit: 'days', days: '3' }), { ...fixed, subtle });
    const want = gojson.formatTime(new Date(fixed.now.getTime() + 3 * DAY_MS));
    const swap = (text) => text.replace(/"validUntil":"[^"]+"/, '"validUntil":"' + want + '"');
    const payloadText = (text) => kodierung.fromUtf8(kodierung.fromBase64url(JSON.parse(text).payload));
    const goPayload = payloadText(kodierung.fromUtf8(goBytes));
    const myPayload = payloadText(mine.text);
    check('g', '3 Tage: signierter Inhalt wie licensectl sign bis auf validUntil', swap(goPayload) === myPayload, '\nGo:   ' + goPayload + '\nhier: ' + myPayload);
    const goLine = stripGoOnly(lastLine(ledgerG));
    // Die Prüfsumme hängt am Inhalt und weicht mit validUntil ab: erst ohne sie vergleichen, dann
    // die eigene gegen SHA-256 des eigenen Inhalts und die von licensectl gegen den Inhalt von licensectl.
    const sumOf = (text) => createHash('sha256').update(kodierung.fromBase64url(JSON.parse(text).payload)).digest('hex');
    const noSum = (text) => text.replace(/,"licenseChecksum":"[0-9a-f]{64}"}$/, '}');
    check('g', '3 Tage: Zeile im Ausgabeprotokoll wie licensectl bis auf validUntil und Prüfsumme', swap(noSum(goLine)) === noSum(mine.ledgerLine), '\nGo:   ' + goLine + '\nhier: ' + mine.ledgerLine);
    check('g', '3 Tage: licenseChecksum ist SHA-256 des signierten Inhalts (hier und bei licensectl)',
      goLine.endsWith('"licenseChecksum":"' + sumOf(kodierung.fromUtf8(goBytes)) + '"}') && mine.ledgerLine.endsWith('"licenseChecksum":"' + sumOf(mine.text) + '"}'), '\nGo:   ' + goLine + '\nhier: ' + mine.ledgerLine);
  }
}

// ---------- c: Bytegleichheit mit licensectl sign ----------
const crafted = (tail, id) => '{"format":"timerd-license-request/1","installationId":"' + (id || randomHex(16)) + '"' + tail;
const reqSpecial = crafted(',"features":{"z":"1","Z":"2","é":"<&>","\\ue000":"\\u2028","\\ud83d\\ude00":"\\"\\\\","\\ud800":"x","a":null,"10":"9","9":"10"},' +
  '"version":"9.9.9","created":"2026-11-18T10:00:00\\u005a","reference":"<Ref & \\u2029>","wishes":{"type":"event","seats":9999,"packages":["mtdoe","trp"]}}');
const variants = [
  ['Firma, Laufzeitlizenz, Pakete aus den Wünschen (Request von timerd)', reqFile, v1],
  ['Privatperson, Dauerlizenz ohne Updates-Ende, ohne Pakete', reqFile, { buyer: 'privat', customer: 'K-100234', type: 'perpetual', months: '12', updates: '0', seats: '1', packages: [], contingent: '' }],
  ['Sonderzeichen im Kunden, Dauerlizenz 24 Monate Updates, Kontingent', reqFile, { buyer: 'firma', customer: '  Bühne & Licht <Test> "Ä" \u2028 😀 \u202e \u0085', type: 'perpetual', months: '12', updates: '24', seats: '2', packages: ['mtdoe'], contingent: 'GP-1:5' }],
  ['Merkmale mit Escapes und Sortierfallen, Event-Lizenz, 9999 Plätze', reqSpecial, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '1', updates: '12', seats: '9999', packages: ['trp'], contingent: '' }],
  ['ohne Merkmale und Wünsche, 120 Monate, beide Pakete, Kontingent', crafted('}'), { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '120', updates: '12', seats: '1', packages: ['trp', 'mtdoe'], contingent: 'GP-1:5' }],
  ['Wunsch 6 Monate, Monatsende', crafted(',"wishes":{"type":"subscription","months":6,"seats":2}}'), { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '6', updates: '12', seats: '2', packages: [], contingent: '' }],
  ['Wunsch 3 Monate', crafted(',"wishes":{"type":"subscription","months":3}}'), { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '3', updates: '12', seats: '1', packages: [], contingent: '' }],
  ['leeres Merkmalsobjekt, Monatsende', crafted(',"features":{}}'), { buyer: 'privat', customer: 'K-1', type: 'subscription', months: '1', updates: '12', seats: '7', packages: [], contingent: '' }],
  ['Monatsende 2027-01-31 plus 1 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '1', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-01-31T10:30:00Z', erwartet: '2027-02-28T10:30:00Z' }],
  ['Monatsende 2027-01-31 plus 3 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '3', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-01-31T10:30:00Z', erwartet: '2027-04-30T10:30:00Z' }],
  ['Monatsende 2027-01-31 plus 6 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '6', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-01-31T10:30:00Z', erwartet: '2027-07-31T10:30:00Z' }],
  ['Monatsende 2026-08-31 plus 1 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '1', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2026-08-31T23:59:59Z', erwartet: '2026-09-30T23:59:59Z' }],
  ['Monatsende 2026-08-31 plus 3 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '3', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2026-08-31T23:59:59Z', erwartet: '2026-11-30T23:59:59Z' }],
  ['Monatsende 2026-08-31 plus 6 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '6', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2026-08-31T23:59:59Z', erwartet: '2027-02-28T23:59:59Z' }],
  ['Monatsende 2028-01-31 plus 1 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '1', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2028-01-31T10:30:00Z', erwartet: '2028-02-29T10:30:00Z' }],
  ['Monatsende 2028-01-31 plus 3 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '3', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2028-01-31T10:30:00Z', erwartet: '2028-04-30T10:30:00Z' }],
  ['Monatsende 2028-01-31 plus 6 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '6', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2028-01-31T10:30:00Z', erwartet: '2028-07-31T10:30:00Z' }],
  ['Monatsende 2027-08-31 plus 1 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '1', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-08-31T10:30:00Z', erwartet: '2027-09-30T10:30:00Z' }],
  ['Monatsende 2027-08-31 plus 3 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '3', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-08-31T10:30:00Z', erwartet: '2027-11-30T10:30:00Z' }],
  ['Monatsende 2027-08-31 plus 6 Monate', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '6', updates: '12', seats: '1', packages: [], contingent: '', jetzt: '2027-08-31T10:30:00Z', erwartet: '2028-02-29T10:30:00Z' }],
  ['Monatsende, Dauerlizenz Updates 1 Monat', reqFile, { buyer: 'firma', customer: 'Hardwaretest', type: 'perpetual', months: '12', updates: '1', seats: '1', packages: [], contingent: '', jetzt: '2027-01-31T10:30:00Z', erwartet: '2027-02-28T10:30:00Z' }],
];
const ledgerGo = out('ausgabeprotokoll-licensectl.jsonl');
for (const [i, [name, request, values]] of variants.entries()) {
  let file = request;
  if (!request.startsWith('/')) {
    file = out('c-request-' + i + '.json');
    writeFileSync(file, request);
  }
  const goFile = out('c-go-' + i + '.json');
  const g = signGo(values, file, goFile, ledgerGo);
  if (g.status !== 0) {
    check('c', name, false, 'licensectl sign: ' + g.err);
    continue;
  }
  const goBytes = new Uint8Array(readFileSync(goFile));
  const fixed = fromGo(goBytes);
  const r = lizenz.parseRequest(new Uint8Array(readFileSync(file)));
  if (values.erwartet) {
    const gp = JSON.parse(kodierung.fromUtf8(kodierung.fromBase64url(JSON.parse(kodierung.fromUtf8(goBytes)).payload)));
    check('c', name + ': Ende wie erwartet (' + values.erwartet + ')', (gp.validUntil || gp.updatesUntil) === values.erwartet, JSON.stringify(gp.validUntil || gp.updatesUntil));
  }
  const mine = await lizenz.issue(keyA, r, lizenz.checkForm({ unit: 'months', ...values }), { ...fixed, subtle });
  check('c', name + ': License Response File Byte für Byte gleich', kodierung.equal(mine.bytes, goBytes),
    '\nGo:   ' + kodierung.fromUtf8(goBytes) + '\nhier: ' + mine.text);
  const goLine = stripGoOnly(lastLine(ledgerGo));
  check('c', name + ': Zeile im Ausgabeprotokoll gleich (ohne issuedBy, licensectlVersion)', goLine === mine.ledgerLine, '\nGo:   ' + goLine + '\nhier: ' + mine.ledgerLine);
  check('c', name + ': Dateiname wie license.ResponseFileName', mine.fileName === 'virtualtimer-license-response-' + r.installationId.slice(0, 8) + '-' +
    fixed.now.toISOString().slice(0, 10).replace(/-/g, '') + '.json', mine.fileName);
}

// ---------- d: Prüfung des License Request File gegen licensectl sign ----------
const ID = randomHex(16);
const base = '{"format":"timerd-license-request/1","installationId":"' + ID + '"';
const corpus = [
  '}', '}  ', '\n}\n', ',"created":"2026-11-18T10:00:00Z"}', ',"created":"2026-11-18T10:00:00+00:00"}', ',"created":"2026-11-18T10:00:00-00:00"}',
  ',"created":"2026-11-18T10:00:00+01:00"}', ',"created":"2026-11-18T10:00:00\\u005a"}', ',"created":"2026-11-18T1:00:00Z"}',
  ',"created":"2026-11-18T10:00:00,5Z"}', ',"created":"2026-11-18T10:00:00.123456789123Z"}', ',"created":"2026-02-29T10:00:00Z"}',
  ',"created":"2028-02-29T10:00:00Z"}', ',"created":"2026-11-18t10:00:00z"}', ',"created":"2026-11-18T24:00:00Z"}', ',"created":"2026-11-18T23:59:60Z"}',
  ',"created":"2026-11-18T10:00:00.Z"}', ',"created":"2026-11-18 10:00:00Z"}', ',"created":""}', ',"created":null}', ',"created":1}',
  ',"features":null}', ',"features":{}}', ',"features":{"a":null}}', ',"features":{"a":1}}', ',"features":{"a":"b","a":"c"}}', ',"features":[]}',
  ',"features":{"\\ud800":"x","\\udc00\\ud800\\udc00":"y","\\ud800\\u0041":"z"}}',
  ',"wishes":null}', ',"wishes":{}}', ',"wishes":{"seats":-0}}', ',"wishes":{"seats":-1}}', ',"wishes":{"seats":10000}}', ',"wishes":{"seats":1.0}}',
  ',"wishes":{"seats":1e0}}', ',"wishes":{"seats":01}}', ',"wishes":{"seats":99999999999999999999}}', ',"wishes":{"packages":[null]}}',
  ',"wishes":{"packages":["trp","trp"]}}', ',"wishes":{"packages":["mtdoe","trp"]}}', ',"wishes":{"type":"Event"}}', ',"wishes":{"Type":"event"}}',
  ',"wishes":{"type":"subscription","months":1}}', ',"wishes":{"type":"subscription","months":3}}', ',"wishes":{"type":"subscription","months":6}}',
  ',"wishes":{"type":"subscription","months":12}}', ',"wishes":{"type":"subscription","months":0}}', ',"wishes":{"type":"subscription","months":2}}',
  ',"wishes":{"type":"subscription","months":-3}}', ',"wishes":{"type":"subscription","months":"6"}}', ',"wishes":{"type":"subscription","months":6.0}}',
  ',"wishes":{"type":"subscription","months":null}}', ',"wishes":{"type":"event","months":1}}', ',"wishes":{"type":"perpetual","months":12}}',
  ',"wishes":{"months":6}}', ',"wishes":{"months":0}}', ',"wishes":{"type":"subscription","months":6,"months":6}}', ',"wishes":{"Months":6}}',
  ',"wishes":{"packages":null,"type":null,"seats":null}}', ',"FORMAT":"x"}', ',"Format":"timerd-license-request/1"}', ',"INSTALLATIONID":"x"}',
  ',"version":1}', ',"version":null}', ',"extra":true}', '} x', ',"reference":"tab\ttab"}', ',"reference":"a\\u0000b"}',
  ',"reference":"' + '€'.repeat(80) + '"}', ',"reference":"' + '€'.repeat(81) + '"}', ',"reference":"😀' + 'x'.repeat(79) + '"}',
].map((t) => ({ name: t.length > 60 ? t.slice(0, 57) + '…' : t, bytes: kodierung.utf8(base + t) }));
corpus.push({ name: 'BOM vorne', bytes: kodierung.utf8('\ufeff' + base + '}') });
corpus.push({ name: 'null', bytes: kodierung.utf8('null') });
corpus.push({ name: 'Lizenz statt Anfrage', bytes: issuedA.bytes });
corpus.push({ name: 'Format /2', bytes: kodierung.utf8(base.replace('/1"', '/2"') + '}') });
corpus.push({ name: 'größer als 16 KiB', bytes: kodierung.utf8(base + ',"version":"' + 'x'.repeat(16 << 10) + '"}') });
const invalidUtf8 = kodierung.utf8(base + ',"reference":"X"}');
invalidUtf8[invalidUtf8.length - 3] = 0xff;
corpus.push({ name: 'ungültiges UTF-8 im Text (Produkt und Werkzeug weisen ab)', bytes: invalidUtf8 });

const ledgerD = out('ausgabeprotokoll-korpus.jsonl');
let agree = 0;
for (const [i, c] of corpus.entries()) {
  const file = out('d-' + i + '.json');
  writeFileSync(file, c.bytes);
  const goFile = out('d-go-' + i + '.json');
  const g = signGo({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '12', seats: '1', packages: [], contingent: '' }, file, goFile, ledgerD);
  let mine = null;
  let err = null;
  try {
    mine = lizenz.parseRequest(c.bytes);
  } catch (e) {
    err = e;
  }
  const goOk = g.status === 0;
  if (goOk !== (err === null)) {
    check('d', c.name, false, 'Go ' + (goOk ? 'nimmt an' : 'weist ab: ' + g.err.trim()) + '; Werkzeug ' + (err ? 'weist ab: ' + err.message : 'nimmt an'));
    continue;
  }
  if (goOk) {
    const goBytes = new Uint8Array(readFileSync(goFile));
    const r = await lizenz.issue(keyA, mine, form({}), { ...fromGo(goBytes), subtle });
    if (!kodierung.equal(r.bytes, goBytes)) {
      check('d', c.name + ': Lizenz Byte für Byte gleich', false, '\nGo:   ' + kodierung.fromUtf8(goBytes) + '\nhier: ' + r.text);
      continue;
    }
  } else if (/License Response File/.test(g.err) !== (err.code === 'is_response')) {
    check('d', c.name + ': gleiche Art der Abweisung', false, g.err + ' / ' + err.message);
    continue;
  }
  agree++;
}
check('d', agree + ' von ' + corpus.length + ' Grenzfällen gleich entschieden (angenommene Byte für Byte gleich)',
  agree === corpus.length, 'siehe Einzelbefunde');

// ---------- e: Testvektoren des Produkts ----------
const tv = path.join(work, 'src/docs/formate/testvektoren');
const index = JSON.parse(readFileSync(path.join(tv, 'index.json'), 'utf8'));
const lk = index.keys.lizenz;
const seed = new Uint8Array(await subtle.digest('SHA-256', kodierung.utf8(lk.seedText)));
const der = new Uint8Array(48);
der.set(kodierung.fromHex('302e020100300506032b657004220420'));
der.set(seed, 16);
const vecPriv = await subtle.importKey('pkcs8', der, { name: 'Ed25519' }, false, ['sign']);
const vecPub = kodierung.fromBase64(lk.public);
let vectors = 0;
for (const entry of index.results) {
  const result = JSON.parse(readFileSync(path.join(tv, entry.file), 'utf8'));
  for (const r of result.results || []) {
    if (!r.response || r.response.kid !== lk.kid) continue;
    let v;
    try {
      v = await lizenz.verifyLicense(kodierung.utf8(JSON.stringify(r.response)), new Map([[lk.kid, vecPub]]), subtle);
    } catch (e) {
      continue; // absichtlich ungültige Vektoren (z. B. falscher Inhalt) prüft d bzw. die Unit-Tests
    }
    const payloadBytes = kodierung.fromBase64url(r.response.payload);
    const again = kodierung.utf8(gojson.marshal(v.payload));
    const sig = kodierung.base64url(new Uint8Array(await subtle.sign({ name: 'Ed25519' }, vecPriv, payloadBytes)));
    check('e', entry.file + ' ' + r.orderId + ': Inhalt neu kodiert gleich, Signatur aus dem Seed gleich', kodierung.equal(again, payloadBytes) && sig === r.response.sig,
      kodierung.fromUtf8(again) + ' / ' + kodierung.fromUtf8(payloadBytes));
    vectors++;
  }
}
check('e', vectors + ' gültige Lizenzen aus den Testvektoren nachgerechnet', vectors >= 2, 'zu wenige Vektoren gefunden');

// ---------- f: Ausgabeprotokoll des Werkzeugs in licensectl ----------
const ids = [randomHex(16), randomHex(16), randomHex(16)];
const lines = [];
for (const id of ids.slice(0, 2)) {
  // erste Zeile mit Laufzeit in Tagen (Aufgabe 206): licensectl liest sie wie jede andere
  const values = id === ids[0] ? { contingent: 'GP-2:2', unit: 'days', days: '3' } : { contingent: 'GP-2:2' };
  const r = await lizenz.issue(keyA, lizenz.parseRequest(kodierung.utf8(crafted('}', id))), form(values),
    { now: new Date(), idBytes: globalThis.crypto.getRandomValues(new Uint8Array(8)), subtle });
  lizenz.checkContingent(lizenz.readLedger(lines), { id: 'GP-2', total: 2 }, id);
  lines.push(r.ledgerLine);
}
const ledgerTool = out('ausgabeprotokoll-werkzeug.jsonl');
writeFileSync(ledgerTool, lines.map((l) => l + '\n').join(''));
const third = out('f-request-3.json');
writeFileSync(third, crafted('}', ids[2]));
const full = signGo({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '12', seats: '1', packages: [], contingent: 'GP-2:2' }, third, out('f-3.json'), ledgerTool);
check('f', 'licensectl liest das Protokoll des Werkzeugs: Kontingent GP-2 mit 2 von 2 erschöpft', full.status !== 0 && /Kontingent GP-2 erschoepft \(2 von 2/.test(full.err), full.err);
const renew = out('f-request-1.json');
writeFileSync(renew, crafted('}', ids[0]));
const again = signGo({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '12', seats: '1', packages: [], contingent: 'GP-2:2' }, renew, out('f-1.json'), ledgerTool);
check('f', 'licensectl: Verlängerung für eine gezählte Installation belastet das Kontingent nicht', again.status === 0, again.err);
let toolSays = '';
try {
  lizenz.checkContingent(lizenz.readLedger(lines), { id: 'GP-2', total: 2 }, ids[2]);
} catch (e) {
  toolSays = e.message;
}
check('f', 'Werkzeug entscheidet gleich (dritte Installation abgewiesen)', /erschöpft \(2 von 2/.test(toolSays), toolSays);

// ---------- h: Testvektoren Satz 2 (Aufgabe 466) ----------
const notRun = [];
const tv2 = path.join(work, 'src/docs/formate/testvektoren-satz2');
if (!existsSync(path.join(tv2, 'index.json'))) {
  notRun.push('h  Testvektoren Satz 2 fehlen im Produktstand (SATZ2_REF setzen): nicht ausgeführt');
} else {
  const idx2 = JSON.parse(readFileSync(path.join(tv2, 'index.json'), 'utf8'));
  // Kennt der gebaute licensectl hardware? Dann zusätzlich Vergleich mit licensectl sign.
  const goForm = (over) => ({ buyer: 'firma', customer: 'Hardwaretest', type: 'subscription', months: '12', updates: '12', seats: '1', packages: [], contingent: '', ...over });
  // Probe mit dem Verhalten: stellt licensectl sign eine Anfrage mit hardware und dem Paket anzeige aus?
  const probeFile = out('h-probe.json');
  writeFileSync(probeFile, JSON.stringify({ format: 'timerd-license-request/1', installationId: randomHex(16), features: {}, version: '1.0.0',
    created: '2026-11-18T08:00:00Z', wishes: { type: 'perpetual', packages: ['anzeige'] }, hardware: { 'cpu.arch': 'amd64' } }));
  const probe = signGo(goForm({ packages: ['anzeige'], type: 'perpetual' }), probeFile, out('h-probe-go.json'), out('ausgabeprotokoll-probe.jsonl'));
  const goKnows = probe.status === 0;
  writeFileSync(out('produkt-kennt-anzeige'), goKnows ? '1' : '0');
  const countShown = (st) => Object.values(st).filter((v) => v === 'bestaetigt' || v === 'passt_nicht' || v === 'nicht_geprueft').length;
  const ledgerH = out('ausgabeprotokoll-satz2.jsonl');
  let nOk = 0;
  let nBad = 0;
  for (const [i, entry] of idx2.requests.entries()) {
    const bytes = new Uint8Array(readFileSync(path.join(tv2, entry.file)));
    let mine = null;
    let err = null;
    try {
      mine = lizenz.parseRequest(bytes);
    } catch (e) {
      err = e;
    }
    const want = entry.expect === 'ok';
    if (want) {
      const shown = lizenz.hardwareRows(mine || { hardware: null }).map((r) => r[1]);
      const expected = Object.entries(entry.hardware || {}).filter(([, v]) => v === 'bestaetigt' || v === 'passt_nicht' || v === 'nicht_geprueft').map(([k]) => k);
      check('h', entry.file + ': gültig, angezeigt wie erwartet (' + countShown(entry.hardware || {}) + ' Angaben)',
        err === null && JSON.stringify(shown.slice().sort()) === JSON.stringify(expected.slice().sort()), err ? err.message : shown + ' / ' + expected);
      nOk++;
    } else {
      check('h', entry.file + ': ungültig', err instanceof lizenz.LicenseError, err ? err.message : 'angenommen');
      nBad++;
    }
    if (goKnows) {
      const file = out('h-' + i + '.json');
      writeFileSync(file, bytes);
      const wishesAnzeige = mine && mine.wishes && mine.wishes.packages.includes('anzeige');
      const v = goForm(wishesAnzeige ? { packages: ['anzeige'] } : {});
      const goFile = out('h-go-' + i + '.json');
      const g = signGo(v, file, goFile, ledgerH);
      check('h', entry.file + ': licensectl entscheidet gleich (' + (want ? 'angenommen' : 'abgewiesen') + ')', (g.status === 0) === want, 'Go ' + (g.status === 0 ? 'nimmt an' : 'weist ab: ' + g.err.trim()));
      if (want && g.status === 0) {
        const goBytes = new Uint8Array(readFileSync(goFile));
        const r = await lizenz.issue(keyA, mine, form(wishesAnzeige ? { packages: ['anzeige'] } : {}), { ...fromGo(goBytes), subtle });
        check('h', entry.file + ': License Response File Byte für Byte gleich', kodierung.equal(r.bytes, goBytes), '\nGo:   ' + kodierung.fromUtf8(goBytes) + '\nhier: ' + r.text);
      }
    }
  }
  check('h', nOk + ' gültige und ' + nBad + ' ungültige Anfragen aus Satz 2 geprüft', nOk === 9 && nBad === 16, 'zu wenige Anfragen');

  // Aufträge: Ausstellungsregeln des Pakets anzeige je Auftrag (ausstellung.md 8.1, 8.4)
  for (const entry of idx2.orders) {
    const envelope = JSON.parse(readFileSync(path.join(tv2, entry.file), 'utf8'));
    const payload = JSON.parse(kodierung.fromUtf8(kodierung.fromBase64url(envelope.payload)));
    for (const o of payload.orders) {
      const want = entry.orders[o.orderId];
      const values = { buyer: o.buyer, customer: o.customer, type: o.type, unit: 'months', months: String(o.months || 12), updates: String(o.updateMonths ?? 12),
        seats: String(o.seats), packages: o.packages || [], contingent: '' };
      let reqOk = true;
      let input = null;
      let valuesOk = true;
      let mine = null;
      try {
        mine = lizenz.parseRequest(kodierung.utf8(JSON.stringify(o.request)));
      } catch (e) {
        reqOk = false;
      }
      try {
        input = lizenz.checkForm(values);
      } catch (e) {
        valuesOk = false;
      }
      const got = !reqOk ? 'request_invalid' : !valuesOk ? 'values_invalid' : 'ok';
      check('h', entry.file + ' ' + o.orderId + ': ' + want + ' wie in index.json', got === want, got);
      if (got === 'ok') {
        const r = await lizenz.issue(keyA, mine, input, { now: new Date(idx2.now), idBytes: globalThis.crypto.getRandomValues(new Uint8Array(8)), subtle });
        const lic = await lizenz.verifyLicense(r.bytes, new Map([[keyA.kid, keyA.publicRaw]]), subtle);
        check('h', entry.file + ' ' + o.orderId + ': ausgestellt mit Paketen ' + JSON.stringify(o.packages) + ' und ' + o.seats + ' Plätzen',
          JSON.stringify(lic.payload.packages) === JSON.stringify(o.packages) && lic.payload.seats === o.seats, JSON.stringify(lic.payload));
        if (goKnows) {
          const file = out('h-auftrag-' + o.orderId + '.json');
          writeFileSync(file, JSON.stringify(o.request));
          const goFile = out('h-auftrag-go-' + o.orderId + '.json');
          const g = signGo({ ...values, type: o.type, updates: values.updates }, file, goFile, ledgerH);
          if (g.status !== 0) {
            check('h', entry.file + ' ' + o.orderId + ': licensectl sign stellt aus', false, g.err);
          } else {
            const goBytes = new Uint8Array(readFileSync(goFile));
            const r2 = await lizenz.issue(keyA, mine, input, { ...fromGo(goBytes), subtle });
            check('h', entry.file + ' ' + o.orderId + ': License Response File Byte für Byte gleich wie licensectl sign', kodierung.equal(r2.bytes, goBytes), '\nGo:   ' + kodierung.fromUtf8(goBytes) + '\nhier: ' + r2.text);
          }
        }
      } else if (goKnows && got === 'values_invalid') {
        const file = out('h-auftrag-' + o.orderId + '.json');
        writeFileSync(file, JSON.stringify(o.request));
        const g = signGo(values, file, out('h-auftrag-go-' + o.orderId + '.json'), ledgerH);
        check('h', entry.file + ' ' + o.orderId + ': licensectl sign weist dieselben Werte ab', g.status !== 0, 'Go stellt aus');
      }
    }
  }
  if (!goKnows) notRun.push('h  Vergleich mit licensectl sign für hardware und anzeige: nicht ausgeführt (Produktstand ohne Leser, Aufgabe 465); Satz 2 gegen index.json geprüft');
}

// ---------- Bericht ----------
let failed = 0;
for (const r of results) {
  if (!r.ok) failed++;
  console.log((r.ok ? 'OK     ' : 'FEHLER ') + r.group + '  ' + r.name + (r.ok ? '' : '\n         ' + r.detail.split('\n').join('\n         ')));
}
for (const n of notRun) console.log('NOT_RUN ' + n);
console.log('\nGegenprobe: ' + (results.length - failed) + ' von ' + results.length + ' Prüfungen bestanden');
process.exit(failed === 0 ? 0 : 1);
