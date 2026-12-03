const el = id => document.getElementById(id);
const examples = EXAMPLE_GRAMMARS;
const queries = { formula: 'AF c2', automaton: EXAMPLE_AUTOMATON };
const workerUrl = URL.createObjectURL(new Blob([el('worker-source').textContent], { type: 'text/javascript' }));
let worker, stages = [], mode = 'formula';
el('grammar').value = examples.chain;
function hint() {
    el('query-hint').textContent = mode === 'formula'
        ? 'Use c0, c1, … for colors. Nested path quantifiers are supported, e.g. AG EF c2.'
        : 'Begin with all or exists, then list initial states, accepting states and guarded transitions.';
}
hint();
function end(message) {
    if (worker) worker.terminate();
    worker = undefined;
    el('stop').hidden = true;
    el('check').disabled = false;
    el('status').textContent = message;
}
function edited() {
    end('Ready to check.');
    el('result').hidden = true;
    el('error').textContent = '';
    stages = [];
    diagram.resetStages();
}
el('grammar').oninput = () => { el('example').value = 'custom'; edited(); };
el('query').oninput = edited;
el('example').onchange = () => { el('grammar').value = examples[el('example').value]; edited(); };
el('mode').onchange = () => {
    edited(); queries[mode] = el('query').value; mode = el('mode').value;
    el('query').value = queries[mode]; hint();
};
function showStage() {
    const s = stages[el('stages').selectedIndex];
    diagram.selectStage(el('stages').selectedIndex);
    el('output').textContent = s.grammar;
    el('size').textContent = s.rules === 0 ? 'The grammar has no complete derivation.' :
        s.rules + ' refined production' + (s.rules === 1 ? '.' : 's.') + ' Source productions are numbered from 1.';
    el('rows').replaceChildren();
    const labels = ['', 'All occurrences', 'No occurrences', 'Some occurrences'];
    for (let i = 0; i < s.rows.length; i += 3) {
        const row = el('rows').insertRow();
        row.insertCell().textContent = s.rows[i];
        row.insertCell().textContent = s.rows[i + 1];
        const cell = row.insertCell(), mask = s.rows[i + 2];
        cell.textContent = labels[mask]; cell.className = ['', 'all', 'none', 'some'][mask];
    }
}
el('stages').onchange = showStage;
el('stop').onclick = () => { end('Stopped.'); el('result').hidden = true; };
el('check').onclick = () => {
    edited(); stages = []; el('stages').replaceChildren();
    let active;
    const fail = message => { end('Check failed.'); el('error').textContent = message; };
    const direct = /^(all|exists)$/.test(el('query').value.trim().split(/\r?\n/)[0].trim());
    if ((mode === 'automaton') !== direct) {
        fail(mode === 'automaton' ? 'Start the automaton with all or exists on its own line.' : 'Enter a CTL* state formula.');
        return;
    }
    try { active = worker = new Worker(workerUrl); } catch (e) { fail(String(e)); return; }
    el('check').disabled = true; el('stop').hidden = false; el('status').textContent = 'Checking…';
    active.onerror = event => { if (active === worker) fail(event.message); };
    active.onmessage = ({ data }) => {
        if (active !== worker) return;
        if (data.type === 'error') { fail(data.message); return; }
        if (data.type === 'stage') {
            stages.push(data); el('stages').add(new Option(data.name));
            el('status').textContent = 'Recolored ' + data.name; return;
        }
        end('Check complete.'); diagram.setStages(stages); el('stages').selectedIndex = stages.length - 1;
        showStage(); el('result').hidden = false;
    };
    active.postMessage({ wasm: el('wasm').textContent.trim(), grammar: el('grammar').value, query: el('query').value });
};
el('save').onclick = () => {
    const url = URL.createObjectURL(new Blob([el('output').textContent], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a'); link.download = 'recolored.hrg'; link.href = url;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
};
