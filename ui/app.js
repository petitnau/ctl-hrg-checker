const el = id => document.getElementById(id);
const examples = EXAMPLE_GRAMMARS;
const preset=el('property-preset'), query=el('query');
const workerUrl = URL.createObjectURL(new Blob([el('worker-source').textContent], { type: 'text/javascript' }));
let worker, stages = [], propertyFamily, listedProperties=[], previousChoice;
const customQueries={formula:'', automaton:'all\ninitial 0\naccept 0\n0 * -> 0'};
let grammarValid = false, inputPending = false, exampleName = 'chain';
for (const [id,example] of Object.entries(examples)) el('example').add(new Option(example.name,id),el('example').lastElementChild);

function propertyState() {
    return {family:propertyFamily, choice:preset.value, text:query.value};
}
function paperProperty() {
    return listedProperties[preset.value];
}
function propertyLabel(p) { return typeof p==='string' ? p : p.label; }
function chooseProperty(previousText) {
    const p=paperProperty();
    query.hidden = p!==undefined;
    if (p!==undefined) query.value=typeof p==='string'?p:p.formula ?? p.automaton;
    else {
        const auto=preset.value==='automaton';
        const prevAuto=/^(all|exists)(?:\s|$)/.test(previousText?.trim() || '');
        query.value=previousText!==undefined && auto===prevAuto ? previousText : customQueries[preset.value];
        query.placeholder=auto?'Büchi automaton':'AF c2';
    }
    previousChoice=preset.value;
}
function loadProperties(family,saved) {
    propertyFamily=family;
    listedProperties=[];
    const seen=new Set(), groups=[];
    function group(label,properties) {
        const optgroup=document.createElement('optgroup'); optgroup.label=label;
        for (const p of properties) {
            const name=propertyLabel(p);
            if (seen.has(name)) continue;
            seen.add(name);
            optgroup.append(new Option(name,listedProperties.length)); listedProperties.push(p);
        }
        if (optgroup.childElementCount) groups.push(optgroup);
    }
    const example=examples[family];
    if (example) group(example.name,example.properties);
    group(example?'Other paper properties':'Paper properties',Object.values(examples).flatMap(e=>e.properties));
    preset.replaceChildren(...groups,new Option('Custom formula…','formula'),new Option('Custom Büchi automaton…','automaton'));
    preset.value=saved?.choice ?? (example?'0':'formula');
    chooseProperty(saved?.text);
}
preset.onchange=()=>{
    if (Object.hasOwn(customQueries,previousChoice)) customQueries[previousChoice]=query.value;
    edited(); chooseProperty(Object.hasOwn(customQueries,previousChoice)?undefined:query.value);
    if (!query.hidden) query.focus({preventScroll:true});
};
function updateInitialVerdict() {
    const out=el('initial-verdict'), stage=stages.at(-1);
    out.replaceChildren();
    out.hidden=!stage || Boolean(worker) || el('result').hidden;
    if (out.hidden) return;
    const marks=editor.initialVertices();
    const outcomes=initialGraphOutcomes(stage,marks);
    for (const sentence of familyVerdict(outcomes)) {
        const line=document.createElement('span');
        line.textContent=sentence; out.append(line);
    }
    out.title=marks.map(([r,v])=>'R'+r+' · v'+v).join(', ');
}
function updateCheck() { el('check').disabled = !grammarValid || inputPending || Boolean(worker); }
function setGrammarValid(value) { grammarValid=value; updateCheck(); }
function end(message = '') {
    if (worker) worker.terminate();
    worker = undefined;
    el('stop').hidden = true;
    updateCheck();
    el('status').textContent = message;
}
function edited() {
    end();
    el('result').hidden = true;
    el('error').textContent = '';
    stages = []; updateInitialVerdict();
    diagram.clearResult();
}
el('query').oninput = edited;
el('example').onchange = () => diagram.loadInput(el('example').value);
el('new-grammar').onclick = () => {
    diagram.cancelInput();
    editor.install({starts:[0], rules:[{symbol:0,arity:0,vertices:[],edges:[],holes:[]}]},[], 'custom');
};
function showStage() {
    diagram.showResult(stages[el('stages').selectedIndex]);
}
el('stages').onchange = showStage;
el('stop').onclick = () => { end('Stopped.'); el('result').hidden = true; };
el('check').onclick = () => {
    if (el('check').disabled) return;
    edited(); stages = []; el('stages').replaceChildren();
    let active;
    const fail = message => { end(); el('error').textContent = message; };
    const direct = /^(all|exists)$/.test(el('query').value.trim().split(/\r?\n/)[0].trim());
    if ((preset.value==='automaton' || Boolean(paperProperty()?.automaton)) !== direct) {
        fail(preset.value==='automaton' ? 'Start the automaton with all or exists on its own line.' : 'Enter a CTL* state formula.');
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
            return;
        }
        stages.at(-1).catalog=data.catalog;
        end(); el('stages').selectedIndex = stages.length - 1;
        const stageSelect=el('stages');
        stageSelect.lastElementChild.textContent=paperProperty()?.label || (direct?'Büchi automaton':query.value);
        stageSelect.parentElement.hidden=stages.length<2;
        el('result').hidden=false; updateInitialVerdict(); showStage();
    };
    active.postMessage({ wasm: el('wasm').textContent.trim(), grammar: editor.source(), query: el('query').value });
};
