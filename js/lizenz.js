/* Formate und Regeln der Lizenz wie im Produkt (maßgeblich: virtual-timer-projektstruktur-v3):
   - License Request File lesen wie license.ParseRequest (internal/license/license.go) mit
     license.DecodeStrict (strict.go);
   - Eingaben prüfen wie die Oberfläche von licensectl serve (formInput) und der gemeinsame
     Ausstellungsweg issue() in cmd/licensectl/main.go;
   - Lizenz kodieren wie license.Encode: Inhalt mit json.Marshal, Signatur Ed25519 über genau diese
     Bytes, Hülle mit json.MarshalIndent;
   - Zeile des Ausgabeprotokolls wie ledgerEntry in licensectl.
   Ungültiges UTF-8 im License Request File ist ein Fehler, wie seit Aufgabe 465 im Produkt.
   Aufgabe 466 (ADR-0004 N-12 und N-13, docs/formate/anfrage.md 2 und 3): Feld hardware im License
   Request File lesen und prüfen (3.1, ohne Nachrechnen gegen die Fingerabdrücke; das verlangt die
   Spezifikation nur von licensectl), Paket anzeige (nur allein, ein Platz) im Wunsch und bei der
   Ausstellung; kein Zertifikat (F2).
   Erweiterung ohne Formatänderung (Aufgabe 206): Laufzeit wahlweise in Tagen. licensectl kennt nur
   Monate; die Lizenz trägt aber nur validUntil, kein Feld für die Laufzeit. */
