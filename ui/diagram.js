// Keep layout and checking in separate workers so browsing a grammar never waits
// on a long property check. Only the selected production or derivation is laid out.
const diagram = (() => {
    const layer = el('diagram-layer'), source = el('source-rule'), variant = el('variant-rule');
    const frontier = el('frontier'), replacement = el('expansion-rule'), canvas = el('diagram-canvas');
    const url = URL.createObjectURL(new Blob([el('viz-source').textContent, '\n', el('worker-source').textContent],
        { type: 'text/javascript' }));
    let active, timer, grammarText, stage, symbols = [], starts = new Set(), sourceSymbols = [];
    let variants = new Map(), bySymbol = new Map(), wantedSource = 1, steps = [], holes = [];
    let svg, scale = 1, request = 0, pending = false;

    const status = message => { el('diagram-status').textContent = message; };
    function emptyDrawing() {
        svg = null; holes = [];
        el('drawing').replaceChildren(); el('svg-save').disabled = true;
        el('expand-controls').hidden = true; el('undo-step').hidden = !steps.length;
        el('diagram-hint').textContent = '';
        for (const id of ['zoom-out', 'zoom-fit', 'zoom-in']) el(id).disabled = true;
    }
    function options(select, choices) {
        const items = document.createDocumentFragment();
        for (const [id, label] of choices) items.append(new Option(label, String(id)));
        select.replaceChildren(items);
        select.disabled = !choices.length;
    }
    function fit() {
        if (!svg) return;
        const box = svg.viewBox.baseVal;
        const fitted = Math.min(1.35, Math.max(1, canvas.clientWidth - 20) / box.width, 445 / box.height);
        svg.style.width = Math.ceil(box.width * fitted * scale) + 'px';
        svg.style.height = Math.ceil(box.height * fitted * scale) + 'px';
    }
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(fit).observe(canvas);
    function zoom(factor) {
        scale = factor === 0 ? 1 : Math.max(0.25, Math.min(8, scale * factor));
        fit();
    }
    el('zoom-in').onclick = () => zoom(1.4);
    el('zoom-out').onclick = () => zoom(1 / 1.4);
    el('zoom-fit').onclick = () => zoom(0);

    function ruleIndex() { return Number(variant.value); }
    function selectHole() {
        const h = holes.find(h => h.key === Number(frontier.value));
        const choices = h ? (bySymbol.get(h.symbol) || []) : [];
        options(replacement, choices.map(i => [i, 'Rule ' + (i+1) + (stage ? ' · source ' + stage.origins[i] : '')]));
        el('expand').disabled = pending || choices.length === 0;
        el('diagram-hint').textContent = h && !choices.length ? 'No production for N' + h.symbol + '.' : '';
    }
    frontier.onchange = selectHole;
    el('expand').onclick = () => {
        if (pending || el('expand').disabled) return;
        steps.push([Number(frontier.value), Number(replacement.value)]); draw();
    };
    el('undo-step').onclick = () => { if (steps.length) { steps.pop(); draw(); } };

    function draw() {
        const ticket = ++request;
        emptyDrawing();
        if (!active || !symbols.length) return;
        pending = true;
        status('Drawing production…');
        active.postMessage({ type: 'draw', rule: ruleIndex(), request: ticket, steps, color: stage?.color });
    }
    function selectSource() {
        wantedSource = Number(source.value);
        const available = variants.get(wantedSource) || [];
        options(variant, available.map(i => [i, 'Rule ' + (i+1) + ' · N' + symbols[i] + (starts.has(symbols[i]) ? ' (start)' : '')]));
        steps = []; scale = 1; draw();
    }
    source.onchange = selectSource;
    variant.onchange = () => { steps = []; scale = 1; draw(); };
    function catalog(data) {
        symbols = data.symbols; starts = new Set(data.starts);
        if (!stage) sourceSymbols = symbols;
        variants = new Map(); bySymbol = new Map();
        symbols.forEach((sym, i) => {
            const origin = stage ? stage.origins[i] : i+1;
            if (!variants.has(origin)) variants.set(origin, []);
            variants.get(origin).push(i);
            if (!bySymbol.has(sym)) bySymbol.set(sym, []);
            bySymbol.get(sym).push(i);
        });
        const keys = Array.from(variants.keys()).sort((a,b) => a-b);
        options(source, keys.map(n => {
            const sym = sourceSymbols[n-1];
            return [n, 'Rule ' + n + (sym == null ? '' : ' · N' + sym) + (!stage && starts.has(sym) ? ' (start)' : '')];
        }));
        if (keys.length) {
            const firstStart = symbols.findIndex(sym => starts.has(sym));
            if (variants.has(wantedSource)) source.value = String(wantedSource);
            else if (firstStart >= 0) source.value = String(stage ? stage.origins[firstStart] : firstStart+1);
            selectSource();
        } else {
            options(variant, []); emptyDrawing(); status(stage ? 'No production occurs in a complete derivation.' : 'This grammar has no productions.');
        }
    }
    function show(data) {
        const doc = new DOMParser().parseFromString(data.svg, 'image/svg+xml');
        if (doc.documentElement.localName !== 'svg') { status('The diagram could not be displayed.'); return; }
        const index = ruleIndex();
        const description = (stage ? 'Refined rule ' : 'Input rule ') + (index+1) + ' · N' + symbols[index] +
            (starts.has(symbols[index]) ? ' (start)' : '') +
            (steps.length ? ' · ' + steps.length + (steps.length === 1 ? ' expansion' : ' expansions') : '');
        svg = document.importNode(doc.documentElement, true);
        svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', description);
        const desc = document.createElementNS(svg.namespaceURI, 'desc');
        desc.textContent = description + (stage ? '. Double outlines mark vertices satisfying ' + stage.name + '.' : '.') +
            ' Diamonds are external ports. Dashed lines are numbered hyperedge attachments.';
        svg.prepend(desc);
        el('drawing').replaceChildren(svg); fit(); status(description);
        el('svg-save').disabled = false;
        for (const id of ['zoom-out', 'zoom-fit', 'zoom-in']) el(id).disabled = false;
        holes = [];
        for (let i = 0; i < data.holes.length; i += 4) {
            const [key, local, symbol, occurrence] = data.holes.slice(i, i+4);
            holes.push({key, symbol, label: 'h' + local + (occurrence ? '@' + occurrence : '') + ' · N' + symbol});
        }
        options(frontier, holes.map(h => [h.key, h.label]));
        el('expand-controls').hidden = !holes.length;
        selectHole();
        if (!holes.length) {
            el('diagram-hint').textContent = svg.querySelector('g.node') ? 'Fully expanded.' : 'This graph is empty.';
        }
        svg.onclick = event => {
            const node = event.target.closest('[id^="hole-"]');
            if (node) { frontier.value = node.id.slice(5); selectHole(); replacement.focus(); }
        };
    }
    function open(next, delay = 0) {
        const text = next ? next.grammar : el('grammar').value;
        if (next === stage && text === grammarText && (timer || active)) return;
        if (!next && text !== grammarText && !stage) { wantedSource = 1; sourceSymbols = []; }
        clearTimeout(timer); active?.terminate(); active = null;
        stage = next; grammarText = text; symbols = []; steps = []; scale = 1; ++request;
        options(source, []); options(variant, []); emptyDrawing(); status('Reading grammar…');
        el('variant-control').hidden = !stage; el('holds-key').hidden = !stage;
        timer = setTimeout(() => {
            timer = null;
            try {
                const w = active = new Worker(url);
                w.onerror = event => { if (active === w) { pending = false; status(event.message || 'Diagram worker failed.'); } };
                w.onmessage = ({data}) => {
                    if (w !== active) return;
                    if (data.type === 'catalog') { catalog(data); return; }
                    if (data.request && data.request !== request) return;
                    pending = false;
                    if (data.type === 'error') { emptyDrawing(); status(data.message); }
                    if (data.type === 'diagram') show(data);
                };
                w.postMessage({ type: 'open', wasm: el('wasm').textContent.trim(), grammar: text });
            } catch (e) { status(String(e)); }
        }, delay);
    }
    layer.onchange = () => {
        if (layer.selectedIndex === 0) open(null);
        else { el('stages').selectedIndex = layer.selectedIndex-1; showStage(); }
    };
    el('svg-save').onclick = () => {
        if (!svg) return;
        const exported = svg.cloneNode(true); exported.removeAttribute('style');
        const payload = new XMLSerializer().serializeToString(exported);
        const link = document.createElement('a');
        const href = URL.createObjectURL(new Blob([payload], {type: 'image/svg+xml'}));
        link.href = href; link.download = (stage ? 'refined' : 'input') + '-rule-' + (ruleIndex()+1) +
            (steps.length ? '-expanded' : '') + '.svg';
        link.click(); setTimeout(() => URL.revokeObjectURL(href), 1000);
    };
    open(null);
    return {
        resetStages() { options(layer, [[0, 'Input grammar']]); open(null, 220); },
        setStages(stages) { options(layer, [[0, 'Input grammar'], ...stages.map((s,i) => [i+1, s.name])]); },
        selectStage(i) { layer.selectedIndex = i+1; open(stages[i]); }
    };
})();
