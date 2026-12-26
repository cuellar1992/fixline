// ==UserScript==
// @name         Fix Line Breaks - AMSPEC
// @namespace    http://tampermonkey.net/
// @version      4.31
// @description  Limpieza de nodos de texto basura + conversión de zona horaria a Sydney + Import Table de varias tablas (una sección por título) + Import Update (Operation Details/Timings) + asunto según el tipo de update + modo oscuro
// @match        https://update.amspec.group/*
// @grant        none
// @run-at       document-start
// @updateURL    https://raw.githubusercontent.com/cuellar1992/fixline/main/fixline.user.js
// @downloadURL  https://raw.githubusercontent.com/cuellar1992/fixline/main/fixline.user.js
// ==/UserScript==

// ─────────────────────────────────────────────────────────────────────────
// SECTION 0: ARRANQUE
// El script corre en document-start para que no se vea la página sin arreglar: la
// lista de selection.php se oculta hasta que la Sección 9 arma las columnas, y el
// modo oscuro (Sección 7) se aplica ya. Las demás secciones esperan a que el HTML
// esté completo y a que corran los DOMContentLoaded de la página (setTimeout),
// como con document-idle.
// ─────────────────────────────────────────────────────────────────────────

// Hoja sin elemento <style>: en document-start puede no existir ni <html>.
const listHideSheet = new CSSStyleSheet();

function whenReady(section) {
    if (document.readyState !== 'loading') { section(); return; }
    document.addEventListener('DOMContentLoaded', () => setTimeout(section));
}

if (window.location.pathname.endsWith('/selection.php') && document.readyState === 'loading') {
    // La animación es el seguro: si algo falla, la lista aparece sola a los 5 s.
    listHideSheet.replaceSync(`
        .document-list { visibility: hidden; animation: amspec-list-reveal 0s 5s forwards; }
        @keyframes amspec-list-reveal { to { visibility: visible; } }
    `);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, listHideSheet];
}