(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./gojson.js'), require('./kodierung.js'));
  else (root.VTL = root.VTL || {}).lizenz = factory(root.VTL.gojson, root.VTL.kodierung);
})(typeof self !== 'undefined' ? self : globalThis, function (gojson, kodierung) {
  'use strict';

  const REQUEST_FORMAT = 'timerd-license-request/1';
  const LICENSE_FORMAT = 'timerd-license/1';
  const MAX_FILE_SIZE = 16 << 10; // license.MaxFileSize
  const MAX_SEATS = 9999; // license.MaxSeats
  const MAX_REFERENCE = 80; // license.MaxReference
  const MAX_MONTHS = 120; // licensectl maxMonths
  const WISH_MONTHS = [1, 3, 6, 12]; // license.WishMonths: gewünschte Laufzeiten im License Request File
  const MAX_DAYS = 366; // nur dieses Werkzeug (Aufgabe 206): Laufzeit in Tagen, höchstens ein Schaltjahr
  const DAY_MS = 24 * 3600 * 1000;
  const MAX_CUSTOMER = 120; // licensectl serve maxCustomer
  const CLOCK_TOLERANCE_MS = 24 * 3600 * 1000; // licensectl clockTolerance (N-5)
  const TEST_KEY_PREFIX = 'test-'; // license.TestKeyPrefix
  const MODE_TEST = 'test';

  const TYPE_SUBSCRIPTION = 'subscription';
  const TYPE_PERPETUAL = 'perpetual';
  const UNIT_MONTHS = 'months';
  const UNIT_DAYS = 'days';
  const PACKAGE_TRP = 'trp';
  const PACKAGE_DISPLAY_MASTER = 'mtdoe'; // Paketkennung; angezeigt als „Anzeigen-Master“
  const PACKAGE_DISPLAY = 'anzeige'; // Paket des Programms „Virtual Timer Anzeige“ (N-13)
  const PACKAGES = [PACKAGE_TRP, PACKAGE_DISPLAY_MASTER, PACKAGE_DISPLAY];
  const PACKAGE_NAMES = { [PACKAGE_TRP]: 'TRP', [PACKAGE_DISPLAY_MASTER]: 'Anzeigen-Master', [PACKAGE_DISPLAY]: 'Anzeige' };

  // Lesbare Angaben `hardware` (anfrage.md 3): Grenzen und Positivliste (N-12 Abschnitt 2).
  const MAX_HARDWARE_ENTRIES = 16;
  const MAX_HARDWARE_VALUE = 96; // Unicode-Codepunkte
  const HARDWARE_KEY = /^[a-z][a-z0-9._-]{0,31}$/;
  const HARDWARE_FORBIDDEN_KEY = 'machine-id';
  // Reihenfolge der Anzeige = Reihenfolge der Positivliste.
  const HARDWARE_NAMES = [
    ['os.name', 'Betriebssystem'],
    ['os.kernel', 'Kernel'],
    ['cpu.arch', 'Architektur'],
    ['cpu.model', 'Prozessor'],
    ['cpu.cores', 'Logische Kerne'],
    ['mem.gib', 'Arbeitsspeicher (nutzbar, GiB)'],
    ['dmi.sys_vendor', 'Hersteller'],
    ['dmi.product_name', 'Modell'],
    ['dmi.board_vendor', 'Hersteller des Mainboards'],
    ['dmi.board_name', 'Mainboard'],
    ['device.model', 'Gerätemodell'],
  ];

  const ID_PATTERN = /^[0-9a-f]{32}$/;
  const KID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
  const CUSTOMER_NUMBER = /^K-[0-9]{1,12}$/;
  const CONTINGENT_PATTERN = /^[A-Za-z0-9._-]{1,32}:[1-9][0-9]{0,5}$/;

  const MSG_FORMAT = 'Datei hat ein unbekanntes Format oder ist zu groß';
  const MSG_IS_RESPONSE = 'Datei ist ein License Response File (Lizenz), kein License Request File';
  const MSG_IS_REQUEST = 'Datei ist ein License Request File (Anfrage an den Hersteller), kein License Response File';
  const MSG_WISHES = 'Wunschangaben ungültig: Art subscription, event oder perpetual; Laufzeit 1, 3, 6 oder 12 Monate nur bei subscription; 1 bis 9999 Bedienplätze; Pakete trp, mtdoe (Anzeigen-Master), anzeige ohne Doppelung, anzeige nur allein';
  // Wie licensectl: „Angaben zur Hardware ungültig“, ohne den Wert zu wiederholen (anfrage.md 5).
  const MSG_HARDWARE = 'Angaben zur Hardware ungültig';
  const MSG_DISPLAY_ALONE = 'Das Paket Anzeige steht allein und mit genau einem Platz (eine Lizenz je Rechner)';
  const MSG_CONTENT = 'Lizenz ist unvollständig oder widersprüchlich';

  class LicenseError extends Error {
    constructor(code, message, detail) {
      super(detail ? message + ' (' + detail + ')' : message);
      this.code = code;
    }
  }

  // ---------- Zeichenregeln wie Go ----------

  // isSpace wie unicode.IsSpace (Grundlage von strings.TrimSpace); weicht von String.trim ab
  // (U+0085 ja, U+FEFF nein).
  function isSpace(c) {
    return (c >= 0x09 && c <= 0x0d) || c === 0x20 || c === 0x85 || c === 0xa0 || c === 0x1680 ||
      (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
  }

  function trimSpace(text) {
    let a = 0;
    let b = text.length;
    while (a < b && isSpace(text.charCodeAt(a))) a++;
    while (b > a && isSpace(text.charCodeAt(b - 1))) b--;
    return text.slice(a, b);
  }

  // hasControl wie strings.IndexFunc(s, unicode.IsControl) >= 0: nur C0, DEL und C1.
  function hasControl(text) {
    return /[\u0000-\u001f\u007f-\u009f]/.test(text);
  }

  function runeCount(text) {
    return Array.from(text).length;
  }

  function isTestKid(kid) {
    return typeof kid === 'string' && kid.startsWith(TEST_KEY_PREFIX);
  }

  // ---------- Zeitpunkte ----------

  function daysIn(month, year) {
    if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
    return [4, 6, 9, 11].includes(month) ? 30 : 31;
  }

  function utcDate(y, mo, d, h, mi, s) {
    const t = new Date(0);
    t.setUTCFullYear(y, mo, d); // ohne die Zweistellig-Regel von Date.UTC, Überlauf wie time.Date
    t.setUTCHours(h, mi, s, 0);
    return t;
  }

  // parseTime liest RFC 3339 wie time.Time.UnmarshalJSON der Toolchain des Produkts (Go 1.27.4,
  // gemessen 2026-11-18): Stunde ein- oder zweistellig, Bruch mit Punkt oder Komma. Liefert
  // { date, utc } oder null.
  function parseTime(text) {
    const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})T([0-9]{1,2}):([0-9]{2}):([0-9]{2})(?:[.,]([0-9]+))?(Z|[+-][0-9]{2}:[0-9]{2})$/.exec(text);
    if (!m) return null;
    const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > daysIn(mo, y) || h > 23 || mi > 59 || s > 59) return null;
    let offset = 0;
    if (m[8] !== 'Z') {
      const oh = Number(m[8].slice(1, 3));
      const om = Number(m[8].slice(4, 6));
      if (oh > 23 || om > 59) return null;
      offset = (m[8][0] === '-' ? -1 : 1) * (oh * 60 + om) * 60000;
    }
    const date = new Date(utcDate(y, mo - 1, d, h, mi, s).getTime() - offset);
    const ms = m[7] ? Number(('0.' + m[7]).slice(0, 5)) * 1000 : 0;
    // frac: Bruchteil der Sekunde wie ihn time.Time.MarshalJSON schreibt (höchstens 9 Stellen, ohne
    // nachlaufende Nullen), für requestCreated im Ausgabeprotokoll.
    const frac = m[7] ? m[7].slice(0, 9).replace(/0+$/, '') : '';
    return { date: new Date(date.getTime() + Math.floor(ms)), utc: m[8] === 'Z', frac };
  }

  // addMonths: Kalendermonate wie license.AddMonthsClamped im Produkt (Aufgabe 459): gleicher Tag des
  // Zielmonats, sonst dessen letzter Tag (31.01. + 1 = 28.02.); Uhrzeit bleibt, kein Überlauf.
  function addMonths(t, months) {
    const first = utcDate(t.getUTCFullYear(), t.getUTCMonth() + months, 1, 0, 0, 0);
    const last = utcDate(first.getUTCFullYear(), first.getUTCMonth() + 1, 0, 0, 0, 0).getUTCDate();
    return utcDate(first.getUTCFullYear(), first.getUTCMonth(), Math.min(t.getUTCDate(), last), t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds());
  }

  // validUntilFor: Ende einer Laufzeitlizenz ab t, in Monaten (addMonths) oder in Tagen zu je
  // 24 Stunden (in UTC dasselbe wie AddDate(0, 0, n), ohne Sommerzeit).
  function validUntilFor(t, input) {
    return input.days > 0 ? new Date(t.getTime() + input.days * DAY_MS) : addMonths(t, input.months);
  }

  function ymd(t) {
    return gojson.formatTime(new Date(Math.floor(t.getTime() / 1000) * 1000)).slice(0, 10).replace(/-/g, '');
  }

  // ---------- License Request File ----------

  // hasFormat: nachsichtig wie json.Unmarshal (Schreibweise egal, letzter Wert gilt); nur für eine
  // verständliche Meldung bei verwechselten Dateien.
  function hasFormat(text, format) {
    try {
      const node = gojson.parse(text, { allowDuplicates: true });
      if (node.kind !== 'object') return false;
      let found = '';
      for (const [k, v] of node.fields) if (k.toLowerCase() === 'format' && v.kind === 'string') found = v.value;
      return found === format;
    } catch (e) {
      return false;
    }
  }

  function decodeText(bytes) {
    try {
      return kodierung.fromUtf8(bytes);
    } catch (e) {
      throw new LicenseError('format', MSG_FORMAT, 'kein gültiges UTF-8');
    }
  }

  // parseRequest wie license.ParseRequest. Wirft LicenseError mit code format, is_response oder wishes.
  function parseRequest(bytes) {
    if (bytes.length > MAX_FILE_SIZE) throw new LicenseError('format', MSG_FORMAT, 'größer als 16 KiB');
    const text = decodeText(bytes);
    let req;
    try {
      req = decodeRequest(text);
    } catch (e) {
      if (!(e instanceof gojson.JsonError)) throw e;
      if (hasFormat(text, LICENSE_FORMAT)) throw new LicenseError('is_response', MSG_IS_RESPONSE);
      throw new LicenseError('format', MSG_FORMAT, e.message);
    }
    if (req.format !== REQUEST_FORMAT) {
      if (hasFormat(text, LICENSE_FORMAT)) throw new LicenseError('is_response', MSG_IS_RESPONSE);
      throw new LicenseError('format', MSG_FORMAT, 'Feld format ist nicht ' + REQUEST_FORMAT);
    }
    if (!ID_PATTERN.test(req.installationId)) throw new LicenseError('format', MSG_FORMAT, 'Installations-ID ungültig');
    if (runeCount(req.reference) > MAX_REFERENCE) throw new LicenseError('format', MSG_FORMAT, 'Referenz länger als 80 Zeichen');
    if (req.created !== null && !req.created.utc) throw new LicenseError('format', MSG_FORMAT, 'created nicht in UTC (Z)');
    if (req.wishes !== null) {
      validateWishes(req.wishes);
      if (req.wishes.type === '' && req.wishes.months === 0 && req.wishes.seats === 0 && req.wishes.packages.length === 0) req.wishes = null;
    }
    return req;
  }

  function decodeRequest(text) {
    const root = gojson.parse(text);
    // null ergibt in Go die leere Struktur; sie scheitert danach am Format.
    const f = root.kind === 'null' ? new Map() :
      gojson.fieldsOf(root, ['format', 'installationId', 'features', 'version', 'created', 'reference', 'wishes', 'hardware']);
    const req = {
      format: gojson.asString(f.get('format')),
      installationId: gojson.asString(f.get('installationId')),
      features: gojson.asStringMap(f.get('features')),
      version: gojson.asString(f.get('version')),
      created: null,
      reference: gojson.asString(f.get('reference')),
      wishes: null,
      hardware: null,
    };
    const created = f.get('created');
    if (created !== undefined && created.kind !== 'null') {
      if (created.kind !== 'string') throw new gojson.JsonError('created: Text erwartet');
      req.created = parseTime(created.value);
      if (req.created === null) throw new gojson.JsonError('created: kein Zeitpunkt nach RFC 3339');
    }
    const w = f.get('wishes');
    if (w !== undefined && w.kind !== 'null') {
      const wf = gojson.fieldsOf(w, ['type', 'months', 'seats', 'packages']);
      req.wishes = {
        type: gojson.asString(wf.get('type')),
        months: gojson.asInt(wf.get('months')),
        seats: gojson.asInt(wf.get('seats')),
        packages: gojson.asStringList(wf.get('packages')) || [],
      };
    }
    req.hardware = decodeHardware(f.get('hardware'));
    return req;
  }

  // decodeHardware prüft `hardware` nach anfrage.md 3.1 Nr. 2 bis 6 (Nr. 1, gültiges UTF-8, steht in
  // decodeText). Fehlt das Feld, ist das Ergebnis null; {} ergibt eine leere Map („keine Angaben“).
  // Jeder Verstoß wirft LicenseError hardware ohne den Wert zu nennen. Schlüssel doppelt: strenges
  // JSON (gojson.parse) weist schon vorher ab. Unbekannte Schlüssel mit gültigem Muster bleiben in
  // der Map, hardwareRows zeigt sie nicht an.
  function decodeHardware(node) {
    if (node === undefined) return null;
    const bad = () => new LicenseError('hardware', MSG_HARDWARE);
    if (node.kind !== 'object' || node.fields.length > MAX_HARDWARE_ENTRIES) throw bad();
    const out = new Map();
    for (const [key, v] of node.fields) {
      if (!HARDWARE_KEY.test(key) || key === HARDWARE_FORBIDDEN_KEY) throw bad();
      if (v.kind !== 'string' || !validHardwareValue(v.value)) throw bad();
      out.set(key, v.value);
    }
    return out;
  }

  // validHardwareValue: 1 bis 96 Codepunkte, kein Leerraum (White_Space) am Rand, keine Zeichen der
  // Kategorien Cc und Cf, keine einzelnen Surrogate (Cs) und kein U+FFFD (anfrage.md 3.1 Nr. 6).
  function validHardwareValue(value) {
    const n = runeCount(value);
    if (n < 1 || n > MAX_HARDWARE_VALUE) return false;
    if (isSpace(value.codePointAt(0)) || isSpace(value.codePointAt(value.length - 1))) return false;
    return !/[\p{Cc}\p{Cf}\p{Cs}\ufffd]/u.test(value);
  }

  // hardwareRows: die bekannten Angaben der Positivliste in deren Reihenfolge als [Name, Schlüssel, Wert];
  // unbekannte Schlüssel erscheinen nicht (anfrage.md 3.1).
  function hardwareRows(req) {
    if (!req.hardware) return [];
    return HARDWARE_NAMES.filter(([key]) => req.hardware.has(key)).map(([key, name]) => [name, key, req.hardware.get(key)]);
  }

  // termMonths wie Wishes.TermMonths: 1 bei event, months bei subscription, sonst 12; 0 bei perpetual oder ohne Art.
  function termMonths(w) {
    if (w.type === 'event') return 1;
    if (w.type === 'subscription') return w.months !== 0 ? w.months : 12;
    return 0;
  }

  // validateWishes wie Wishes.Validate.
  function validateWishes(w) {
    const okType = ['', 'subscription', 'event', 'perpetual'].includes(w.type);
    if (w.months !== 0 && (w.type !== 'subscription' || !WISH_MONTHS.includes(w.months))) throw new LicenseError('wishes', MSG_WISHES);
    if (!okType || w.seats < 0 || w.seats > MAX_SEATS || w.packages.length > 2) throw new LicenseError('wishes', MSG_WISHES);
    w.packages.forEach((p, i) => {
      if (!PACKAGES.includes(p) || w.packages.slice(0, i).includes(p)) throw new LicenseError('wishes', MSG_WISHES);
    });
    if (w.packages.includes(PACKAGE_DISPLAY) && w.packages.length > 1) throw new LicenseError('wishes', MSG_WISHES);
  }

  function packagesText(list) {
    return list && list.length ? list.map((p) => PACKAGE_NAMES[p] || p).join(', ') : 'keine';
  }

  // wishesText wie in licensectl, mit den Anzeigenamen der Pakete.
  function wishesText(w) {
    if (!w) return 'keine';
    const parts = [];
    if (w.type === 'subscription') parts.push('Laufzeitlizenz ' + termMonths(w) + ' Monate');
    if (w.type === 'event') parts.push('Event-Lizenz 1 Monat');
    if (w.type === 'perpetual') parts.push('Dauerlizenz');
    if (w.seats > 0) parts.push(w.seats + ' Bedienplätze');
    if (w.packages.length) parts.push('Pakete ' + packagesText(w.packages));
    return parts.join(', ');
  }

  function typeText(type, months, days) {
    if (type === TYPE_PERPETUAL) return 'Dauerlizenz';
    if (days > 0) return 'Laufzeitlizenz ' + days + (days === 1 ? ' Tag' : ' Tage');
    if (months === 1) return 'Laufzeitlizenz 1 Monat (Event-Lizenz)';
    return 'Laufzeitlizenz ' + months + ' Monate';
  }

  // prefill wie in licensectl serve: Standardwerte, überschrieben von den Wünschen. Die Käuferart
  // bleibt ohne Vorauswahl (EF-11). Laufzeit in Monaten wie dort; Tage nur auf Wahl (7 als Vorschlag).
  function prefill(req) {
    const v = { buyer: '', customer: '', type: TYPE_SUBSCRIPTION, unit: UNIT_MONTHS, months: '12', days: '7', updates: '12', seats: '1', packages: [], contingent: '' };
    const w = req.wishes;
    if (w) {
      if (w.type === 'event' || w.type === 'subscription') v.months = String(termMonths(w));
      if (w.type === 'perpetual') v.type = TYPE_PERPETUAL;
      if (w.seats > 0) v.seats = String(w.seats);
      v.packages = PACKAGES.filter((p) => w.packages.includes(p));
      if (v.packages.includes(PACKAGE_DISPLAY)) v.seats = '1'; // ein Platz je Rechner
    }
    return v;
  }

  // ---------- Eingaben (formInput und issue in licensectl) ----------

  // atoi wie strconv.Atoi (64 Bit); null bei Fehler.
  function atoi(text) {
    if (!/^[+-]?[0-9]+$/.test(text)) return null;
    const v = BigInt(text);
    if (v < -(2n ** 63n) || v > 2n ** 63n - 1n) return null;
    return v > 1000000n ? 1000001 : v < -1000000n ? -1000001 : Number(v);
  }

  // checkDisplay: Paket anzeige nur allein und mit einem Platz (N-13 Abschnitt 6, ausstellung.md 8.1).
  function checkDisplay(packages, seats) {
    if (packages && packages.includes(PACKAGE_DISPLAY) && (packages.length !== 1 || seats !== 1)) {
      throw new LicenseError('packages', MSG_DISPLAY_ALONE);
    }
  }

  function checkCustomer(value, isPrivate) {
    if (isPrivate && !CUSTOMER_NUMBER.test(value)) {
      throw new LicenseError('customer', 'Kundennummer ungültig: erwartet K- und 1 bis 12 Ziffern, z. B. K-100234; bei Privatkäufern steht nie ein Name in der Lizenz (EF-11)');
    }
    if (isPrivate) return;
    if (value === '') throw new LicenseError('customer', 'Kunde fehlt');
    if (CUSTOMER_NUMBER.test(value)) {
      throw new LicenseError('customer', 'Firmenname hat das Format einer Kundennummer; bei Privatkäufern die Kundennummer als solche angeben (EF-11)');
    }
  }

  // checkForm prüft die Werte des Formulars (Texte wie aus dem Browser) in der Reihenfolge von
  // formInput und liefert die Ausstellungswerte.
  function checkForm(v) {
    let isPrivate;
    if (v.buyer === 'firma') isPrivate = false;
    else if (v.buyer === 'privat') isPrivate = true;
    else throw new LicenseError('buyer', 'Käufer wählen: Firma oder Privatperson');
    const customer = trimSpace(gojson.wellFormed(v.customer || ''));
    if (customer === '' || runeCount(customer) > MAX_CUSTOMER || hasControl(customer)) {
      throw new LicenseError('customer', 'Kunde fehlt, ist länger als ' + MAX_CUSTOMER + ' Zeichen oder enthält Steuerzeichen');
    }
    checkCustomer(customer, isPrivate);
    const type = v.type;
    if (type !== TYPE_SUBSCRIPTION && type !== TYPE_PERPETUAL) throw new LicenseError('type', 'Art unbekannt');
    let months = 0;
    let days = 0;
    let updates = 0;
    if (type === TYPE_SUBSCRIPTION && v.unit === UNIT_DAYS) {
      days = atoi(v.days || '');
      if (days === null || days < 1 || days > MAX_DAYS) throw new LicenseError('days', 'Laufzeit: 1 bis ' + MAX_DAYS + ' Tage');
    } else if (type === TYPE_SUBSCRIPTION && v.unit === UNIT_MONTHS) {
      months = atoi(v.months || '');
      if (months === null || months < 1 || months > MAX_MONTHS) throw new LicenseError('months', 'Laufzeit: 1 bis ' + MAX_MONTHS + ' Monate');
    } else if (type === TYPE_SUBSCRIPTION) {
      throw new LicenseError('unit', 'Laufzeit in Monaten oder Tagen wählen');
    } else {
      updates = atoi(v.updates || '');
      if (updates === null || updates < 0 || updates > MAX_MONTHS) throw new LicenseError('updates', 'Update-Zeitraum: 0 bis ' + MAX_MONTHS + ' Monate');
    }
    const seats = atoi(v.seats || '');
    if (seats === null || seats < 1 || seats > MAX_SEATS) throw new LicenseError('seats', 'Bedienplätze: 1 bis ' + MAX_SEATS);
    const packages = v.packages || [];
    for (const p of packages) if (!PACKAGES.includes(p)) throw new LicenseError('packages', 'Paket „' + p + '“ unbekannt');
    checkDisplay(packages, seats);
    const contingent = trimSpace(v.contingent || '');
    if (contingent !== '' && !CONTINGENT_PATTERN.test(contingent)) {
      throw new LicenseError('contingent', 'Kontingent: Kennung:Anzahl, z. B. V-2026-01:5');
    }
    return {
      customer,
      isPrivate,
      type,
      months,
      days,
      updateMonths: updates,
      seats,
      // Ohne Häkchen ist die Liste in Go nil und steht als null in der Lizenz.
      packages: packages.length ? packages.slice() : null,
      contingent: contingent === '' ? null : { id: contingent.split(':')[0], total: Number(contingent.split(':')[1]) },
    };
  }

  function checkMode(kid) {
    if (!isTestKid(kid)) {
      throw new LicenseError('mode', 'Betriebsart test nur mit einem Testschlüssel (kid ' + TEST_KEY_PREFIX + '…); ' + kid + ' ist keiner');
    }
  }

  // ---------- Inhalt und Hülle der Lizenz ----------

  // buildPayload wie issue(): Ausstellung auf ganze Sekunden, gültig ab 24 h davor (N-5), Laufzeit
  // ab der Ausstellung. Die Felder stehen in der Reihenfolge von license.Payload.
  function buildPayload(input, req, now, idBytes) {
    if (!(idBytes instanceof Uint8Array) || idBytes.length !== 8) throw new Error('Lizenz-ID braucht 8 Zufallsbytes');
    const t = new Date(Math.floor(now.getTime() / 1000) * 1000);
    return {
      licenseId: 'L-' + kodierung.hex(idBytes),
      customer: input.customer,
      type: input.type,
      issued: t,
      validFrom: new Date(t.getTime() - CLOCK_TOLERANCE_MS),
      validUntil: input.type === TYPE_SUBSCRIPTION ? validUntilFor(t, input) : undefined,
      updatesUntil: input.type === TYPE_PERPETUAL && input.updateMonths > 0 ? addMonths(t, input.updateMonths) : undefined,
      installationId: req.installationId,
      features: req.features,
      seats: input.seats,
      packages: input.packages,
      contingent: input.contingent ? { id: input.contingent.id, total: input.contingent.total } : undefined,
    };
  }

  const ZERO_TIME = Date.parse('0001-01-01T00:00:00Z');

  // validatePayload wie Payload.validate.
  function validatePayload(p) {
    const zero = (d) => !d || d.getTime() === ZERO_TIME; // time.Time.IsZero
    const bad =
      p.licenseId === '' || p.customer === '' || !ID_PATTERN.test(p.installationId) || zero(p.validFrom) ||
      (p.type === TYPE_SUBSCRIPTION && !p.validUntil) ||
      (p.type === TYPE_PERPETUAL && p.validUntil) ||
      (p.type !== TYPE_SUBSCRIPTION && p.type !== TYPE_PERPETUAL) ||
      (p.validUntil && !(p.validUntil.getTime() > p.validFrom.getTime())) ||
      !(p.seats >= 1);
    if (bad) throw new LicenseError('content', MSG_CONTENT);
    for (const pkg of p.packages || []) {
      if (!PACKAGES.includes(pkg)) throw new LicenseError('content', MSG_CONTENT, 'Paket „' + pkg + '“');
    }
  }

  // encodeLicense wie license.Encode: sign(bytes) signiert genau die Bytes des Inhalts.
  async function encodeLicense(payload, kid, sign) {
    validatePayload(payload);
    const raw = kodierung.utf8(gojson.marshal(payload));
    const sig = await sign(raw);
    const text = gojson.marshalIndentFlat({
      format: LICENSE_FORMAT,
      kid,
      payload: kodierung.base64url(raw),
      sig: kodierung.base64url(new Uint8Array(sig)),
    });
    return { text, bytes: kodierung.utf8(text), payloadBytes: raw };
  }

  function decodePayload(text) {
    const f = gojson.fieldsOf(gojson.parse(text), ['licenseId', 'customer', 'type', 'issued', 'validFrom', 'validUntil',
      'updatesUntil', 'installationId', 'features', 'seats', 'packages', 'contingent']);
    const time = (key) => {
      const n = f.get(key);
      if (n === undefined || n.kind === 'null') return undefined;
      if (n.kind !== 'string') throw new gojson.JsonError(key + ': Text erwartet');
      const t = parseTime(n.value);
      if (!t) throw new gojson.JsonError(key + ': kein Zeitpunkt');
      return t.date;
    };
    let contingent;
    const c = f.get('contingent');
    if (c !== undefined && c.kind !== 'null') {
      const cf = gojson.fieldsOf(c, ['id', 'total']);
      contingent = { id: gojson.asString(cf.get('id')), total: gojson.asInt(cf.get('total')) };
    }
    return {
      licenseId: gojson.asString(f.get('licenseId')),
      customer: gojson.asString(f.get('customer')),
      type: gojson.asString(f.get('type')),
      issued: time('issued'),
      validFrom: time('validFrom'),
      validUntil: time('validUntil'),
      updatesUntil: time('updatesUntil'),
      installationId: gojson.asString(f.get('installationId')),
      features: gojson.asStringMap(f.get('features')),
      seats: gojson.asInt(f.get('seats')),
      packages: gojson.asStringList(f.get('packages')),
      contingent,
    };
  }

  // verifyLicense wie license.Verify: Größe, Hülle, Schlüssel, Signatur über die Bytes des Inhalts,
  // erst danach der Inhalt. keys: Map kid → öffentlicher Schlüssel (32 Bytes).
  async function verifyLicense(bytes, keys, subtle) {
    if (bytes.length > MAX_FILE_SIZE) throw new LicenseError('format', MSG_FORMAT);
    const text = decodeText(bytes);
    let env;
    try {
      const f = gojson.fieldsOf(gojson.parse(text), ['format', 'kid', 'payload', 'sig']);
      env = { format: gojson.asString(f.get('format')), kid: gojson.asString(f.get('kid')),
        payload: gojson.asString(f.get('payload')), sig: gojson.asString(f.get('sig')) };
    } catch (e) {
      if (!(e instanceof gojson.JsonError)) throw e;
      env = null;
    }
    if (!env || env.format !== LICENSE_FORMAT) {
      if (hasFormat(text, REQUEST_FORMAT)) throw new LicenseError('is_request', MSG_IS_REQUEST);
      throw new LicenseError('format', MSG_FORMAT);
    }
    const pub = keys.get(env.kid);
    if (!pub) throw new LicenseError('key', 'Lizenz ist mit einem unbekannten Schlüssel signiert');
    const msg = kodierung.fromBase64url(env.payload);
    const sig = kodierung.fromBase64url(env.sig);
    const key = await subtle.importKey('raw', pub, { name: 'Ed25519' }, false, ['verify']);
    if (!msg || !sig || !(await subtle.verify({ name: 'Ed25519' }, key, sig, msg))) {
      throw new LicenseError('signature', 'Signatur der Lizenz ist ungültig');
    }
    let p;
    try {
      p = decodePayload(decodeText(msg));
    } catch (e) {
      if (e instanceof LicenseError || e instanceof gojson.JsonError) throw new LicenseError('content', MSG_CONTENT);
      throw e;
    }
    validatePayload(p);
    return { kid: env.kid, payload: p, payloadBytes: msg };
  }

  // responseFileName wie license.ResponseFileName.
  function responseFileName(installationId, t) {
    return 'virtualtimer-license-response-' + installationId.slice(0, 8) + '-' + ymd(t) + '.json';
  }

  // ---------- Ausgabeprotokoll ----------

  // requestCreatedText wie time.Time.MarshalJSON von req.Created in licensectl: ohne Angabe der Nullwert
  // (0001-01-01T00:00:00Z), mit Bruchteil der Sekunde wie angegeben.
  function requestCreatedText(created) {
    if (!created) return '0001-01-01T00:00:00Z';
    const whole = new Date(Math.floor(created.date.getTime() / 1000) * 1000);
    const text = JSON.parse(gojson.marshal(whole));
    return created.frac ? text.slice(0, -1) + '.' + created.frac + 'Z' : text;
  }

  // sha256Hex: Lizenzprüfsumme wie license.Checksum (SHA-256 der signierten Payload-Bytes, hex klein).
  async function sha256Hex(bytes, subtle) {
    const d = new Uint8Array(await subtle.digest('SHA-256', bytes));
    return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  // ledgerLine wie die Zeile, die licensectl in der Betriebsart test schreibt (ledgerEntry), auch in
  // der Reihenfolge der Felder. Es fehlen issuedBy (Konto des Betriebssystems, im Browser unbekannt) und
  // licensectlVersion (kein licensectl). Bei Privatkäufern ohne Referenz (EF-11). Ab Aufgabe 466b
  // requestCreated, requestVersion, hardware (nur Positivliste) und licenseChecksum (ADR-0005 Nachtrag 460).
  function ledgerLine(payload, input, kid, req, checksum) {
    const known = req.hardware ? HARDWARE_NAMES.filter(([k]) => req.hardware.has(k)) : [];
    return gojson.marshal({
      time: payload.issued,
      licenseId: payload.licenseId,
      kid,
      customer: payload.customer,
      installationId: payload.installationId,
      reference: input.isPrivate || req.reference === '' ? undefined : req.reference,
      type: payload.type,
      validUntil: payload.validUntil,
      updatesUntil: payload.updatesUntil,
      seats: payload.seats,
      packages: payload.packages,
      contingent: input.contingent ? input.contingent.id : undefined,
      features: req.features && req.features.size > 0 ? req.features : undefined,
      mode: MODE_TEST,
      requestCreated: requestCreatedText(req.created),
      requestVersion: req.version === '' ? undefined : req.version,
      hardware: known.length > 0 ? new Map(known.map(([k]) => [k, req.hardware.get(k)])) : undefined,
      licenseChecksum: checksum,
    });
  }

  // readLedger liest die Zeilen wie readLedger in licensectl (nicht streng, eigene Datei); eine
  // beschädigte Zeile bricht ab, damit nichts an ein beschädigtes Protokoll angehängt wird.
  function readLedger(lines) {
    return lines.map((line, i) => {
      try {
        const v = JSON.parse(line);
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('kein Objekt');
        return v;
      } catch (e) {
        throw new LicenseError('ledger', 'Ausgabeprotokoll beschädigt in Zeile ' + (i + 1) + '; keine Lizenz ausgestellt');
      }
    });
  }

  // contingentUse zählt die verschiedenen Installationen eines Kontingents (checkContingent).
  function contingentUse(entries, id) {
    const seen = new Set();
    for (const e of entries) if (e.contingent === id) seen.add(e.installationId);
    return seen;
  }

  function checkContingent(entries, contingent, installationId) {
    if (!contingent) return;
    const seen = contingentUse(entries, contingent.id);
    if (!seen.has(installationId) && seen.size >= contingent.total) {
      throw new LicenseError('contingent_exhausted', 'Kontingent ' + contingent.id + ' erschöpft (' + seen.size + ' von ' + contingent.total + ' Installationen)');
    }
  }

  // issue stellt aus wie issue() in licensectl ohne die Buchung: Betriebsart, Kunde und Laufzeit
  // erneut prüfen, Inhalt bauen, signieren, selbst prüfen. Die Buchung (Kontingent, Protokoll) folgt
  // im Speicher in einem Schritt (speicher.js), erst danach gibt es die Datei.
  // key: { kid, publicRaw (32 Bytes), sign(bytes) → Signatur }.
  async function issue(key, req, input, opts) {
    checkMode(key.kid);
    if (!KID_PATTERN.test(key.kid)) throw new LicenseError('mode', 'Kennung ungültig');
    checkCustomer(input.customer, input.isPrivate);
    checkDisplay(input.packages, input.seats);
    if (input.type === TYPE_PERPETUAL && (input.updateMonths < 0 || input.updateMonths > MAX_MONTHS)) {
      throw new LicenseError('updates', 'Update-Zeitraum: 0 bis ' + MAX_MONTHS + ' Monate');
    }
    if (input.type === TYPE_SUBSCRIPTION && input.days) {
      if (!(Number.isInteger(input.days) && input.days >= 1 && input.days <= MAX_DAYS && input.months === 0)) throw new LicenseError('days', 'Laufzeit: 1 bis ' + MAX_DAYS + ' Tage');
    } else if (input.type === TYPE_SUBSCRIPTION && (input.months < 1 || input.months > MAX_MONTHS)) {
      throw new LicenseError('months', 'Laufzeit: 1 bis ' + MAX_MONTHS + ' Monate');
    }
    const payload = buildPayload(input, req, opts.now, opts.idBytes);
    const encoded = await encodeLicense(payload, key.kid, key.sign);
    try {
      await verifyLicense(encoded.bytes, new Map([[key.kid, key.publicRaw]]), opts.subtle);
    } catch (e) {
      throw new LicenseError('selfcheck', 'Selbstprüfung der Lizenz: ' + e.message);
    }
    return {
      payload,
      text: encoded.text,
      bytes: encoded.bytes,
      fileName: responseFileName(payload.installationId, payload.issued),
      ledgerLine: ledgerLine(payload, input, key.kid, req, await sha256Hex(encoded.payloadBytes, opts.subtle)),
    };
  }

  return {
    REQUEST_FORMAT,
    LICENSE_FORMAT,
    MAX_FILE_SIZE,
    MAX_SEATS,
    MAX_MONTHS,
    MAX_DAYS,
    MAX_CUSTOMER,
    PACKAGES,
    PACKAGE_NAMES,
    PACKAGE_DISPLAY,
    HARDWARE_NAMES,
    KID_PATTERN,
    LicenseError,
    trimSpace,
    isTestKid,
    parseTime,
    addMonths,
    validUntilFor,
    parseRequest,
    hardwareRows,
    wishesText,
    termMonths,
    typeText,
    packagesText,
    prefill,
    checkForm,
    checkCustomer,
    checkMode,
    buildPayload,
    validatePayload,
    encodeLicense,
    verifyLicense,
    responseFileName,
    ledgerLine,
    readLedger,
    contingentUse,
    checkContingent,
    issue,
  };
});
