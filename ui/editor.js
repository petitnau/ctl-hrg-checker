// Vertex keys stay stable across layout and edits, including sparse input IDs.
function ruleSource(rule) {
    const labels = new Map(rule.vertices.map(v => ['v' + v.id, '(' + v.id + ':' + v.colors.join(',') + ')']));
    for (let p = 0; p < rule.arity; p++) labels.set('p' + p, '{' + p + '}');
    const parts = [], used = new Set();
    function node(key) { used.add(key); return key === null ? '?' : labels.get(key); }
    for (const [from, to] of rule.edges) parts.push(node(from) + ' --> ' + node(to));
    for (const h of rule.holes) {
        const label = '[' + h.id + ':' + h.symbol + ']';
        if (!h.ports.length) parts.push(label);
        h.ports.forEach((v, i) => parts.push(label + ' -' + i + '- ' + node(v)));
    }
    for (const [key, label] of labels) if (!used.has(key)) parts.push(label);
    return rule.symbol + ' : ' + parts.join('; ');
}

// A symbol has one arity across every alternative and every occurrence, including
// recursive occurrences in its own alternatives.
function resizeRule(original, symbol, arity) {
    if (original.symbol !== symbol && !original.holes.some(h => h.symbol === symbol)) return;
    const rule = structuredClone(original), promoted = new Map();
    const used = new Set(rule.vertices.map(v => v.id));
    let next = 0;
    function freshVertex() {
        while (used.has(next)) next++;
        const id = next++;
        rule.vertices.push({id, colors:[]});
        return 'v'+id;
    }
    for (const hole of rule.holes) {
        if (hole.symbol !== symbol) continue;
        hole.ports = hole.ports.slice(0, arity);
        while (hole.ports.length < arity) hole.ports.push(null);
    }
    if (rule.symbol === symbol) {
        function retainEndpoint(key) {
            if (key === null || key[0] !== 'p' || Number(key.slice(1)) < arity) return key;
            if (!promoted.has(key)) promoted.set(key, freshVertex());
            return promoted.get(key);
        }
        if (arity < rule.arity) {
            rule.edges = rule.edges.map(edge => edge.map(retainEndpoint));
            for (const hole of rule.holes) hole.ports = hole.ports.map(retainEndpoint);
        }
        rule.arity = arity;
    }
    rule.vertices.sort((a,b) => a.id-b.id);
    return {rule, promoted};
}

// Within one derivation the two bits record whether any marked vertex is
// true or false. A nonterminal may generate several different combinations;
// keep those alternatives separate until a complete start derivation is known.
const noInitial = 1 << 0, trueOnly = 1 << 1, falseOnly = 1 << 2, both = 1 << 3;
function extendOutcomes(prefix,child) {
    let result=0;
    for (let a=0;a<4;a++) if (prefix & (1<<a)) {
        for (let b=0;b<4;b++) if (child & (1<<b)) result |= 1<<(a|b);
    }
    return result;
}
function initialGraphOutcomes(stage, marks) {
    const {rules,starts}=stage.catalog;
    const marked=new Map();
    for (const [origin,vertex] of marks) {
        if (!marked.has(origin)) marked.set(origin,new Set());
        marked.get(origin).add(vertex);
    }
    const parents=new Map(), ready=[], queued=new Uint8Array(rules.length);
    function schedule(i) {
        if (!queued[i]) {queued[i]=1;ready.push(i);}
    }
    const local=rules.map((r,i)=>{
        let mask=0;
        const selected=marked.get(stage.origins[i]);
        if (selected) for (const v of r.vertices) {
            if (selected.has(v.id)) mask |= v.colors.includes(stage.color)?1:2;
        }
        for (const h of r.holes) {
            if (!parents.has(h.symbol)) parents.set(h.symbol,[]);
            parents.get(h.symbol).push(i);
        }
        if (!r.holes.length) schedule(i);
        return 1<<mask;
    });

    // Start with terminal productions. Each newly realizable outcome wakes
    // the productions that can use it, including recursive ones.
    const possible=new Map();
    for (let k=0;k<ready.length;k++) {
        const i=ready[k], rule=rules[i]; queued[i]=0;
        let found=local[i];
        for (const h of rule.holes) {
            found=extendOutcomes(found,possible.get(h.symbol) || 0);
            if (!found) break;
        }
        const previous=possible.get(rule.symbol) || 0;
        if (found & ~previous) {
            possible.set(rule.symbol,previous|found);
            for (const parent of parents.get(rule.symbol) || []) schedule(parent);
        }
    }
    return starts.reduce((total,symbol)=>total|(possible.get(symbol) || 0),0);
}
function familyVerdict(outcomes) {
    if (!outcomes) return ['The grammar generates no graphs.'];
    function scope(matches) {
        if (!(outcomes & matches)) return 'No generated graph';
        return outcomes & ~matches ? 'Some generated graphs' : 'Every generated graph';
    }
    const every=scope(noInitial|trueOnly), exists=scope(trueOnly|both);
    const lines=[
        every+(every==='Some generated graphs'?' satisfy':' satisfies')+' the property from every initial vertex.',
        exists+(exists==='Some generated graphs'?' have':' has')+' at least one initial vertex that satisfies it.'
    ];
    if (outcomes & noInitial) lines.push(outcomes===noInitial
        ? 'No graph has an initial vertex, so the first statement holds vacuously.'
        : 'Graphs without initial vertices satisfy the first condition vacuously.');
    return lines;
}