whenReady(function() {
    'use strict';

    // ─────────────────────────────────────────────────────────────────────────
    // SECCIÓN 1: LIMPIEZA DE NODOS DE TEXTO
    // Elimina espacios/saltos de línea basura del servidor en divs editables
    // ─────────────────────────────────────────────────────────────────────────

    // Fuente por defecto del contenido según la propia página (normalizeStyles /
    // spantextareas de edit.php).
    const DEFAULT_FONT_FAMILY = 'Aptos, sans-serif';
    const DEFAULT_FONT_SIZE = '11pt';

    // Elementos que cortan la línea: el espacio pegado a ellos no se ve en HTML
    // normal pero sí con white-space: pre-wrap.
    const LINE_BREAKERS = /^(BR|DIV|P|TABLE|TBODY|THEAD|TFOOT|TR|TD|TH|UL|OL|LI|H[1-6]|BLOCKQUOTE|PRE)$/;

    // true si `textNode` es lo primero (dir = 'previous') o lo último
    // (dir = 'next') de su línea dentro de `root`: entre él y el borde de la
    // línea solo hay texto en blanco o fronteras de elementos inline.
    function atLineEdge(textNode, root, dir) {
        const sibling = dir + 'Sibling';
        let n = textNode;
        while (n && n !== root) {
            let s = n[sibling];
            while (s && s.nodeType === Node.TEXT_NODE && !/[^ \t\r\n\f]/.test(s.nodeValue)) s = s[sibling];
            if (s) return s.nodeType === Node.ELEMENT_NODE && LINE_BREAKERS.test(s.tagName);
            n = n.parentNode;
            if (n === root || (n && LINE_BREAKERS.test(n.tagName))) return true;
        }
        return true;
    }

    // Quita el espacio basura que entrega el servidor (saltos de línea e
    // indentación entre etiquetas), que con pre-wrap se vería. Solo recorta en
    // los bordes de cada línea: el espacio entre palabras separadas por
    // etiquetas inline (`Vessel <b>X</b> arrived`) es contenido y se conserva.
    function deepClean(node) {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, null, false);
        const edits = [];
        let textNode;
        while ((textNode = walker.nextNode())) {
            edits.push({
                node: textNode,
                start: atLineEdge(textNode, node, 'previous'),
                end: atLineEdge(textNode, node, 'next'),
            });
        }
        // Decidir todo antes de modificar: los vecinos en blanco cuentan como
        // estaban en el original.
        edits.forEach(({ node: t, start, end }) => {
            // En los extremos del nodo, el blanco con salto/tab es indentación del
            // servidor: reducirlo a un espacio. Los \n internos son saltos reales
            // (normalizeBreaks los pasa a <br>) y se dejan.
            let v = t.nodeValue
                .replace(/^\s*[\r\n\t]\s*/, ' ')
                .replace(/\s*[\r\n\t]\s*$/, ' ');
            // Sin \s: incluye &nbsp;, que es la sangría que puso el usuario.
            if (start) v = v.replace(/^[ \t\r\n\f]+/, '');
            if (end) v = v.replace(/[ \t\r\n\f]+$/, '');
            if (v === '' && t.nodeValue !== '') {
                t.parentNode && t.parentNode.removeChild(t);
            } else if (v !== t.nodeValue) {
                t.nodeValue = v;
            }
        });
    }

    // Envuelve cada línea (texto separado por <br>) en un <div> de bloque.
    // El servidor entrega el contenido como nodos de texto + <br> sueltos en la
    // RAÍZ del contenteditable. Chrome maneja mal Backspace/Delete sobre esa
    // estructura plana: colapsa TODO el contenido en un único <span> con
    // font-family (borra todo el texto y cambia la fuente). Dando estructura de
    // bloque (<div> por línea) la edición nativa funciona normal. En el envío,
    // normalizeBreaks reconvierte los <div> a <br> para el servidor.
    function structureLines(container) {
        const lines = [];
        let current = [];
        Array.from(container.childNodes).forEach(node => {
            if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
                lines.push(current);
                current = [];
            } else {
                current.push(node);
            }
        });
        lines.push(current);

        const fragment = document.createDocumentFragment();
        lines.forEach(nodes => {
            const line = document.createElement('div');
            if (nodes.length === 0) {
                line.appendChild(document.createElement('br'));
            } else {
                nodes.forEach(n => line.appendChild(n));
            }
            fragment.appendChild(line);
        });

        container.innerHTML = '';
        container.appendChild(fragment);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SECCIÓN 2: FIX DE EDITOR CONTENTEDITABLE
    // Aplica limpieza, estilos y manejo de paste en divs .textareafalse
    // ─────────────────────────────────────────────────────────────────────────

    // La página guarda su propio historial de deshacer (historyStack) al recibir
    // 'input'. Los cambios hechos por código no lo disparan: sin avisar, Ctrl+Z
    // salta a un estado anterior y se lleva también lo que no se quería deshacer.
    function notifyInput(div, inputType) {
        div.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }));
    }

    // Prepara el HTML del portapapeles para el pegado de la página, que conserva
    // el formato pero: descarta <strong>/<em> (solo admite <b>/<i>) y deja los
    // saltos de línea del código fuente (Outlook corta las líneas largas), que con
    // pre-wrap se verían y se guardarían como saltos reales.
    function cleanClipboardHtml(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        [['strong', 'b'], ['em', 'i']].forEach(([from, to]) => {
            doc.querySelectorAll(from).forEach(el => {
                const renamed = doc.createElement(to);
                if (el.hasAttribute('style')) renamed.setAttribute('style', el.getAttribute('style'));
                if (el.className) renamed.className = el.className;
                while (el.firstChild) renamed.appendChild(el.firstChild);
                el.replaceWith(renamed);
            });
        });

        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        const textNodes = [];
        while (walker.nextNode()) textNodes.push(walker.currentNode);
        textNodes.forEach(t => {
            if (t.parentNode.nodeName === 'STYLE') return;
            if (!keepsWhitespace(t)) {
                t.nodeValue = t.nodeValue.replace(/[ \t\r\n\f]+/g, ' ');
            } else if (/[^ \t\r\n\f]/.test(t.nodeValue)) {
                // La sangría pasa a &nbsp; para que deepClean no la recorte.
                const startsLine = atLineEdge(t, doc.body, 'previous');
                const parts = t.nodeValue.split(/\r?\n/).map((part, i) =>
                    i || startsLine ? part.replace(/^ +/, m => '\u00a0'.repeat(m.length)) : part);
                t.replaceWith(...parts.flatMap((part, i) => i ? [doc.createElement('br'), part] : [part]));
            }
        });
        // Ya aplicado al texto: en el editor manda su propio pre-wrap.
        doc.body.querySelectorAll('[style]').forEach(el => {
            el.style.removeProperty('white-space');
            if (!el.getAttribute('style')) el.removeAttribute('style');
        });
        deepClean(doc.body);
        splitIntoLines(doc);
        return doc.documentElement.outerHTML;
    }

    // Deja el cuerpo pegado como un <div> por línea. Un mensaje copiado de otro
    // update llega envuelto en una tabla de una celda, con <p> dentro de <span>:
    // pegado así es un solo bloque, y Backspace en la línea de abajo selecciona la
    // tabla y borra el mensaje entero. Las tablas de datos y las listas no se tocan.
    function splitIntoLines(doc) {
        const CONTAINERS = /^(DIV|P|H[1-6]|BLOCKQUOTE|PRE|SECTION|ARTICLE|HEADER|FOOTER|MAIN|CENTER|ADDRESS)$/;
        const INHERITED = ['font-weight', 'font-style', 'text-decoration', 'color', 'background-color'];
        const lines = [];
        let line = null;      // { el, clones } de la línea abierta
        let sawBoundary = false;

        const closeLine = () => { line = null; };
        const openLine = block => {
            if (line) return;
            const el = block ? block.cloneNode(false) : doc.createElement('div');
            line = { el, clones: new Map() };
            lines.push(el);
        };
        const append = (node, block, wrappers) => {
            openLine(block);
            let target = line.el;
            wrappers.forEach(w => {
                if (!line.clones.has(w)) {
                    line.clones.set(w, w.cloneNode(false));
                    target.appendChild(line.clones.get(w));
                }
                target = line.clones.get(w);
            });
            target.appendChild(node.cloneNode(true));
        };
        // El estilo de un contenedor pasa a sus líneas como <span>/<b>.
        const styleWrapper = el => {
            if (/^H[1-6]$/.test(el.tagName)) return [doc.createElement('b')];
            const span = doc.createElement('span');
            INHERITED.forEach(prop => {
                const value = el.style.getPropertyValue(prop);
                if (value) span.style.setProperty(prop, value);
            });
            return span.getAttribute('style') ? [span] : [];
        };

        const visit = (node, block, wrappers) => {
            if (node.nodeType === Node.TEXT_NODE) {
                if (line || /[^ \t\r\n\f]/.test(node.nodeValue)) append(node, block, wrappers);
                return;
            }
            if (node.nodeType !== Node.ELEMENT_NODE || /^(STYLE|SCRIPT|META|LINK)$/.test(node.tagName)) return;
            if (node.tagName === 'BR') {
                if (node.className === 'Apple-interchange-newline') return;
                sawBoundary = true;
                if (!line) append(node, block, []);
                closeLine();
                return;
            }
            const layoutTable = node.tagName === 'TABLE' && node.querySelectorAll('td, th').length === 1;
            if (layoutTable || CONTAINERS.test(node.tagName)) {
                sawBoundary = true;
                closeLine();
                const inner = layoutTable ? node.querySelector('td, th') : node;
                const isParagraph = /^(DIV|P)$/.test(inner.tagName) &&
                    !inner.querySelector('div, p, table, ul, ol, h1, h2, h3, h4, h5, h6, blockquote, pre');
                const next = isParagraph ? wrappers : wrappers.concat(styleWrapper(inner));
                Array.from(inner.childNodes).forEach(n => visit(n, isParagraph ? inner : null, next));
                closeLine();
                return;
            }
            if (/^(TABLE|UL|OL)$/.test(node.tagName)) {
                sawBoundary = true;
                closeLine();
                lines.push(node.cloneNode(true));
                return;
            }
            if (!node.firstChild) {
                if (node.tagName === 'IMG') append(node, block, wrappers);
                return;
            }
            Array.from(node.childNodes).forEach(n => visit(n, block, wrappers.concat(node)));
        };
        Array.from(doc.body.childNodes).forEach(n => visit(n, null, []));

        // Un trozo dentro de una línea se queda inline: se pega en el cursor.
        if (!sawBoundary) return;
        const isBlank = el => !/[^ \t\r\n\f\u00a0]/.test(el.textContent) && !/^(TABLE|UL|OL)$/.test(el.tagName) && !el.querySelector('img');
        while (lines.length > 1 && isBlank(lines[lines.length - 1])) lines.pop();
        // Una sola línea (p.ej. una celda de Excel) también se pega en el cursor.
        const single = lines.length === 1 && /^(DIV|P)$/.test(lines[0].tagName) && !lines[0].className;
        const styles = Array.from(doc.body.querySelectorAll('style'));
        doc.body.replaceChildren(...styles, ...(single ? Array.from(lines[0].childNodes) : lines));
    }

    // true si el origen mostraba los espacios y saltos de `textNode` tal cual
    // (<pre>, o texto copiado de un editor con pre-wrap como este mismo).
    function keepsWhitespace(textNode) {
        for (let el = textNode.parentElement; el; el = el.parentElement) {
            const ws = el.style.whiteSpace || el.style.whiteSpaceCollapse;
            if (ws) return /pre|break-spaces/.test(ws);
            if (el.tagName === 'PRE') return true;
        }
        return false;
    }

    function applyEditFix() {
        document.querySelectorAll('.textareafalse[contenteditable="true"]').forEach(div => {
            if (div.dataset.fixApplied) return;

            deepClean(div);

            if (div.innerHTML.trim() === "") {
                div.innerHTML = "<br>";
            }

            // Dar estructura de bloque (<div> por línea) para evitar el colapso
            // catastrófico de Chrome al borrar sobre <br> sueltos en la raíz.
            structureLines(div);

            // El historial de la página arrancó con el contenido sin estructurar:
            // deshacer hasta el inicio devolvería esa estructura plana.
            if (Array.isArray(div.historyStack) && div.historyStack.length === 1) {
                div.historyStack[0].content = div.innerHTML;
            }

            div.dataset.fixApplied = "true";
            div.style.whiteSpace = "pre-wrap";
            div.style.wordBreak = "break-word";
            // Forzar color de caret visible: por defecto hereda currentColor (color de
            // texto). Si se aplica fuente blanca/clara, el caret se vuelve invisible
            // sobre el fondo blanco. Fijarlo independiente del color de texto.
            div.style.caretColor = "#333";
            // La página da a todo el contenido Aptos 11pt: normalizeStyles() lo pone
            // en cada elemento y spantextareas() envuelve en un <span> Aptos el texto
            // que se escribe suelto en la raíz. El texto suelto (que llega del
            // servidor así, o que queda dentro de nuestros <div> de línea, donde
            // spantextareas ya no actúa) heredaba el Calibri del CSS del editor y se
            // veía más chico. Igualar la fuente heredada al default de la página.
            // Es solo el estilo del contenedor: preparetextarea envía innerHTML.
            div.style.fontFamily = DEFAULT_FONT_FAMILY;
            div.style.fontSize = DEFAULT_FONT_SIZE;

            // Devuelve el <div> de línea (hijo directo de `div`) que contiene `node`,
            // subiendo por los ancestros. Usado por el paste handler y por el guard
            // de selección multilínea para saber en qué línea cae el cursor.
            function lineDivOf(node) {
                let n = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
                while (n && n.parentNode !== div) n = n.parentNode;
                return n;
            }

            // Da contenido "editable" a una línea vacía (nodo de texto vacío colapsa
            // a altura cero en algunos casos) — mismo criterio que structureLines().
            function fillLine(lineEl, text) {
                lineEl.appendChild(text ? document.createTextNode(text) : document.createElement("br"));
            }

            // true si `node` está dentro de una tabla o lista anidada en el editor.
            // Ahí un <div> raíz NO es una línea: puede contener el mensaje entero.
            function inNestedBlock(node) {
                const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentNode;
                const block = el && el.closest("table, ul, ol");
                return !!block && div.contains(block);
            }

            // Con formato pega la página (relayPaste); el texto plano se pega aquí,
            // porque la página deja los \n sueltos dentro de una sola línea.
            let relaying = false;
            div.addEventListener("paste", function(e) {
                if (relaying) return;
                e.preventDefault();
                e.stopImmediatePropagation();

                const data = e.clipboardData || window.clipboardData;
                const text = data.getData("text/plain");
                const html = data.getData("text/html");
                if ((!text && !html) || !window.getSelection().rangeCount) return;
                if (!html || !relayPaste(html, text)) {
                    if (!text) return;
                    pasteText(text);
                }
                notifyInput(div, "insertFromPaste");
            }, true);

            // Reenvía el pegado a la página con el HTML ya limpio. Devuelve false si
            // la página no lo atendió, para pegar al menos el texto.
            function relayPaste(html, text) {
                const clipboardData = new DataTransfer();
                clipboardData.setData("text/html", cleanClipboardHtml(html));
                clipboardData.setData("text/plain", text);

                // Borrar antes la selección: la página, si cruza varias líneas, deja
                // sin unir las dos mitades alrededor de lo pegado.
                if (!deleteAcrossLines()) window.getSelection().getRangeAt(0).deleteContents();
                if (!div.firstChild) {
                    const lineDiv = document.createElement("div");
                    fillLine(lineDiv, "");
                    div.appendChild(lineDiv);
                    window.getSelection().collapse(lineDiv, 0);
                }

                const relayed = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
                relaying = true;
                try {
                    div.dispatchEvent(relayed);
                } finally {
                    relaying = false;
                }
                return relayed.defaultPrevented;
            }

            function pasteText(text) {
                const sel = window.getSelection();
                const range = sel.getRangeAt(0);
                range.deleteContents();

                const lines = text.split(/\r?\n/);

                if (div.childNodes.length === 0) {
                    // El campo quedó completamente vacío (p.ej. Ctrl+A + pegar reemplaza
                    // todo el contenido de una vez: deleteContents() sobre esa selección
                    // deja `div` sin hijos). No hay ningún <div> de línea existente para
                    // partir — crear uno nuevo por línea directamente bajo `div`.
                    const fragment = document.createDocumentFragment();
                    lines.forEach(line => {
                        const lineDiv = document.createElement("div");
                        fillLine(lineDiv, line);
                        fragment.appendChild(lineDiv);
                    });
                    div.appendChild(fragment);

                    const lastLineDiv = div.lastChild;
                    const caretRange = document.createRange();
                    if (lastLineDiv.firstChild.nodeName === "BR") {
                        caretRange.setStartBefore(lastLineDiv.firstChild);
                    } else {
                        caretRange.setStart(lastLineDiv.firstChild, lastLineDiv.firstChild.length);
                    }
                    caretRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(caretRange);
                    return;
                }

                if (lines.length === 1) {
                    // Una sola línea: no cruza límites de <div>, insertar inline basta.
                    const textNode = document.createTextNode(lines[0]);
                    range.insertNode(textNode);
                    range.setStartAfter(textNode);
                    range.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    return;
                }

                // Pegado multilínea: partir el <div> de línea actual en un <div> por
                // línea pegada. Insertar <br> sueltos aquí (como antes) dejaría todo el
                // contenido dentro de UN solo <div>, la estructura plana que
                // structureLines() existe justamente para evitar (ver su comentario más
                // abajo) — y que reintroduce el riesgo de colapso catastrófico de Chrome
                // al editar sobre ese <div>.
                let lineDiv = lineDivOf(range.startContainer);
                if (!lineDiv || inNestedBlock(range.startContainer)) {
                    // Sin <div> de línea, o cursor dentro de una tabla/lista (contenido
                    // pegado como HTML que llega envuelto en <table><td>): partir el
                    // <div> raíz clonaría la tabla. Insertar texto+<br> en el sitio, que
                    // además hereda el estilo del <span> donde está el cursor.
                    const fragment = document.createDocumentFragment();
                    lines.forEach((line, i) => {
                        fragment.appendChild(document.createTextNode(line));
                        if (i < lines.length - 1) fragment.appendChild(document.createElement("br"));
                    });
                    const lastNode = fragment.lastChild;
                    range.insertNode(fragment);
                    if (lastNode) {
                        range.setStartAfter(lastNode);
                        range.collapse(true);
                    }
                    sel.removeAllRanges();
                    sel.addRange(range);
                    return;
                }

                // Separar el contenido de lineDiv en "antes del cursor" (se queda en
                // lineDiv) y "después del cursor" (pasa a la última línea nueva).
                const afterRange = document.createRange();
                afterRange.setStart(range.startContainer, range.startOffset);
                afterRange.setEndAfter(lineDiv.lastChild);
                const afterFragment = afterRange.extractContents();

                // Si lineDiv quedó vacío (línea en blanco, placeholder <br>), limpiarlo
                // antes de escribir la primera línea pegada.
                if (lineDiv.childNodes.length === 1 && lineDiv.firstChild.nodeName === "BR") {
                    lineDiv.innerHTML = "";
                }
                lineDiv.appendChild(document.createTextNode(lines[0]));

                let insertAfter = lineDiv;
                for (let i = 1; i < lines.length - 1; i++) {
                    const newLineDiv = document.createElement("div");
                    fillLine(newLineDiv, lines[i]);
                    insertAfter.parentNode.insertBefore(newLineDiv, insertAfter.nextSibling);
                    insertAfter = newLineDiv;
                }

                const lastLineDiv = document.createElement("div");
                const lastTextNode = document.createTextNode(lines[lines.length - 1]);
                lastLineDiv.appendChild(lastTextNode);
                if (afterFragment.childNodes.length) lastLineDiv.appendChild(afterFragment);
                insertAfter.parentNode.insertBefore(lastLineDiv, insertAfter.nextSibling);

                const caretRange = document.createRange();
                caretRange.setStart(lastTextNode, lastTextNode.length);
                caretRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(caretRange);
            }

            // Borra la selección si cruza más de una línea y deja el cursor en el punto
            // de unión. Devuelve false, sin tocar nada, si no las cruza.
            function deleteAcrossLines() {
                const sel = window.getSelection();
                if (!sel.rangeCount) return false;
                const range = sel.getRangeAt(0);
                if (range.collapsed) return false; // sin selección: el manejo nativo (incl. Backspace en límite de línea) ya funciona bien

                const startLine = lineDivOf(range.startContainer);
                const endLine = lineDivOf(range.endContainer);
                if (!startLine || !endLine || startLine === endLine) return false; // selección dentro de una sola línea: comportamiento nativo OK

                // La selección cruza más de un <div> de línea (p.ej. triple-click que se
                // extiende al <div> siguiente en vez de pararse en el límite del bloque).
                // El manejo nativo de contentEditable en ese caso fusiona los <div> de
                // forma inconsistente — a veces sin dejar separador alguno entre las dos
                // líneas — perdiendo el límite. Borramos a mano con rangos (conserva
                // negrita, spans y tablas; reconstruir con texto plano aplanaba el
                // mensaje entero cuando venía envuelto en <table>); quien llama inserta
                // después, ya con la selección colapsada.

                // El triple-click de Chrome a veces extiende la selección hasta el
                // inicio literal del <div> siguiente SIN seleccionar ningún carácter
                // suyo (endOffset apunta a la posición 0 de esa línea). Si tratáramos
                // eso como "línea final realmente seleccionada", su texto se pegaría
                // sin separador al reemplazar — justo el bug que se intenta evitar.
                // Detectarlo y, en ese caso, dejar endLine intacta.
                const endProbe = document.createRange();
                endProbe.setStart(endLine, 0);
                endProbe.setEnd(range.endContainer, range.endOffset);
                const endLineUntouched = endProbe.toString() === "";

                const delRange = range.cloneRange();
                if (endLineUntouched) {
                    delRange.setEnd(div, Array.prototype.indexOf.call(div.childNodes, endLine));
                }
                delRange.deleteContents();
                // deleteContents() deja el rango en el ancestro común (la raíz) cuando la
                // selección sale de una tabla; el nodo de inicio sobrevive truncado, así
                // que volver a su posición original deja el cursor dentro de la línea.
                delRange.setStart(range.startContainer, range.startOffset);
                delRange.collapse(true);

                // Fusionar lo que quedó de endLine en el punto del cursor.
                if (!endLineUntouched && endLine.parentNode === div) {
                    const rest = document.createDocumentFragment();
                    while (endLine.firstChild) rest.appendChild(endLine.firstChild);
                    div.removeChild(endLine);
                    const onlyPlaceholder = rest.childNodes.length === 1 && rest.firstChild.nodeName === "BR";
                    if (rest.childNodes.length && !onlyPlaceholder) {
                        delRange.insertNode(rest);
                        delRange.collapse(true);
                    }
                }

                if (!startLine.textContent && !startLine.querySelector("br, img, table")) {
                    startLine.innerHTML = "";
                    fillLine(startLine, "");
                    delRange.setStartBefore(startLine.firstChild);
                    delRange.collapse(true);
                }

                sel.removeAllRanges();
                sel.addRange(delRange);
                return true;
            }

            // Tecla muerta (´ + a) o IME: su beforeinput no se puede cancelar, así que
            // insertar ahí duplicaba el acento. Borrar antes de que empiece la
            // composición y dejar que el navegador escriba.
            div.addEventListener("compositionstart", deleteAcrossLines);

            div.addEventListener("beforeinput", function(e) {
                if (e.isComposing || e.inputType === "insertCompositionText") return;
                // Solo escritura/borrado. Formato (Ctrl+B, etc.) y deshacer van nativos:
                // antes se interceptaban también y borraban el texto seleccionado.
                if (!/^(insert|delete)/.test(e.inputType)) return;
                if (!deleteAcrossLines()) return;
                e.preventDefault();

                if (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak") {
                    document.execCommand(e.inputType);
                } else if (e.inputType.startsWith("insert") && e.data) {
                    document.execCommand("insertText", false, e.data);
                }
                notifyInput(div, e.inputType);
            });
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SECCIÓN 3: INTERCEPCIÓN DE ENVÍO AL SERVIDOR
    // Parchea window.preparetextarea para normalizar <br> → \n antes de enviar
    // ─────────────────────────────────────────────────────────────────────────

    // Normaliza bloques <div>/<p> → <br> conservando formato inline
    // (<b>, <i>, <u>, <span style>, <a>...). Reemplaza el antiguo innerText,
    // que aplanaba todo y borraba negrita/fuente al enviar.
    const BLOCK_TAGS = /^(DIV|P|TABLE|UL|OL|H[1-6]|BLOCKQUOTE|PRE)$/;

    // Último hijo que se ve (ignora comentarios y texto solo-espacios).
    function lastRendered(node) {
        let n = node.lastChild;
        while (n && (n.nodeType === Node.COMMENT_NODE ||
                     (n.nodeType === Node.TEXT_NODE && !n.nodeValue.trim()))) {
            n = n.previousSibling;
        }
        return n;
    }

    // true si el contenido de `node` termina en un bloque (p.ej. una tabla):
    // lo que venga después ya empieza en línea nueva sin necesidad de <br>.
    function endsWithBlock(node) {
        let n = node;
        while (n && n.nodeType === Node.ELEMENT_NODE) {
            if (BLOCK_TAGS.test(n.tagName)) return true;
            n = lastRendered(n);
        }
        return false;
    }

    function normalizeBreaks(container) {
        // 1) Desenvolver en <br> + contenido inline SOLO los <div>/<p> de línea de la
        // raíz (los que crea structureLines o Chrome al pulsar Enter). Los bloques
        // anidados (<p> dentro de la tabla de un update pegado como HTML) se dejan
        // tal cual: el servidor los entrega y renderiza bien, y convertirlos
        // volvía visibles <p> de altura 0 y <br> finales de bloque, añadiendo
        // saltos de línea en la vista previa que la edición no tenía.
        //
        // `open` = hay una línea empezada que necesita un <br> antes de la siguiente.
        // Tras un bloque (tabla) o un <br> ya estamos a inicio de línea.
        let open = false;
        Array.from(container.childNodes).forEach(node => {
            if (node.nodeType === Node.COMMENT_NODE ||
                (node.nodeType === Node.TEXT_NODE && !node.nodeValue.trim())) return;
            if (node.nodeType !== Node.ELEMENT_NODE) { open = true; return; }
            if (node.tagName === 'BR') { open = false; return; }
            if (node.tagName !== 'DIV' && node.tagName !== 'P') {
                open = !endsWithBlock(node);
                return;
            }

            const block = node;

            // Un <br> al final de un bloque no se ve; desenvuelto sí. Quitarlo.
            let tail = lastRendered(block);
            while (tail && tail.nodeType === Node.ELEMENT_NODE &&
                   tail.tagName !== 'BR' && !BLOCK_TAGS.test(tail.tagName)) {
                tail = lastRendered(tail);
            }
            const onlyBr = block.childNodes.length === 1 && block.firstChild === tail;
            if (tail && tail.nodeName === 'BR' && !onlyBr) tail.parentNode.removeChild(tail);

            const emptyLine = !block.textContent && !block.querySelector('img, table');

            if (open) container.insertBefore(document.createElement('br'), block);

            if (emptyLine) {
                // La línea vacía queda representada por el <br> que la cierre.
                container.removeChild(block);
                open = true;
            } else {
                const last = lastRendered(block);
                open = !(last && endsWithBlock(last));
                while (block.firstChild) container.insertBefore(block.firstChild, block);
                container.removeChild(block);
            }
        });

        // 2) Convertir cualquier salto de línea literal (\n) restante en <br>
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null, false);
        const textNodes = [];
        let tn;
        while (tn = walker.nextNode()) {
            if (tn.nodeValue.indexOf('\n') >= 0) textNodes.push(tn);
        }
        textNodes.forEach(node => {
            const fragment = document.createDocumentFragment();
            const parts = node.nodeValue.split('\n');
            parts.forEach((part, i) => {
                fragment.appendChild(document.createTextNode(part));
                if (i < parts.length - 1) fragment.appendChild(document.createElement('br'));
            });
            node.parentNode.replaceChild(fragment, node);
        });

        // 3) La sangría escrita en el editor son espacios normales (pre-wrap), que en
        // el correo no se ven y deepClean quita al reabrir. Como &nbsp; se conserva.
        const indentWalker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null, false);
        while ((tn = indentWalker.nextNode())) {
            if (/^ +[^ \t\r\n\f]/.test(tn.nodeValue) && atLineEdge(tn, container, 'previous')) {
                tn.nodeValue = tn.nodeValue.replace(/^ +/, m => '\u00a0'.repeat(m.length));
            }
        }

        // 4) El texto que quedó suelto en la raíz (al desenvolver las líneas) no
        // tiene fuente propia: en el documento guardado se vería con otra fuente
        // que el resto. Envolverlo en el mismo <span> Aptos 11pt que crea la
        // página (spantextareas) al escribir en la raíz. Lo mismo para los elementos
        // inline sin fuente (los títulos <b> de Import Update): quedarían distintos
        // del texto que los rodea. Lo que ya trae fuente o tamaño se respeta.
        Array.from(container.childNodes).forEach(node => {
            if (node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'BR' &&
                !BLOCK_TAGS.test(node.tagName) && node.textContent.trim()) {
                if (!node.style.fontFamily && !node.hasAttribute('face')) node.style.fontFamily = DEFAULT_FONT_FAMILY;
                if (!node.style.fontSize && !node.hasAttribute('size')) node.style.fontSize = DEFAULT_FONT_SIZE;
                return;
            }
            if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue.trim()) return;
            const span = document.createElement('span');
            span.style.fontFamily = DEFAULT_FONT_FAMILY;
            span.style.fontSize = DEFAULT_FONT_SIZE;
            container.replaceChild(span, node);
            span.appendChild(node);
        });
    }

    function interceptPrepareTextarea() {
        if (!window.preparetextarea || window.preparetextarea._patched) return;

        const original = window.preparetextarea;
        window.preparetextarea = function() {
            document.querySelectorAll('.textareafalse').forEach(div => {
                // Un fallo al limpiar no puede impedir guardar: ese editor se
                // envía como estaba.
                const before = div.innerHTML;
                try {
                    normalizeBreaks(div);
                } catch (err) {
                    console.error('[fixline] normalizeBreaks failed', err);
                    div.innerHTML = before;
                }
            });
            return original.apply(this, arguments);
        };
        window.preparetextarea._patched = true;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SECCIÓN 4: CONVERSIÓN DE ZONA HORARIA - "SENT AT"
    // El servidor muestra la hora en horario de Europa central (CET/CEST).
    // Antes se sumaba +8h fijo, que solo vale con CEST (UTC+2) y AEST (UTC+10):
    // ambos lados tienen horario de verano en fechas distintas, así que la
    // diferencia real va de +8h a +10h. Se convierte con Intl usando las zonas
    // IANA, que aplican el DST de cada lado según la fecha del documento.
    // Agrega la fecha (en Sydney) en segunda línea
    //
    // Formato resultado:
    //   Sydney NSW OPS - Sent at: 12:17 PM
    //   25 Apr 2026
    // ─────────────────────────────────────────────────────────────────────────

    const SERVER_TZ = 'Europe/Paris';
    const LOCAL_TZ = 'Australia/Sydney';
    const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

    // Desfase (ms) de `timeZone` respecto a UTC en el instante `ts`.
    function tzOffset(ts, timeZone) {
        const parts = {};
        new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23',
            year: 'numeric', month: 'numeric', day: 'numeric',
            hour: 'numeric', minute: 'numeric',
        }).formatToParts(new Date(ts)).forEach(p => { parts[p.type] = p.value; });
        const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
        return asUtc - Math.floor(ts / 60000) * 60000;
    }

    // Hora "de pared" en `timeZone` → instante UTC (ms). Segunda pasada para
    // acertar el desfase cuando la hora cae cerca de un cambio de DST.
    function zonedToUtc(year, month, day, hours, minutes, timeZone) {
        const wall = Date.UTC(year, month, day, hours, minutes);
        const utc = wall - tzOffset(wall, timeZone);
        return wall - tzOffset(utc, timeZone);
    }

    function convertTimestamps(root) {
        const scope = root || document;
        const elements = root
            ? [scope, ...scope.querySelectorAll('*')]
            : scope.querySelectorAll('*');
        elements.forEach(el => {
            if (el.dataset.tzConverted) return;
            if (el.children.length > 0) return;
            // Dentro de un editor es contenido que se envía (p.ej. un update
            // anterior citado): convertirlo lo reescribiría, sumando horas en
            // cada reenvío.
            if (el.closest('[contenteditable="true"]')) return;

            const text = el.textContent.trim();
            const match = text.match(/^Sydney NSW OPS - Sent at:\s*(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
            if (!match) return;

            let hours = parseInt(match[1]);
            const minutes = parseInt(match[2]);
            const period = match[3].toUpperCase();

            if (period === 'AM' && hours === 12) hours = 0;
            if (period === 'PM' && hours !== 12) hours += 12;

            // Fecha del servidor desde el elemento hermano (título del documento).
            // Sin ella no se sabe qué DST aplica: se calcula con la fecha de hoy en el
            // servidor y se muestra como aproximada, sin inventar la fecha.
            let serverDate = null;
            const parent = el.parentElement;
            if (parent) {
                for (const sibling of parent.children) {
                    if (sibling === el) continue;
                    const dm = sibling.textContent.match(/\d+ - (\d{1,2}) ([A-Z][a-z]{2})[a-z]* (\d{4}):/);
                    if (dm && MONTHS.includes(dm[2])) {
                        serverDate = { day: parseInt(dm[1]), month: MONTHS.indexOf(dm[2]), year: parseInt(dm[3]) };
                        break;
                    }
                }
            }
            const dateKnown = serverDate !== null;
            if (!dateKnown) {
                const now = new Date(Date.now() + tzOffset(Date.now(), SERVER_TZ));
                serverDate = { day: now.getUTCDate(), month: now.getUTCMonth(), year: now.getUTCFullYear() };
            }

            let instantMs = zonedToUtc(serverDate.year, serverDate.month, serverDate.day, hours, minutes, SERVER_TZ);
            // El título lleva la fecha en UTC, pero la hora va en horario europeo:
            // entre medianoche europea y medianoche UTC el título aún marca el día
            // anterior y hay que avanzar uno.
            if (dateKnown && instantMs < Date.UTC(serverDate.year, serverDate.month, serverDate.day)) {
                instantMs = zonedToUtc(serverDate.year, serverDate.month, serverDate.day + 1, hours, minutes, SERVER_TZ);
            }
            const instant = new Date(instantMs);
            const convertedTime = new Intl.DateTimeFormat('en-US', {
                timeZone: LOCAL_TZ, hour: 'numeric', minute: '2-digit', hour12: true,
            }).format(instant);
            const dateStr = new Intl.DateTimeFormat('en-GB', {
                timeZone: LOCAL_TZ, day: 'numeric', month: 'short', year: 'numeric',
            }).format(instant);

            el.dataset.tzConverted = 'true';
            el.innerHTML = dateKnown
                ? `Sydney NSW OPS - Sent at: ${convertedTime}<br>${dateStr}`
                : `Sydney NSW OPS - Sent at: approx. ${convertedTime}<br>(date not found)`;
        });
    }

    // ─────────────────────────────────────────────────────────────────────────
    // SECCIÓN 4b: PUNTERO "I" VISIBLE EN LOS EDITORES
    // El cursor de texto nativo de Windows invierte los colores de lo que
    // tiene debajo: sobre texto/fondos grises casi desaparece y no se ve en
    // qué línea se está al seleccionar. Se reemplaza, solo en los editores,
    // por una "I" negra con borde blanco, visible sobre cualquier fondo.
    // ─────────────────────────────────────────────────────────────────────────

    function injectEditorCursor() {
        if (document.getElementById('amspec-editor-cursor')) return;
        const ibeam = "M5 2h6M5 22h6M8 2v20";
        const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='16' height='24' viewBox='0 0 16 24'>` +
            `<path d='${ibeam}' stroke='white' stroke-width='4' stroke-linecap='square' fill='none'/>` +
            `<path d='${ibeam}' stroke='black' stroke-width='1.6' stroke-linecap='square' fill='none'/></svg>`;
        const style = document.createElement('style');
        style.id = 'amspec-editor-cursor';
        style.textContent = `
            .textareafalse[contenteditable="true"],
            .textareafalse[contenteditable="true"] * {
                cursor: url("data:image/svg+xml,${encodeURIComponent(svg)}") 8 12, text !important;
            }
        `;
        (document.head || document.documentElement).appendChild(style);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // INICIALIZACIÓN
    // Ejecuta todas las funciones al cargar y ante cambios en el DOM
    // ─────────────────────────────────────────────────────────────────────────

    const init = () => {
        injectEditorCursor();
        applyEditFix();
        interceptPrepareTextarea();
        convertTimestamps();
    };

    // Ejecutar inmediatamente si documento ya está listo
    if (document.readyState === "loading") {
        window.addEventListener("load", init);
    } else {
        init();
    }

    // También observer para cambios dinámicos
    const observer = new MutationObserver((mutations) => {
        applyEditFix();
        interceptPrepareTextarea();
        for (const mutation of mutations) {
            for (const node of mutation.addedNodes) {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    convertTimestamps(node);
                }
            }
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });

});

// ─────────────────────────────────────────────────────────────────────────
// SECTION 5: COPY / PASTE FIELDS BETWEEN HISTORY AND EDIT FORM
// history.php → "Copy Fields" button inside #copy_btns → saves to localStorage
// edit.php    → "Paste Fields" button inside #buttonback → fills inputs
// ─────────────────────────────────────────────────────────────────────────

whenReady(function() {
    'use strict';

    const STORAGE_KEY = 'amspec_copied_fields';

    function addCopyButton() {
        const container = document.getElementById('copy_btns');
        if (!container || document.getElementById('amspec-copy-fields')) return;

        const style = document.createElement('style');
        style.textContent = `
            #amspec-copy-fields {
                border: 1px solid rgb(145, 41, 42);
                background-color: rgb(145, 41, 42);
                border-radius: 8px;
                padding: 6px 12px;
                display: flex;
                align-items: center;
                justify-content: center;
                color: rgb(236, 240, 241);
                font-size: 16px;
                cursor: pointer;
            }
            #amspec-copy-fields:hover {
                background-color: rgb(179, 59, 59);
                border-color: rgb(179, 59, 59);
            }
        `;
        document.head.appendChild(style);

        const div = document.createElement('div');
        div.id = 'amspec-copy-fields';
        const span = document.createElement('span');
        span.textContent = 'Copy Fields';
        div.appendChild(span);

        div.addEventListener('click', () => {
            // Capture table fields
            const data = {};
            document.querySelectorAll('table tr').forEach(row => {
                const cells = row.querySelectorAll('td');
                if (cells.length >= 2) {
                    const label = cells[0].textContent.trim();
                    const value = cells[1].textContent.trim();
                    if (label && value && !label.includes('\n')) {
                        data[label] = value;
                    }
                }
            });

            // Capture To / Cc / Bcc emails
            const emails = { to: '', cc: '', bcc: '' };
            document.querySelectorAll('td').forEach(td => {
                const labelSpan = td.querySelector('span');
                if (!labelSpan) return;
                const label = labelSpan.textContent.trim().replace(':', '').toLowerCase();
                if (!['to', 'cc', 'bcc'].includes(label)) return;
                const value = td.textContent.replace(labelSpan.textContent, '').trim();
                if (value) emails[label] = value;
            });

            if (!Object.keys(data).length && !emails.to && !emails.cc && !emails.bcc) {
                span.textContent = 'Nothing found';
                setTimeout(() => { span.textContent = 'Copy Fields'; }, 2000);
                return;
            }

            const payload = { fields: data, emails };
            localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));

            span.textContent = '✓ Copied!';
            setTimeout(() => { span.textContent = 'Copy Fields'; }, 2000);
        });

        container.appendChild(div);
    }

    // Read the payload at click time, never at page load: a page left open
    // (another tab, back/forward cache) must paste the LATEST copied data.
    function readPayload() {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (!stored) return null;
        try { return JSON.parse(stored); } catch { localStorage.removeItem(STORAGE_KEY); return null; }
    }

    function flash(el, text, original, ms = 2000) {
        el.textContent = text;
        clearTimeout(el._flashTimer);
        el._flashTimer = setTimeout(() => { el.textContent = original; }, ms);
    }

    function addPasteButton() {
        const container = document.getElementById('buttonback');
        if (!container || document.getElementById('amspec-paste-fields')) return;

        const btn = document.createElement('button');
        btn.id = 'amspec-paste-fields';
        btn.className = 'buttonform';
        btn.type = 'button';
        btn.textContent = 'Paste Fields';

        btn.addEventListener('click', () => {
            const payload = readPayload();
            if (!payload) { flash(btn, 'Nothing copied', 'Paste Fields'); return; }
            const data = payload.fields || payload; // backwards compat
            let pasted = 0;
            const kept = []; // con valor propio y sin dato en la copia

            document.querySelectorAll('table tr').forEach(row => {
                const select = row.querySelector('select');
                const input = row.querySelector('input[type="text"], input:not([type="hidden"]):not([type="submit"])');
                if (!select || !input) return;

                const label = select.options[0]?.text.trim();
                if (label && data[label] !== undefined) {
                    input.value = data[label];
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                    pasted++;
                } else if (label && input.value.trim()) {
                    kept.push(input);
                }
            });

            if (!pasted) { flash(btn, 'No matching fields', 'Paste Fields', 4000); return; }
            // Conservan el valor del documento anterior: marcarlos para revisarlos.
            kept.forEach(input => {
                input.style.outline = '2px solid orange';
                setTimeout(() => { input.style.outline = ''; }, 8000);
            });
            flash(btn, `✓ ${pasted} pasted` + (kept.length ? ` · ${kept.length} not in copy` : ''),
                'Paste Fields', kept.length ? 8000 : 2000);
        });

        container.appendChild(btn);
    }

    function emailField(fieldPrefix) {
        const container = document.getElementById(fieldPrefix + '_input')
            ?.closest('.internal_container')?.querySelector('.email-input-value_container');
        const hidden = document.getElementById(fieldPrefix + '_hidden');
        return container && hidden ? { container, hidden } : null;
    }

    // Reemplaza los correos del campo; sin correos en la copia lo deja vacío,
    // para no enviar a destinatarios del documento anterior. Devuelve cuántos puso.
    function injectEmailTags({ container, hidden }, emailsStr) {

        // Clear existing tags
        container.querySelectorAll('.email-input-value').forEach(el => el.remove());
        hidden.value = '';

        // Parse and add each email
        const emails = (emailsStr || '').split(/[,;]\s*/).map(e => e.trim()).filter(Boolean);
        emails.forEach(email => {
            const tag = document.createElement('span');
            tag.className = 'email-input-value';
            tag.textContent = email;
            const x = document.createElement('span');
            x.className = 'remove-email';
            x.textContent = '×';
            x.addEventListener('click', () => {
                tag.remove();
                hidden.value = Array.from(container.querySelectorAll('.email-input-value'))
                    .map(t => t.childNodes[0]?.textContent?.trim())
                    .filter(Boolean).join('; ');
            });
            tag.appendChild(x);
            container.appendChild(tag);
        });

        hidden.value = emails.join('; ');
        return emails.length;
    }

    function addPasteEmailsButton() {
        if (document.getElementById('amspec-paste-emails')) return;
        // Insert inside #templates_buttons so it sits beside "Save as Template" in the same flex row
        const container = document.getElementById('templates_buttons')
            || document.querySelector('.bottom_panelback');
        if (!container) return;

        // Mirror native CSS rules used by #copy_document_div and #saveActualTemplate
        const style = document.createElement('style');
        style.textContent = `
            #templates_buttons {
                display: flex;
                flex-direction: column;
                align-items: flex-end;
                gap: 8px;
            }
            #amspec-paste-emails {
                background-color: rgb(145, 41, 42);
                color: white;
                border: 1px solid rgb(145, 41, 42);
                border-radius: 8px;
                padding: 6px 12px;
                display: flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                font-size: 15px;
                transition: background-color 0.3s;
                box-shadow: rgba(0, 0, 0, 0.1) 0px 2px 4px;
                width: 170px;
            }
            #amspec-paste-emails:hover {
                background-color: rgb(192, 40, 40);
                transform: translateY(-2px);
            }
        `;
        document.head.appendChild(style);

        const div = document.createElement('div');
        div.id = 'amspec-paste-emails';
        const h3 = document.createElement('h3');
        h3.className = 'title_temp';
        h3.style.margin = '0';
        h3.textContent = 'Paste Emails';
        div.appendChild(h3);

        div.addEventListener('click', () => {
            const emails = readPayload()?.emails;
            if (!emails || (!emails.to && !emails.cc && !emails.bcc)) {
                flash(h3, 'Nothing copied', 'Paste Emails');
                return;
            }
            const names = ['to', 'cc', 'bcc'];
            const fields = names.map(emailField);
            // Los tres o ninguno: a medias quedarían destinatarios mezclados.
            if (fields.includes(null)) {
                flash(h3, 'Fields not found', 'Paste Emails', 4000);
                return;
            }
            const [to, cc, bcc] = names.map((name, i) => injectEmailTags(fields[i], emails[name]));
            flash(h3, `✓ To ${to} · Cc ${cc} · Bcc ${bcc}`, 'Paste Emails', 5000);
        });

        container.appendChild(div);
    }

    function reorganizeButtons() {
        if (document.getElementById('amspec-btn-bar')) return;

        const goBack = document.getElementById('goback');
        const next = document.getElementById('saveinfo_btn');
        const sendForm = document.getElementById('formsendmail');
        const paste = document.getElementById('amspec-paste-fields');
        const buttonback = document.getElementById('buttonback');

        if (!buttonback || !goBack || !next) return;

        // Inject layout CSS
        const style = document.createElement('style');
        style.textContent = `
            #amspec-btn-bar {
                display: flex;
                justify-content: space-between;
                align-items: flex-start;
                padding: 10px 20px;
                width: 100%;
                box-sizing: border-box;
            }
            #amspec-btn-right {
                display: flex;
                flex-direction: column;
                gap: 8px;
                align-items: flex-end;
            }
        `;
        document.head.appendChild(style);

        // Build new bar
        const bar = document.createElement('div');
        bar.id = 'amspec-btn-bar';

        const leftCol = document.createElement('div');
        leftCol.appendChild(goBack);

        const rightCol = document.createElement('div');
        rightCol.id = 'amspec-btn-right';
        rightCol.appendChild(next);
        if (sendForm) rightCol.appendChild(sendForm);
        if (paste) rightCol.appendChild(paste);

        bar.appendChild(leftCol);
        bar.appendChild(rightCol);

        buttonback.parentElement.replaceChild(bar, buttonback);
    }

    function setupCopyPaste() {
        const path = window.location.pathname;
        if (path.includes('history.php')) {
            addCopyButton();
        } else if (path.includes('edit.php')) {
            addPasteButton();
            reorganizeButtons();
        } else if (path.includes('preview.php')) {
            addPasteEmailsButton();
        }
    }

    if (document.readyState === 'loading') {
        window.addEventListener('load', setupCopyPaste);
    } else {
        setupCopyPaste();
    }

});

// ─────────────────────────────────────────────────────────────────────────
// SECTION 6: IMPORT TABLE — VARIAS TABLAS, UNA SECCIÓN POR TÍTULO (+ IMPORT UPDATE, al final)
// El "Import Table" nativo (modal de "Add Table") solo toma la PRIMERA
// <table> del portapapeles (tempDiv.querySelector('table')). Este handler
// corre antes que el nativo (click en fase capture sobre window) e importa
// TODAS las tablas del HTML copiado, agrupadas por la línea de título que
// las precede (p.ej. "Copy All" de Cargo Report Automation: "Figures
// Gasoline 91 Ron" + 3 tablas, "Figures Gasoline 95 Ron" + 3 tablas...):
//   - el primer grupo va a la sección donde se hizo clic en "Add Table"
//     (si su encabezado está vacío, recibe el título; si tiene otro texto,
//     el grupo va a una sección nueva para no mezclar);
//   - cada grupo siguiente va a una sección nueva, creada con el propio
//     botón "+" (.sumsection) de la página, con el título en su encabezado.
// Las tablas se crean con las funciones globales de la página
// extractTableData()/createTableFromClipboard(), apuntando antes las
// globales lastSection/lastDynamicContent a la sección destino (lo mismo
// que hace el botón "Add Table"). Sin títulos (copia desde Excel, o el
// "Copy" de una sola tabla) todo va a la sección actual. Si la página deja
// de exponer esas funciones, no intercepta y queda el import original.
// ─────────────────────────────────────────────────────────────────────────

whenReady(function() {
    'use strict';

    const MAX_COLUMNS = 4; // mismo límite que el import nativo

    // Un import a la vez, con un margen al terminar: el segundo clic de un doble
    // clic importaba todo de nuevo. Un fallo inesperado (p.ej. la página cambió)
    // se avisa, porque el import puede haber quedado a medias.
    let importing = false;
    async function runImport(task) {
        if (importing) return;
        importing = true;
        try {
            await task();
        } catch (err) {
            console.error('[fixline] import failed', err);
            alert('Import failed, it may be incomplete — check the sections before saving.\n' + err);
        } finally {
            setTimeout(() => { importing = false; }, 600);
        }
    }

    async function readClipboardHtml() {
        const clipboardItems = await navigator.clipboard.read();
        for (const item of clipboardItems) {
            if (item.types.includes('text/html')) {
                return await (await item.getType('text/html')).text();
            }
        }
        return null;
    }

    // [{title, tables: [table, ...]}] en orden. Una tabla sin título propio
    // justo antes se suma al grupo anterior.
    function groupTablesByTitle(root) {
        const groups = [];
        let pendingTitle = null;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        let el;
        while ((el = walker.nextNode())) {
            if (el.tagName === 'TABLE') {
                if (el.parentElement.closest('table')) continue; // tabla anidada
                const last = groups[groups.length - 1];
                if (pendingTitle === null && last) {
                    last.tables.push(el);
                } else if (last && pendingTitle === last.title) {
                    last.tables.push(el);
                } else {
                    groups.push({ title: pendingTitle, tables: [el] });
                }
                pendingTitle = null;
            } else if (/^(P|DIV|H[1-6])$/.test(el.tagName) && !el.closest('table') &&
                       !el.querySelector('table, p, div')) {
                const text = el.textContent.replace(/ /g, ' ').trim();
                if (text) pendingTitle = text;
            }
        }
        return groups;
    }

    function sectionParts(container) {
        return {
            container,
            header: container.querySelector('.headersection'),
            content: container.querySelector('.dynamic-content'),
        };
    }

    // Nueva sección justo después de `after`, creada por el handler nativo
    // del botón "+" para que quede idéntica a una hecha a mano.
    function addSectionAfter(after) {
        const plus = after.container.querySelector('.sumsection');
        if (!plus) return null;
        plus.click();
        const created = after.container.nextElementSibling;
        return created && created.classList.contains('containerinformation')
            ? sectionParts(created) : null;
    }

    function setHeader(section, title) {
        section.header.value = title;
        section.header.dispatchEvent(new Event('input', { bubbles: true }));
        section.header.dispatchEvent(new Event('change', { bubbles: true }));
    }

    async function importAllTables() {
        let htmlText;
        try {
            htmlText = await readClipboardHtml();
        } catch (err) {
            alert('Failed to read clipboard contents: ' + err);
            return;
        }
        if (htmlText === null) return; // sin HTML: el nativo tampoco hace nada

        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = htmlText;
        const groups = groupTablesByTitle(tempDiv)
            .map(g => ({ title: g.title, data: g.tables.map(t => window.extractTableData(t)).filter(d => d.length) }))
            .filter(g => g.data.length);
        if (!groups.length) {
            alert('No table found in clipboard!');
            return;
        }

        // Validar todo antes de crear nada: no dejar el import a medias.
        const all = groups.flatMap(g => g.data);
        const tooWide = all.findIndex(d => (d[0]?.length || 0) > MAX_COLUMNS);
        if (tooWide >= 0) {
            alert(`⚠️ Table ${tooWide + 1} of ${all.length} has more than ${MAX_COLUMNS} columns — nothing was imported.`);
            return;
        }

        const start = window.lastSection && window.lastSection.closest
            ? window.lastSection.closest('.containerinformation') : null;
        if (!start) {
            alert('Table creation section not found!');
            return;
        }

        let section = sectionParts(start);
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            if (group.title) {
                const current = section.header.value.trim();
                const reuse = i === 0 && (current === '' || current === group.title);
                if (!reuse) {
                    const next = addSectionAfter(section);
                    if (!next) {
                        alert('Could not create a new section — import stopped.');
                        return;
                    }
                    section = next;
                }
                if (section.header.value.trim() !== group.title) setHeader(section, group.title);
            }
            window.lastSection = section.header;
            window.lastDynamicContent = section.content;
            group.data.forEach(data => window.createTableFromClipboard(data));
        }

        const modal = document.getElementById('disposeModal');
        if (modal) modal.style.display = 'none';
    }

    window.addEventListener('click', function(e) {
        if (!e.target.closest || !e.target.closest('#importTable')) return;
        if (typeof window.extractTableData !== 'function' ||
            typeof window.createTableFromClipboard !== 'function') return;

        e.preventDefault();
        e.stopImmediatePropagation();
        runImport(importAllTables);
    }, true);

    // ─────────────────────────────────────────────────────────────────────
    // IMPORT UPDATE — Operation Details + Timings, una sección cada uno
    // "Copy for Update" de Cargo Report Automation (Reports, Arrival/
    // Departure) copia un bloque <div data-update-section="Título"> por
    // sección, con un <div> por línea y los títulos de párrafo en <b>.
    // El botón "Import Update" (junto a Add Textarea/Add Table de cada
    // sección) los vuelca en orden: el primero va a la sección del botón si
    // su encabezado está vacío o ya es ese título; si no, y para los
    // siguientes, se crea una sección nueva con el "+" nativo. El editor se
    // crea con el "Add Textarea" nativo (o se reusa uno vacío) y se arma
    // desde el texto, sin pegar HTML del portapapeles tal cual. La página
    // copia el editor a su input oculto al guardar (preparetextarea), así
    // que no hace falta nada más. Los campos del encabezado no se tocan.
    // Un bloque data-update-message va a la caja del saludo (#descriptioncontent):
    // el Initial entero, sin secciones, o el saludo de Arrival/Departure antes de
    // las suyas.
    // ─────────────────────────────────────────────────────────────────────

    const UPDATE_BTN_CLASS = 'amspec-import-update';

    // [{text, bold}] por línea; línea en blanco = text ''.
    function readLines(block) {
        return [...block.children].map(div => ({
            text: div.textContent.replace(/ /g, ' '),
            bold: !!div.querySelector('b, strong'),
        }));
    }

    function readUpdateBlocks(root) {
        return [...root.querySelectorAll('[data-update-section]')].map(block => ({
            title: block.getAttribute('data-update-section').trim(),
            lines: readLines(block),
        })).filter(b => b.title && b.lines.length);
    }

    function fillEditor(editor, lines) {
        editor.replaceChildren(...lines.map(({ text, bold }) => {
            const div = document.createElement('div');
            if (!text.trim()) {
                div.appendChild(document.createElement('br'));
            } else if (bold) {
                const b = document.createElement('b');
                b.textContent = text;
                div.appendChild(b);
            } else {
                div.textContent = text;
            }
            return div;
        }));
        // Al historial de la página: sin esto, Ctrl+Z vaciaba la sección.
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
    }

    // Editor vacío de la sección o uno nuevo vía "Add Textarea".
    function editorFor(section) {
        const editors = section.content.querySelectorAll('.textareafalse');
        const last = editors[editors.length - 1];
        if (last && !last.textContent.trim()) return last;
        const add = section.container.querySelector('.add-textarea-btn');
        if (!add) return null;
        add.click();
        const created = section.content.querySelectorAll('.textareafalse');
        return created.length > editors.length ? created[created.length - 1] : null;
    }

    async function importUpdate(button) {
        let htmlText;
        try {
            htmlText = await readClipboardHtml();
        } catch (err) {
            alert('Failed to read clipboard contents: ' + err);
            return;
        }
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = htmlText || '';
        const message = tempDiv.querySelector('[data-update-message]');
        if (message) {
            const greeting = document.getElementById('descriptioncontent');
            if (!greeting) {
                alert('Could not find the first text box — import stopped.');
                return;
            }
            fillEditor(greeting, readLines(message));
        }
        const blocks = readUpdateBlocks(tempDiv);
        if (message && !blocks.length) {
            document.getElementById('descriptioncontent').scrollIntoView({ block: 'center' });
            return;
        }
        if (!blocks.length) {
            alert('No update in clipboard — use "Copy for Update" in Cargo Report Automation first.');
            return;
        }

        const start = button.closest('.containerinformation');
        if (!start) return;
        let section = sectionParts(start);
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[i];
            const current = section.header.value.trim();
            const reuse = i === 0 && (current === '' || current === block.title);
            if (!reuse) {
                const next = addSectionAfter(section);
                if (!next) {
                    alert('Could not create a new section — import stopped.');
                    return;
                }
                section = next;
            }
            if (section.header.value.trim() !== block.title) setHeader(section, block.title);
            const editor = editorFor(section);
            if (!editor) {
                alert(`Could not add a textarea to "${block.title}" — import stopped.`);
                return;
            }
            // Dejar que el observer prepare antes el editor recién creado (Sección 2):
            // con el texto ya puesto metería todas las líneas en un solo bloque.
            await new Promise(resolve => setTimeout(resolve));
            fillEditor(editor, block.lines);
        }
    }

    // Un botón por sección; las secciones creadas con "+" llegan después,
    // por eso el observer.
    function addUpdateButtons() {
        document.querySelectorAll('.containerinformation .button-group').forEach(group => {
            if (group.querySelector('.' + UPDATE_BTN_CLASS)) return;
            if (!group.querySelector('.add-textarea-btn')) return;
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'buttonform amspec-keep-color ' + UPDATE_BTN_CLASS;
            btn.textContent = 'Import Update';
            btn.title = 'Paste "Copy for Update" from Cargo Report Automation (greeting and Initial go to the first text box)';
            group.appendChild(btn);
        });
    }

    window.addEventListener('click', function(e) {
        const btn = e.target.closest && e.target.closest('.' + UPDATE_BTN_CLASS);
        if (!btn) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        runImport(() => importUpdate(btn));
    }, true);

    function setupUpdateButtons() {
        if (!window.location.pathname.includes('edit.php')) return;
        addUpdateButtons();
        let pending = false;
        new MutationObserver(() => {
            if (pending) return;
            pending = true;
            requestAnimationFrame(() => { pending = false; addUpdateButtons(); });
        }).observe(document.body, { childList: true, subtree: true });
    }

    if (document.readyState === 'loading') {
        window.addEventListener('load', setupUpdateButtons);
    } else {
        setupUpdateButtons();
    }

});

// ─────────────────────────────────────────────────────────────────────────
// SECTION 7: MODO OSCURO
// La app no tiene tema oscuro y el fondo blanco cansa la vista de noche.
// Filtro sobre <html>: invert + hue-rotate(180deg) oscurece los fondos y
// aclara el texto conservando el tono de los colores (el rojo AmSpec sigue
// rojo). Imágenes/videos se re-invierten para no verse en negativo, y los
// elementos con fondo rojo AmSpec (barra, menú, botones) también, para que
// queden en su rojo oscuro original en vez de un salmón claro que encandila.
// Es solo visual: no toca el contenido del documento que se guarda o se envía.
// Botón de sol/luna en la barra de la página, a la izquierda de sus íconos; sin
// barra, flotante abajo a la izquierda. La elección queda en localStorage
// (activo por defecto).
// Corre en document-start, sin whenReady: si no, se ve el fondo blanco al abrir.
// ─────────────────────────────────────────────────────────────────────────

(function() {
    'use strict';

    const STORAGE_KEY = 'amspec_dark_mode';
    const BUTTON_ID = 'amspec-dark-toggle';
    const REVERT = 'invert(1) hue-rotate(180deg)';
    const KEEP_CLASS = 'amspec-keep-color';

    const CSS = `
        html {
            background-color: #fff !important;
            filter: invert(0.92) hue-rotate(180deg);
        }
        img, video, picture, canvas, iframe,
        [style*="background-image"],
        .${KEEP_CLASS} {
            filter: ${REVERT};
        }
        /* Dentro de un elemento ya re-invertido, una imagen quedaría en negativo. */
        .${KEEP_CLASS} img, .${KEEP_CLASS} video, .${KEEP_CLASS} canvas,
        .${KEEP_CLASS} [style*="background-image"] {
            filter: none;
        }
        /* Íconos negros (disquete "Use document" flotante de selection.php) sobre
           botón blanco: re-invertidos quedaban negro sobre negro. Sin re-invertir
           el filtro global los aclara; el borde marca el botón, que si no se
           pierde en el fondo y solo se ve la sombra. */
        .copy_img_btn {
            filter: brightness(0);
        }
        .floating-btn-tooltip > button {
            box-shadow: inset 0 0 0 1px #999, 0 4px 8px rgba(0, 0, 0, 0.1) !important;
        }
    `;

    // Sin fondo ni borde hasta pasar el mouse. Va en los dos temas. En la barra roja
    // (ya re-invertida) es blanco; flotante, el filtro global lo oscurece solo.
    const BUTTON_CSS = `
        button#${BUTTON_ID}.amspec-theme {
            all: unset;
            box-sizing: border-box;
            display: grid;
            place-items: center;
            flex: none;
            width: 36px;
            height: 36px;
            border-radius: 8px;
            color: rgba(255, 255, 255, 0.85);
            cursor: pointer;
            transition: background-color 150ms, color 150ms;
        }
        button#${BUTTON_ID}.amspec-theme:hover { background: rgba(255, 255, 255, 0.16); color: #fff; }
        button#${BUTTON_ID}.amspec-theme:active { scale: 0.94; }
        button#${BUTTON_ID}.amspec-theme:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
        button#${BUTTON_ID}.amspec-theme.amspec-floating {
            position: fixed;
            left: 16px;
            bottom: 16px;
            z-index: 2147483647;
            background: #fff;
            color: #52525b;
            box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.12);
        }
        button#${BUTTON_ID}.amspec-theme.amspec-floating:hover { background: #f1f1f3; color: #18181b; }
        #${BUTTON_ID} svg { width: 20px; height: 20px; display: block; pointer-events: none; }
        @media print { button#${BUTTON_ID}.amspec-theme { display: none; } }
    `;
    const icon = shapes => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
    const SUN = icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>');
    const MOON = icon('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>');

    // Hoja sin elemento <style>: en document-start puede no existir ni <html>.
    const sheet = new CSSStyleSheet({ media: 'screen' }); // al imprimir, colores originales
    sheet.replaceSync(CSS);
    const buttonSheet = new CSSStyleSheet();
    buttonSheet.replaceSync(BUTTON_CSS);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, buttonSheet];

    function isBrandRed(el) {
        const parts = (getComputedStyle(el).backgroundColor.match(/[\d.]+/g) || []).map(Number);
        const [r, g, b, a = 1] = parts;
        return parts.length >= 3 && a > 0.5 && r > 110 && r - g > 60 && r - b > 60;
    }

    // Solo el elemento rojo más externo: re-invertir también a un descendiente
    // lo volvería a invertir.
    function markBrandRed() {
        if (!enabled || !document.body) return;
        // Mientras carga, un editor puede no ser editable todavía.
        const editors = '[contenteditable="true"]' + (document.readyState === 'loading' ? ', .textareafalse' : '');
        document.querySelectorAll('body *').forEach(el => {
            if (el.classList.contains(KEEP_CLASS) || el.id === BUTTON_ID) return;
            if (el.parentElement && el.parentElement.closest('.' + KEEP_CLASS)) return;
            // La clase quedaría guardada en el HTML del documento.
            if (el.closest(editors)) return;
            if (isBrandRed(el)) el.classList.add(KEEP_CLASS);
        });
    }

    let markTimer = null;
    function scheduleMark() {
        // Mientras carga, antes de pintar: si no, el rojo se ve salmón un instante.
        if (document.readyState === 'loading') { markBrandRed(); return; }
        clearTimeout(markTimer);
        markTimer = setTimeout(markBrandRed, 200);
    }

    let enabled = (() => {
        try { return localStorage.getItem(STORAGE_KEY) !== 'off'; } catch { return true; }
    })();

    function apply() {
        const others = document.adoptedStyleSheets.filter(s => s !== sheet);
        document.adoptedStyleSheets = enabled ? [...others, sheet] : others;
        if (enabled) markBrandRed();
        const btn = document.getElementById(BUTTON_ID);
        if (btn) {
            btn.innerHTML = enabled ? SUN : MOON;
            btn.title = enabled ? 'Light mode' : 'Dark mode';
            btn.setAttribute('aria-label', btn.title);
        }
    }

    function addToggle() {
        if (!document.body || document.getElementById(BUTTON_ID)) return;
        const btn = document.createElement('button');
        btn.id = BUTTON_ID;
        btn.type = 'button';
        const bar = document.querySelector('#header .profile');
        btn.className = bar ? 'amspec-theme' : 'amspec-theme amspec-floating';
        btn.addEventListener('click', () => {
            enabled = !enabled;
            try { localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off'); } catch { /* sin storage: vale solo para esta página */ }
            apply();
        });
        if (bar) bar.prepend(btn);
        else document.body.appendChild(btn);
        apply();
    }

    apply();
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', addToggle);
    } else {
        addToggle();
    }
    // Popups, secciones nuevas, etc.: marcar sus elementos rojos al aparecer.
    new MutationObserver(scheduleMark).observe(document, { childList: true, subtree: true });

})();

// ─────────────────────────────────────────────────────────────────────────
// SECTION 8: FEEDBACK VISUAL DE BOTONES Y PESTAÑA ACTIVA
// - Al presionar cualquier botón se encoge un poco (scale 0.97, estilo Emil
//   Kowalski) para que se note el clic. Se usa la propiedad `scale` y no
//   `transform` para no pisar el translateY del hover de la página. Las
//   reglas van en :where() (especificidad 0): si la página ya define una
//   transition para el botón, manda la suya.
// - Las pestañas de selection.php (Desk Drafts, Personal Drafts, Templates,
//   Desk History...) reciben la clase .active de la página, pero su estilo
//   es idéntico al :hover y no se distingue cuál está seleccionada. La activa
//   lleva borde blanco y negrita; las demás quedan atenuadas.
// - Las filas de las listas de documentos tienen un hover visible y la fila
//   seleccionada queda marcada; el foco con teclado se ve con un contorno.
// ─────────────────────────────────────────────────────────────────────────

whenReady(function() {
    'use strict';

    const STYLE_ID = 'amspec-button-feedback-style';
    // #copy_btns > *: "Copy Document" / "Use Update" de history.php son <div>.
    const BUTTONS = 'button, input[type="button"], input[type="submit"], input[type="reset"], [role="button"], .btn, #copy_btns > *';

    const CSS = `
        :where(${BUTTONS}) {
            transition: scale 160ms cubic-bezier(0.23, 1, 0.32, 1);
        }
        :where(${BUTTONS}):active:not(:disabled) {
            scale: 0.97;
        }
        @media (prefers-reduced-motion: reduce) {
            :where(${BUTTONS}):active:not(:disabled) {
                scale: 1;
            }
        }

        #group-titles > .hover-effect:not(.active) {
            opacity: 0.65;
        }
        #group-titles > .hover-effect:not(.active):hover {
            opacity: 1;
        }
        #group-titles > .hover-effect.active {
            opacity: 1;
            font-weight: 700;
            box-shadow: inset 0 0 0 2px #fff, 0 4px 10px rgba(0, 0, 0, 0.35);
        }

        /* Filas de las listas: el hover nativo (#fffdf5 / #f3f9ff) casi no
           se distingue del fondo. La fila seleccionada (.active) conserva el
           color de la página. */
        .document-list .document-item:not(.active):hover,
        .document-list .document-item:not(.active):focus-within {
            background-color: #fbe3e3;
            box-shadow: inset 4px 0 0 #91292a;
        }
        /* Fila seleccionada: el lavanda nativo, con el modo oscuro, queda casi
           igual a las demás filas. */
        .document-list .document-item.active {
            box-shadow: inset 6px 0 0 #91292a, inset 0 0 0 2px #91292a;
            font-weight: 600;
        }

        /* Foco con teclado (Tab): la página no muestra dónde está el foco. */
        :where(${BUTTONS}):focus-visible {
            outline: 2px solid #91292a;
            outline-offset: 2px;
        }
        .document-list a.link-element:focus-visible {
            outline: none;
        }
        .document-list a.link-element:focus-visible > .document-item {
            box-shadow: inset 0 0 0 2px #91292a;
        }
    `;

    function addStyle() {
        if (document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = CSS;
        (document.head || document.documentElement).appendChild(style);
    }

    addStyle();

});

// ─────────────────────────────────────────────────────────────────────────
// TIPO DE UPDATE SEGÚN EL SALUDO — lo usan las Secciones 9 (lista) y 10 (asunto)
// ─────────────────────────────────────────────────────────────────────────

// Orden de búsqueda dentro de la frase del saludo.
const TYPES = [
    ['berthing', 'Berthing', /berthing|prospect/i],
    ['initial', 'Initial', /initial/i],
    // Gana a Arrival porque empieza antes en la frase.
    ['pre-arrival', 'Pre-Arrival', /\bpre[\s\-\u2010-\u2015]*arrival/i],
    ['arrival', 'Arrival', /arrival/i],
    ['discharge', 'Discharge', /discharg/i],
    ['departure', 'Departure', /departure/i],
];
// Solo si la frase no nombra ninguno de los anteriores ("departure updates
// and Provisional Figures" es Departure).
const FALLBACK_TYPES = [
    ['loading', 'Loading', /\bload(ing)?\b/i],
    ['figures', 'Figures', /figures/i],
];

// Tipo según la frase del saludo; '' si no se reconoce (no se adivina). Se
// corta en "for/vessel/of": "…arrival update for subject vessel discharging".
function typeFromText(text) {
    const phrases = text.matchAll(/please\s+(?:find|see)\s+(.{0,90})/gi);
    for (const [, rest] of phrases) {
        const subject = rest.split(/\b(?:for|vessel|of)\b|[.,:]/i)[0];
        const found = TYPES
            .map(([key, , re]) => ({ key, at: subject.search(re) }))
            .filter(f => f.at >= 0)
            .sort((a, b) => a.at - b.at)[0];
        if (found) return found.key;
        const fallback = FALLBACK_TYPES.find(([, , re]) => re.test(subject));
        if (fallback) return fallback[0];
    }
    return '';
}

// El saludo a veces queda del update anterior ("discharge updates" en un
// departure). El calado de salida con valores solo existe al terminar: en 110
// enviados reales lo traían todos los Departure y ningún otro bien rotulado.
// Berthing y Pre-Arrival quedan fuera: podrían citar el calado de salida del
// puerto anterior.
const BEFORE_ARRIVAL = ['berthing', 'pre-arrival'];
const DEPARTURE_DRAFT = /Departure Draft\s*:?\s*Fwd\s*:?\s*\d/i;

function detectType(text) {
    const type = typeFromText(text);
    return !BEFORE_ARRIVAL.includes(type) && DEPARTURE_DRAFT.test(text) ? 'departure' : type;
}

// ─────────────────────────────────────────────────────────────────────────
// SECTION 9: LISTA DE DOCUMENTOS EN COLUMNAS + TIPO DE UPDATE
// selection.php muestra cada documento como un solo texto largo con 9 datos
// separados por " // ", y los updates de un mismo buque salen idénticos.
// - Cada fila se muestra en columnas. El texto original queda oculto en el DOM,
//   no se borra: el filtro por fecha de la página lee .doc-details.
// - Los enviados (history.php) llevan una etiqueta con el tipo de update. La
//   página no guarda ese dato: se lee del saludo ("Please find below arrival
//   update…"), solo de las filas a la vista y de a pocas. Un enviado no cambia,
//   así que el tipo queda en localStorage.
// - Los borradores no se leen: abrirlos es entrar a la página de edición.
// - El texto de Search se conserva al abrir un documento y volver.
// Solo cambia lo que se ve; no toca documentos ni correos.
// ─────────────────────────────────────────────────────────────────────────

whenReady(function() {
    'use strict';

    if (!window.location.pathname.endsWith('/selection.php')) return;

    const STYLE_ID = 'amspec-doc-list-style';
    const CACHE_KEY = 'amspec_update_types_v3'; // subir al cambiar cómo se decide el tipo
    const SEARCH_KEY = 'amspec_list_search';
    const MAX_PARALLEL = 2;
    const MAX_FAILURES = 3;
    const SEPARATOR = /\s+\/\/\s+/;
    const REF_INDEX = 5;

    const LABELS = Object.fromEntries([...TYPES, ...FALLBACK_TYPES].map(([key, label]) => [key, label]));

    const CSS = `
        .document-list .document-item.amspec-row-ready {
            padding: 0 !important;
            border-bottom: 1px solid #e3e3e6 !important;
        }
        .document-list .amspec-row-ready:not(.active):not(:hover):not(:focus-within) { background: #fff; }
        .amspec-row-ready .doc-title, .amspec-row-ready .doc-group { display: none !important; }
        .amspec-row, .amspec-row-head {
            display: grid;
            grid-template-columns: 104px minmax(0, 2.2fr) minmax(0, 2fr) minmax(0, 2fr) minmax(0, 1.3fr) 112px;
            column-gap: 20px;
            align-items: center;
            padding: 9px 16px;
            font-family: Arial, sans-serif;
            text-align: left;
        }
        .amspec-row-head {
            padding: 8px 16px;
            font-size: 12px;
            font-weight: 600;
            color: #6b6b73;
            border-bottom: 1px solid #c9c9cf;
        }
        .amspec-cell { min-width: 0; }
        .amspec-cell > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
        .amspec-main { font-size: 14px; line-height: 20px; color: #2b2b30; }
        .amspec-sub { font-size: 12px; line-height: 17px; color: #6b6b73; }
        .amspec-vessel { font-weight: 700; color: #111; }
        .amspec-when { text-align: right; font-variant-numeric: tabular-nums; }
        .amspec-wide { grid-column: 2 / 6; }
        .amspec-type {
            display: inline-block;
            box-sizing: border-box;
            width: 88px;
            padding: 4px 0;
            border-radius: 4px;
            font-size: 12px;
            font-weight: 700;
            text-align: center;
        }
        .amspec-type[data-type="berthing"]  { background: #e4e4e9; color: #45454f; }
        .amspec-type[data-type="initial"]   { background: #d6e6fb; color: #134a8e; }
        .amspec-type[data-type="pre-arrival"] { background: #fff; color: #5b2a9b; box-shadow: inset 0 0 0 1px #b79be0; }
        .amspec-type[data-type="arrival"]   { background: #e8dcf8; color: #5b2a9b; }
        .amspec-type[data-type="discharge"] { background: #fbe3c0; color: #7d4600; }
        .amspec-type[data-type="departure"] { background: #cfeed8; color: #125c2c; }
        .amspec-type[data-type="loading"]   { background: #d9f0f2; color: #0f5560; }
        .amspec-type[data-type="figures"]   { background: #f8dbe6; color: #86214b; }
        .amspec-type[data-type="pending"]   { color: #9a9aa2; font-weight: 400; }
        .amspec-load { color: #0f5560; font-weight: 700; }
        @media (max-width: 1100px) {
            .amspec-row { grid-template-columns: 96px minmax(0, 1fr) minmax(0, 1fr) 96px; }
            .amspec-row-head, .amspec-row .amspec-optional { display: none; }
            .amspec-wide { grid-column: 2 / 4; }
        }
    `;

    function element(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text) el.textContent = text;
        return el;
    }

    // Celda de dos líneas: dato principal arriba, secundario debajo.
    function cell(main, sub, className) {
        const el = element('div', 'amspec-cell ' + (className || ''));
        el.appendChild(element('div', 'amspec-main', main || '–'));
        if (sub) el.appendChild(element('div', 'amspec-sub', sub));
        return el;
    }

    // ── Datos de la fila ─────────────────────────────────────────────────

    // "01 Dec 2026: BUQUE // PUERTO // CLIENTE // CARGA // OPERACIÓN // REF // …".
    // La página omite los datos vacíos, así que las posiciones solo valen si la
    // referencia de AmSpec está en su sitio; si no, `fields` es null.
    function parseName(name) {
        const m = name.match(/^(\d{1,2} \w{3} \d{4}):\s*(.*)$/s);
        if (!m) return null;
        const parts = m[2].split(SEPARATOR).map(p => p.trim());
        const inPlace = /^\d{3}-\d{2}-\d{4,}/.test(parts[REF_INDEX] || '');
        return { date: m[1], text: m[2].trim(), fields: inPlace ? parts : null };
    }

    // Hora ya convertida a Sydney por la Sección 4: "… Sent at: 9:15 PM<br>1 Dec 2026".
    function sentAt(group) {
        const m = group && [...group.childNodes].map(n => n.textContent).join(' ')
            .match(/Sent at:\s*((?:approx\. )?\d{1,2}:\d{2}\s*[AP]M)\s*(.*)$/i);
        return m ? { time: m[1], date: m[2].trim() } : null;
    }

    const shortClient = client => client.replace(/\s+PTY\.?\s+LTD\.?/gi, '');

    function buildRow(item, isSent) {
        const data = parseName(item.dataset.docname || '');
        if (!data) return null;
        const row = element('div', 'amspec-row');
        row.title = `${item.dataset.docid} - ${item.dataset.docname}`;

        const type = element('div', 'amspec-cell');
        if (isSent) {
            const badge = element('span', 'amspec-type', '');
            badge.dataset.type = 'pending';
            type.appendChild(badge);
        } else {
            type.appendChild(element('div', 'amspec-sub', 'Draft'));
        }
        row.appendChild(type);

        if (data.fields) {
            const [vessel, port, client, cargo, operation, ref, clientRef] = data.fields;
            const name = cell(vessel, port);
            name.firstChild.classList.add('amspec-vessel');
            const product = cell(cargo, operation, 'amspec-optional');
            // Lo habitual es descarga: una carga tiene que saltar a la vista.
            if (/load/i.test(operation) && product.lastChild) product.lastChild.classList.add('amspec-load');
            row.append(name, cell(shortClient(client), clientRef), product, cell(ref, '', 'amspec-optional'));
        } else {
            row.appendChild(cell(data.text || '(no name)', '', 'amspec-wide'));
        }

        const sent = sentAt(item.querySelector('.doc-group'));
        row.appendChild(sent ? cell(sent.time, sent.date, 'amspec-when') : cell(data.date, '', 'amspec-when'));
        return row;
    }

    // ── Tipo de update ───────────────────────────────────────────────────

    let cache = {};
    try { cache = JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch { /* sin caché: se vuelve a leer */ }
    Object.keys(cache).forEach(id => { if (!cache[id]) delete cache[id]; });

    // Lo no reconocido ('') vale solo para esta página: si una versión nueva
    // aprende esa frase, se vuelve a leer.
    function remember(id, type) {
        cache[id] = type;
        const known = Object.fromEntries(Object.entries(cache).filter(([, t]) => t));
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(known)); } catch { /* sin storage: vale solo para esta página */ }
    }

    async function readType(url) {
        const response = await fetch(url, { credentials: 'same-origin' });
        // Sesión vencida: responde la página de login con 200.
        if (!response.ok || !new URL(response.url).pathname.endsWith('/history.php')) {
            throw new Error('history.php: ' + response.status);
        }
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        doc.querySelectorAll('script, style').forEach(el => el.remove());
        return detectType(doc.body.textContent.replace(/\s+/g, ' '));
    }

    function showType(item, type) {
        const badge = item.querySelector('.amspec-type');
        if (!badge) return;
        badge.dataset.type = type || 'pending';
        badge.textContent = LABELS[type] || '–';
    }

    const waiting = new Set();
    let running = 0;
    let failures = 0;
    let pageLoaded = false; // antes, la página aún no aplicó sus filtros: se leerían filas de más

    function pump() {
        if (!pageLoaded) return;
        while (running < MAX_PARALLEL && waiting.size && failures < MAX_FAILURES) {
            const item = waiting.values().next().value;
            waiting.delete(item);
            const id = item.dataset.docid_auto;
            if (id in cache) { showType(item, cache[id]); continue; }
            running++;
            readType(item.closest('a').href)
                .then(type => { failures = 0; remember(id, type); showType(item, type); })
                .catch(err => { failures++; console.warn('[fixline] update type', err); })
                .finally(() => { running--; pump(); });
        }
    }

    // Solo las filas a la vista: las que salen antes de leerse se descartan.
    const viewport = new IntersectionObserver(entries => {
        entries.forEach(({ target, isIntersecting }) => {
            if (!isIntersecting) { waiting.delete(target); return; }
            const id = target.dataset.docid_auto;
            if (id in cache) {
                showType(target, cache[id]);
                viewport.unobserve(target);
            } else {
                waiting.add(target);
            }
        });
        pump();
    });

    // ── Búsqueda ─────────────────────────────────────────────────────────

    // La página recuerda pestaña, fecha y grupo, pero no el texto buscado: al
    // volver de un documento la lista salía completa. sessionStorage: vale solo
    // en esta pestaña del navegador.
    function keepSearch() {
        const search = document.getElementById('search');
        if (!search) return;
        const forget = () => sessionStorage.removeItem(SEARCH_KEY);
        search.addEventListener('input', () => sessionStorage.setItem(SEARCH_KEY, search.value));

        // La página vacía la búsqueda al cambiar de lista y los filtros al salir
        // al dashboard. isTrusted: un clic hecho por la propia página no cuenta.
        document.addEventListener('click', e => {
            if (e.isTrusted && e.target.closest('#group-titles .hover-effect, [onclick*="clearFilters"]')) forget();
        }, true);

        const text = search.value || sessionStorage.getItem(SEARCH_KEY);
        if (!text) return;
        search.value = text;
        search.dispatchEvent(new Event('input', { bubbles: true }));
    }

    // ── Montaje ──────────────────────────────────────────────────────────

    function addHeader(list) {
        if (list.querySelector('.amspec-row-head') || !list.querySelector('.amspec-row')) return;
        const head = element('div', 'amspec-row-head');
        ['Type', 'Vessel / Port', 'Client / Client ref', 'Cargo / Operation', 'AmSpec ref'].forEach(t =>
            head.appendChild(element('div', '', t)));
        const isSent = !!list.querySelector('.amspec-type');
        head.appendChild(element('div', 'amspec-when', isSent ? 'Sent' : 'Date'));
        list.prepend(head);
    }

    function enhance() {
        document.querySelectorAll('.document-list .document-item:not(.amspec-row-ready)').forEach(item => {
            const link = item.closest('a');
            const isSent = !!link && new URL(link.href).pathname.endsWith('/history.php');
            const row = buildRow(item, isSent);
            if (!row) return; // plantillas: su nombre no lleva estos datos
            item.appendChild(row);
            item.classList.add('amspec-row-ready');
            if (isSent) viewport.observe(item);
        });
        document.querySelectorAll('.document-list').forEach(addHeader);
    }

    function start() {
        const style = element('style', '', CSS);
        style.id = STYLE_ID;
        document.head.appendChild(style);
        // Las horas ya están convertidas: la Sección 4 corre antes que esta.
        try {
            enhance();
        } finally {
            document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== listHideSheet);
        }
        if (document.readyState === 'complete') afterLoad();
        else window.addEventListener('load', afterLoad);
    }

    // La página repone fecha y grupo en su propio load: la búsqueda va después.
    function afterLoad() {
        setTimeout(() => {
            pageLoaded = true;
            enhance();
            keepSearch();
            pump();
        });
    }

    start();
});

// ─────────────────────────────────────────────────────────────────────────
// SECTION 10: ASUNTO SEGÚN EL TIPO DE UPDATE
// El servidor arma el asunto como "AmSpec Update: buque / puerto / …". En la vista
// previa se cambia solo ese comienzo por el tipo que dice el saludo ("Discharge
// Update: …"). Send lee el campo al hacer clic, así que sale lo que se ve.
// - Se recalcula en cada vista previa: si el asunto quedó guardado con el tipo
//   anterior y el saludo cambió, se corrige.
// - Otro comienzo (formato propio de un cliente, asunto escrito a mano) no se toca.
// ─────────────────────────────────────────────────────────────────────────

const DEFAULT_SUBJECT_PREFIX = 'AmSpec Update';
const SUBJECT_PREFIXES = {
    berthing: 'Pre-Arrival Update', // los prospectos se envían antes de arribar
    initial: 'Initial Update',
    'pre-arrival': 'Pre-Arrival Update',
    arrival: 'Arrival Update',
    discharge: 'Discharge Update',
    departure: 'Departure Update',
    loading: 'Loading Update',
    figures: 'Provisional Figures',
};

// Sin tipo reconocido vuelve al comienzo original: uno guardado de antes podría
// ser falso.
function subjectForType(subject, type) {
    const m = subject.match(/^\s*([^:/]+?)\s*:/);
    const known = [DEFAULT_SUBJECT_PREFIX, ...Object.values(SUBJECT_PREFIXES)];
    if (!m || !known.some(prefix => prefix.toLowerCase() === m[1].toLowerCase())) return subject;
    return (SUBJECT_PREFIXES[type] || DEFAULT_SUBJECT_PREFIX) + ':' + subject.slice(m[0].length);
}

whenReady(function() {
    'use strict';

    if (!window.location.pathname.endsWith('/preview.php')) return;

    const input = document.getElementById('subject_input');
    const mail = document.getElementById('container');
    if (!input || !mail) return;
    const subject = subjectForType(input.value, detectType(mail.textContent.replace(/\s+/g, ' ')));
    if (subject !== input.value) input.value = subject;
});
