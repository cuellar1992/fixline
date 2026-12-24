// Pruebas del tipo de update (Sección 9 de fixline.user.js). Sin dependencias:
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
    extract('const TYPES = [', 'const LABELS =') +
    extract('function typeFromText', 'async function readType') +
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