const editor = (() => {
    const panel = el('editor-inspector'), tools = el('editor-tools');
    const history = [], future = [];
    let rules, starts, colors = [], index = 0, selected, operation;
    let message = '', pickerPoint, movingTile, positioning = false;
    const picker = el('hyperedge-picker'), grid = el('hyperedge-grid'), holeTool = el('add-hole');
    const sketch = createCanvas(el('sketch'), {
        vertex:addVertex, link:connect, pin:attach, choosePin, pick, blank, reposition:schedulePosition,
        from:key=>{ operation={kind:'arrow',from:key}; selected=null; inspect(); },
        moved(key,before) {
            const points = sketch.points(), after = points.get(key);
            points.set(key,before); remember(); points.set(key,after);
            previewRule(index,true);
            if (!operation) selected=key;
            inspect();
        }
    });
    const overview = createProductionOverview(el('productions'), {
        selectRule: selectProduction,
        addRule: symbol => createProduction(symbol, ranks().get(symbol)),
        stepPorts(symbol, delta) {
            const count = ranks().get(symbol) + delta;
            if (count >= 0) changeSymbol(symbol, count, count === 0 && starts.includes(symbol));
        },
        toggleStart: symbol => changeSymbol(symbol, 0, !starts.includes(symbol)), deleteProduction
    });
    function previewRule(i,force=false) {
        overview.draw(i, rules[i], sketch.rulePoints(i, rules[i]),force);
    }
    function ranks() {
        const map = new Map(starts.map(s => [s, 0]));
        for (const r of rules) {
            map.set(r.symbol, r.arity);
            for (const h of r.holes) map.set(h.symbol, h.ports.length);
        }
        return map;
    }
    function unused(ids) {
        const taken = new Set(ids);
        let id = 0;
        while (taken.has(id)) id++;
        return id;
    }
    function snapshot() {
        return {rules, starts, colors, index, example:exampleName, property:propertyState(), layout:sketch.checkpoint()};
    }
    function historyButtons() {
        el('undo-edit').disabled = !history.length;
        el('redo-edit').disabled = !future.length;
    }
    function remember(markedRule) {
        if (!rules) return;
        history.push({...snapshot(),markedRule});
        if (history.length > 50) history.shift();
        future.length = 0;
        historyButtons();
    }
    function validate() {
        const invalid = [];
        rules.forEach((rule,i) => {
            const count = rule.holes.reduce((n,h) => n + h.ports.filter(p => p === null).length, 0);
            overview.mark(i,count);
            if (count) invalid.push('R'+(i+1)+' has '+count+' unwired port'+(count===1?'':'s'));
        });
        el('grammar-error').textContent = invalid.length ? invalid.join(' · ')+'.' : '';
        setGrammarValid(!invalid.length);
    }
    function selectProduction(i, selection=null) {
        index = i; selected = selection; operation = null; message = '';
        overview.select(index);
        const r = rules[index];
        tools.hidden = false;
        for (const id of ['select-tool','add-vertex','add-hole','zoom-out','zoom-in','zoom-fit','svg-save']) el(id).disabled = !r;
        el('add-arrow').disabled = !r || (!r.arity && !r.vertices.length);
        if (r) sketch.open(index,r);
        else sketch.close();
        inspect();
    }
    function refresh(nextIndex, example = 'custom', selection=null) {
        el('example').value = exampleName = example;
        edited();
        overview.build(rules,starts,ranks());
        rules.forEach((r,i) => {
            sketch.ensureLayout(i,r);
            previewRule(i);
        });
        el('color-count').value = colors.length;
        el('color-minus').disabled = !colors.length;
        el('color-minus').title = colors.length ? 'Remove c'+colors[colors.length-1]+' and its labels' : 'Remove color';
        el('color-plus').title = 'Add c'+unused(colors);
        selectProduction(Math.min(Math.max(0,nextIndex),rules.length-1),selection);
        validate(); historyButtons();
    }
    function travel(from,to) {
        if (!from.length) return;
        const prior = from.pop();
        to.push({...snapshot(),markedRule:prior.markedRule});
        if (prior.markedRule!==undefined) {
            rules=prior.rules;
            marksChanged(prior.markedRule,prior.example);
            historyButtons();
            return;
        }
        ({rules,starts,colors} = prior);
        sketch.restore(prior.layout);
        if (propertyFamily!==prior.property.family) loadProperties(prior.property.family,prior.property);
        refresh(prior.index,prior.example);
    }
    el('undo-edit').onclick = () => travel(history,future);
    el('redo-edit').onclick = () => travel(future,history);
    function marksChanged(i,example) {
        el('example').value=exampleName=example;
        previewRule(i);
        if (i===index) inspect();
        updateInitialVerdict();
        diagram.updateMarks(i);
    }
    function toggleInitial(id) {
        remember(index);
        const rule=rules[index];
        const vertices=rule.vertices.map(v=>v.id===id?{...v,initial:!v.initial}:v);
        rules=rules.slice(); rules[index]={...rule,vertices};
        marksChanged(index,'custom');
    }
    function editRule(change, selection=null, placements=[]) {
        remember();
        const rule = structuredClone(rules[index]);
        change(rule);
        rule.vertices.sort((a,b)=>a.id-b.id); rule.holes.sort((a,b)=>a.id-b.id);
        for (const [k,p] of placements) sketch.points().set(k,p);
        rules = rules.slice(); rules[index] = rule;
        el('example').value = exampleName = 'custom';
        selected=selection; operation=null; message='';
        edited();
        overview.build(rules,starts,ranks());
        previewRule(index); validate();
        el('add-arrow').disabled = !rule.arity && !rule.vertices.length;
        inspect();
    }
    el('add-symbol').onclick = () => createProduction(unused(ranks().keys()),0);
    el('color-plus').onclick = () => {
        remember(); colors = [...colors,unused(colors)];
        refresh(index,'custom',selected);
    };
    el('color-minus').onclick = () => {
        if (!colors.length) return;
        remember();
        const removed = colors[colors.length-1];
        colors = colors.slice(0,-1);
        rules = rules.map(r => r.vertices.some(v=>v.colors.includes(removed)) ?
            {...r, vertices:r.vertices.map(v=>({...v,colors:v.colors.filter(c=>c!==removed)}))} : r);
        refresh(index,'custom',selected);
    };
    function append(tag, text) {
        const e = document.createElement(tag);
        if (text) e.textContent = text;
        panel.append(e);
        return e;
    }
    function button(text, fn) { const b = append('button', text); b.onclick = fn; return b; }
    function cancel() { selected = operation = null; message = ''; inspect(); }
    function start(kind) { selected = null; operation = {kind}; message = ''; inspect(); }
    function createProduction(symbol, arity) {
        const rule = {symbol, arity, vertices:[], edges:[], holes:[]};
        remember();
        rules = [...rules,rule];
        refresh(rules.length-1);
    }
    function deleteProduction(i) {
        remember();
        sketch.removeRule(i);
        rules = rules.filter((_,j)=>i!==j);
        refresh(index - Number(i < index));
    }
    function changeSymbol(symbol, arity, start) {
        const oldArity = ranks().get(symbol), wasStart = starts.includes(symbol);
        if (oldArity === arity && wasStart === start) return;
        remember();
        if (oldArity !== arity) {
            rules = rules.map((previous,i) => {
                const change = resizeRule(previous,symbol,arity);
                if (!change) return previous;
                sketch.updatePorts(i,previous,change.rule,change.promoted);
                return change.rule;
            });
            if (!rules.some(r=>r.symbol===symbol || r.holes.some(h=>h.symbol===symbol))) {
                rules = [...rules,{symbol,arity,vertices:[],edges:[],holes:[]}];
            }
        }
        if (start !== wasStart) starts = start ? [...starts,symbol] : starts.filter(n=>n!==symbol);
        refresh(index);
    }
    function openPicker(event) {
        start('hole');
        pickerPoint = event ? sketch.world(event) : null;
        picker.style.removeProperty('left'); picker.style.removeProperty('top'); picker.style.removeProperty('bottom');
        const options = [...ranks()].sort(([a],[b]) => a-b);
        picker.style.setProperty('--columns', Math.min(3,options.length));
        grid.replaceChildren();
        for (const [symbol,arity] of options) {
            const tile=document.createElement('button'), glyph=document.createElement('span');
            tile.type='button'; tile.className='hyperedge-tile'; tile.draggable=true;
            glyph.className='hyperedge-symbol'; glyph.textContent='N';
            const sub=document.createElement('sub'); sub.textContent=symbol; glyph.append(sub);
            const count=document.createElement('small'); count.textContent=arity+(arity===1?' port':' ports');
            tile.setAttribute('aria-label','N'+symbol+' · '+count.textContent);
            tile.append(glyph,count); grid.append(tile);
            tile.onclick=()=>{
                const position=pickerPoint;
                operation={kind:'place',symbol,arity}; inspect(); el('sketch').focus({preventScroll:true});
                if (position) placeHole(position);
            };
            tile.ondragstart=e=>{
                movingTile={symbol,arity}; e.dataTransfer.effectAllowed='copy';
                e.dataTransfer.setData('text/plain','N'+symbol);
            };
            tile.ondragend=()=>{movingTile=null;};
        }
        if (event) {
            const frame=picker.parentElement.getBoundingClientRect();
            picker.style.bottom='auto';
            picker.style.left=Math.max(4, Math.min(event.clientX-frame.left,frame.width-picker.offsetWidth-4))+'px';
            picker.style.top=Math.max(4, Math.min(event.clientY-frame.top,frame.height-picker.offsetHeight-4))+'px';
        }
        grid.firstElementChild?.focus({preventScroll:true});
    }
    holeTool.onclick=()=>{
        if (picker.hidden) openPicker();
        else {cancel();holeTool.focus();}
    };
    picker.addEventListener('keydown',e=>{
        if(e.key==='Escape') { e.stopPropagation(); cancel(); holeTool.focus(); return; }
        const items=Array.from(grid.children), i=items.indexOf(e.target), cols=Math.min(3,items.length);
        const delta={ArrowLeft:-1,ArrowRight:1,ArrowUp:-cols,ArrowDown:cols}[e.key];
        if (delta!==undefined && i>=0) {
            e.preventDefault();items[Math.max(0,Math.min(items.length-1,i+delta))].focus();
        }
    });
    function dismissPicker(e) {
        if (!picker.hidden && !picker.contains(e.target) && !holeTool.contains(e.target)) cancel();
    }
    document.addEventListener('pointerdown',dismissPicker,true);
    document.addEventListener('focusin',dismissPicker);
    const surface=el('sketch');
    surface.addEventListener('contextmenu',e=>{
        if (e.target.closest('[data-node],[data-edge]')) return;
        e.preventDefault();openPicker(e);
    });
    surface.addEventListener('dragover',e=>{
        if (movingTile) {e.preventDefault();e.dataTransfer.dropEffect='copy';}
    });
    surface.addEventListener('drop',e=>{
        if (!movingTile) return;
        e.preventDefault();
        operation={kind:'place',...movingTile}; movingTile=null;
        placeHole(sketch.world(e));
    });
    function placeHole(p) {
        const {symbol,arity}=operation, r=rules[index];
        const id=unused(r.holes.map(h=>h.id)), hole={id,symbol,ports:Array(arity).fill(null)};
        editRule(rule=>rule.holes.push(hole),null,[['h'+id,p]]);
    }
    function choosePin(id,i) {
        operation={kind:'wire',id,next:i};
        selected=null; message=''; inspect();
    }
    function attach(id,i,to) {
        if (rules[index].holes.find(h=>h.id===id).ports[i]===to) { cancel(); return; }
        editRule(r=>{r.holes.find(h=>h.id===id).ports[i]=to;});
    }
    function addVertex(point) {
        const id=unused(rules[index].vertices.map(v=>v.id)), key='v'+id;
        editRule(r=>r.vertices.push({id,colors:[]}),key,[[key,point]]);
    }
    function connect(from,to,point) {
        const rule=rules[index];
        if (rule.edges.some(([a,b])=>a===from && b===to)) {
            selected=from+'>'+to; operation=null; message='This transition already exists.'; inspect(); return;
        }
        const id=to ? null : unused(rule.vertices.map(v=>v.id)), dest=to || 'v'+id;
        editRule(r=>{
            if (!to) r.vertices.push({id,colors:[]});
            r.edges.push([from,dest]);
        },to?from+'>'+dest:dest,to?[]:[[dest,point]]);
    }
    function deleteSelection() {
        if (!selected) return;
        const key=selected, id=Number(key.slice(1));
        if (key.includes('>')) {
            editRule(r=>{r.edges=r.edges.filter(([a,b])=>a+'>'+b!==key);}); return;
        }
        if (key[0]==='h') {editRule(r=>{r.holes=r.holes.filter(h=>h.id!==id);});return;}
        if (key[0]==='p') {message='External ports belong to the production signature.';inspect();return;}
        editRule(r=>{
            for (const h of r.holes) h.ports = h.ports.map(p=>p===key ? null : p);
            r.vertices=r.vertices.filter(v=>v.id!==id);
            r.edges=r.edges.filter(([a,b])=>a!==key && b!==key);
        });
    }
    function positionPanel() {
        if (panel.hidden || !selected) return;
        const attr=selected.includes('>')?'data-edge':'data-node';
        const target=surface.querySelector('['+attr+'="'+selected+'"]');
        if (!target) {panel.hidden=true;return;}
        const box=target.getBoundingClientRect(), frame=panel.parentElement.getBoundingClientRect();
        const outside=box.right<frame.left || box.left>frame.right || box.bottom<frame.top || box.top>frame.bottom;
        panel.style.visibility=outside?'hidden':'';
        if (outside) return;
        const cx=(box.left+box.right)/2-frame.left, above=box.top-frame.top-panel.offsetHeight-5;
        panel.style.left=Math.max(3,Math.min(cx-panel.offsetWidth/2,frame.width-panel.offsetWidth-3))+'px';
        panel.style.top=Math.max(3,Math.min(above<3?box.bottom-frame.top+5:above,frame.height-panel.offsetHeight-3))+'px';
    }
    function schedulePosition() {
        if (panel.hidden || positioning) return;
        positioning=true;
        requestAnimationFrame(()=>{positioning=false;positionPanel();});
    }
    new ResizeObserver(schedulePosition).observe(surface);
    function inspectNode() {
        if (selected[0]==='p' && !selected.includes('>')) return;
        if (selected[0]==='v' && !selected.includes('>')) {
            const id=Number(selected.slice(1)), v=rules[index].vertices.find(v=>v.id===id);
            const initial=button('Initial',()=>toggleInitial(id));
            initial.setAttribute('aria-pressed',Boolean(v.initial));
            initial.title='Initial vertex'; initial.setAttribute('aria-label','Initial vertex');
            const toggle=c=>editRule(r=>{
                const item=r.vertices.find(v=>v.id===id);
                item.colors=item.colors.includes(c)?item.colors.filter(x=>x!==c):[...item.colors,c].sort((a,b)=>a-b);
            },selected);
            for (const c of colors) {
                const b=button('c'+c,()=>toggle(c)); b.setAttribute('aria-pressed',v.colors.includes(c));
            }

        }
        const kind=selected.includes('>')?'transition':selected[0]==='h'?'hyperedge':'vertex';
        const del=button('',deleteSelection);del.className='trash';del.title='Delete '+kind;
        del.setAttribute('aria-label',del.title);
        const icon=shape(del,'svg',{viewBox:'0 0 24 24','aria-hidden':'true'});
        shape(icon,'path',{d:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
            fill:'none',stroke:'currentColor','stroke-width':1.7,'stroke-linecap':'round','stroke-linejoin':'round'});
    }
    function inspect() {
        panel.replaceChildren();
        const kind=operation?.kind;
        const modes={'select-tool':[],'add-vertex':['vertex'],'add-arrow':['arrow'],'add-hole':['hole','place','wire']};
        for (const [id,kinds] of Object.entries(modes)) el(id).setAttribute('aria-pressed',id==='select-tool' ? !kind : kinds.includes(kind));
        picker.hidden=kind!=='hole'; holeTool.setAttribute('aria-expanded',!picker.hidden);
        if (rules?.[index]) sketch.render(rules[index],selected,operation);
        if (!kind && selected) inspectNode();
        el('tool-hint').textContent=message || (kind==='place'?'Place N'+operation.symbol+' on the canvas.':
            kind==='wire'?'Choose an endpoint for port '+operation.next+'.':'');
        panel.hidden=!panel.childElementCount;
        positionPanel();
    }
    function pick(key) {
        message='';
        const endpoint=!key.includes('>') && (key[0]==='v'||key[0]==='p');
        if (['arrow','wire'].includes(operation?.kind)) {
            if (!endpoint) { message='Choose a vertex or external port.'; inspect(); return; }
            if (operation.kind==='arrow') {
                if (operation.from) connect(operation.from,key);
                else {operation.from=key;inspect();}
            } else attach(operation.id,operation.next,key);
            return;
        }
        selected=key;operation=null;
        inspect();
    }
    function blank(p) {
        const kind=operation?.kind;
        if (kind==='vertex') addVertex(p);
        else if (kind==='place') placeHole(p);
        else if (kind==='wire') attach(operation.id,operation.next,null);
        else if (kind==='arrow' && operation.from) connect(operation.from,null,p);
        else if (!kind) {cancel();return false;}
        return true;
    }
    el('select-tool').onclick=cancel;
    for (const [id,kind] of [['add-vertex','vertex'],['add-arrow','arrow']]) {
        el(id).onclick=()=>{start(kind);if (['vertex','arrow'].includes(kind)) el('sketch').focus({preventScroll:true});};
    }
    tools.closest('.diagram-panel').addEventListener('keydown',e=>{
        if (inputPending || tools.hidden || e.target.closest('input,textarea,select,[contenteditable=true]')) return;
        if (e.key==='Escape') cancel();
        if (e.target.closest('#sketch') && ['Backspace','Delete'].includes(e.key)) {e.preventDefault();deleteSelection();}
        if (!e.ctrlKey && !e.metaKey) return;
        const key=e.key.toLowerCase();
        if (key==='z' || (key==='y' && e.ctrlKey)) {
            e.preventDefault();
            el(key==='y' || e.shiftKey ? 'redo-edit' : 'undo-edit').click();
        }
    });
    el('zoom-in').onclick = () => sketch.zoom(1.4);
    el('zoom-out').onclick = () => sketch.zoom(1/1.4);
    el('zoom-fit').onclick = () => sketch.zoom(0);
    el('svg-save').onclick = () => saveSvg(sketch.export(),'input-rule-'+(index+1));
    return {
        rulePoints: i => sketch.rulePoints(i),
        initialVertices() {
            return (rules || []).flatMap((rule,i)=>rule.vertices.filter(v=>v.initial).map(v=>[i+1,v.id]));
        },
        source: () => [['start', ...starts].join(' '), ...rules.map(ruleSource)].join('\n'),
        install(data, layouts, example) {
            remember();
            sketch.restore(); loadProperties(example);
            rules = data.rules; starts = data.starts;
            if (examples[example]) {
                // In the examples, v0 is the entry in each start alternative.
                for (const r of rules) if (starts.includes(r.symbol)) {
                    const entry=r.vertices.find(v=>v.id===0);
                    if (entry) entry.initial=true;
                }
            }
            colors = [...new Set([0,...rules.flatMap(r=>r.vertices.flatMap(v=>v.colors))])].sort((a,b)=>a-b);
            layouts.forEach((nodes,i)=>sketch.seed(i,rules[i],nodes));
            refresh(0,example);
        }
    };
})();
