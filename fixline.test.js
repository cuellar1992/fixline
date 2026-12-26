// Pruebas del tipo de update y del asunto (Sección 10) de fixline.user.js. Sin dependencias:
//   node --test
// El userscript no exporta nada, así que se extrae su código tal cual: si se
// renombran estas piezas, la prueba falla al cargar en vez de pasar en falso.
// Repo público: en las frases no van nombres de clientes, terminales ni buques.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'fixline.user.js'), 'utf8');

function extract(from, to) {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `No se encontró "${from}" … "${to}" en fixline.user.js`);
    return source.slice(start, end);
}

const detectType = new Function(
    extract('const TYPES = [', '// SECTION 9') +
    'return detectType;'
)();

const DRAFT = ' Departure Draft: Fwd: 7.10 m Aft: 8.20 m';

const CASES = [
    // [saludo, tipo esperado]
    ['Please find below pre-arrival updates for subject vessel discharging at Port, Berth-2 to Terminal.', 'pre-arrival'],
    ['Please find below Pre arrival update for subject vessel', 'pre-arrival'],
    ['Please see below prearrival update for subject vessel', 'pre-arrival'],
    ['Please find below pre\u2013arrival updates for subject vessel', 'pre-arrival'],
    ['Please find below arrival update for subject vessel discharging', 'arrival'],
    ['Please find below initial update for subject vessel', 'initial'],
    ['Please find below berthing prospects prior arrival', 'berthing'],
    ['Please find below discharge updates for subject vessel', 'discharge'],
    ['Please find below departure updates and Provisional Figures', 'departure'],
    ['Please find below loading update for subject vessel', 'loading'],
    ['Please find below provisional figures for subject vessel', 'figures'],
    // El calado de salida corrige un saludo viejo, salvo antes de arribar.
    ['Please find below discharge updates for subject vessel.' + DRAFT, 'departure'],
    ['Please find below arrival updates for subject vessel.' + DRAFT, 'departure'],
    ['Please find below pre-arrival updates for subject vessel.' + DRAFT, 'pre-arrival'],
    ['Please find below berthing prospects for subject vessel.' + DRAFT, 'berthing'],
    // Lo no reconocido no se adivina.
    ['Please find attached the documents for subject vessel', ''],
    ['Vessel arrival was delayed', ''],
];

for (const [text, expected] of CASES) {
    test(`${expected || '(sin tipo)'} ← ${text}`, () => assert.equal(detectType(text), expected));
}

const subjectForType = new Function(
    extract('const DEFAULT_SUBJECT_PREFIX', 'whenReady(') + 'return subjectForType;'
)();

const REST = ' Vessel / Port, Berth-2 / Terminal / Client / Discharge / 123-26-00001';

const SUBJECTS = [
    // [comienzo, tipo, comienzo esperado]
    ['AmSpec Update:', 'discharge', 'Discharge Update:'],
    ['AmSpec Update:', 'berthing', 'Pre-Arrival Update:'],
    ['AmSpec Update:', 'pre-arrival', 'Pre-Arrival Update:'],
    ['AmSpec Update:', 'figures', 'Provisional Figures:'],
    ['AmSpec Update:', '', 'AmSpec Update:'],
    // Guardado con el tipo anterior y saludo cambiado después.
    ['Arrival Update:', 'departure', 'Departure Update:'],
    ['Departure Update:', 'departure', 'Departure Update:'],
    ['Arrival Update:', '', 'AmSpec Update:'],
    // Otros comienzos no se tocan.
    ['CLIENT REF: 123 / AMSPEC UPDATE', 'arrival', 'CLIENT REF: 123 / AMSPEC UPDATE'],
    ['URGENT - Arrival Update:', 'departure', 'URGENT - Arrival Update:'],
    ['', 'arrival', ''],
];

for (const [before, type, after] of SUBJECTS) {
    test(`asunto "${before}" + ${type || '(sin tipo)'} → "${after}"`, () => {
        assert.equal(subjectForType(before + REST, type), after + REST);
    });
}
