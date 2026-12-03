// Layout runs independently from property checking. Only importing a grammar
// needs a worker for the editor. Subsequent edits use its existing coordinates.
function saveSvg(svg,filename) {
    const link=document.createElement('a');
    const href=URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)],{type:'image/svg+xml'}));
    link.href=href; link.download=filename+'.svg'; link.click();
    setTimeout(()=>URL.revokeObjectURL(href),1000);
}
const verdictLabels = {
    false:'False in this rule',
    sometimes:'True here, varies by occurrence',
    always:'True in every occurrence'
};
const diagram = (() => {
    const url=URL.createObjectURL(new Blob([el('viz-source').textContent,'\n',el('worker-source').textContent],
        {type:'text/javascript'}));
    let inputWorker, resultWorker, resultRules=[], currentRule=0, svg, scale=1;
    const wasm=el('wasm').textContent.trim(), canvas=el('result-canvas');
    function loading(value) {
        for (const id of ['productions','editor-tools','diagram-canvas','editor-inspector','hyperedge-picker','add-symbol','color-plus','color-minus']) el(id).inert=value;
        el('productions').setAttribute('aria-busy',value);
        inputPending=value; updateCheck();
    }
    function cancelInput() {
        inputWorker?.terminate(); inputWorker=null; loading(false);
    }
    function loadInput(example) {
        cancelInput(); edited(); loading(true);
        let w, catalog;
        const layouts=[];
        function fail(message) {
            cancelInput(); el('example').value=exampleName;
            el('error').textContent=message;
        }
        try { w=inputWorker=new Worker(url); } catch (e) {fail(String(e));return;}
        function next() {
            if (layouts.length < catalog.rules.length) w.postMessage({type:'preview',rule:layouts.length});
            else { cancelInput(); editor.install(catalog,layouts,example); }
        }
        w.onerror=e=>{if(w===inputWorker) fail(e.message);};
        w.onmessage=({data})=>{
            if (w!==inputWorker) return;
            if (data.type==='error') {fail(data.message);return;}
            if (data.type==='catalog') {catalog=data; next();}
            if (data.type==='preview' || data.type==='preview-error') {layouts.push(data.nodes || []); next();}
        };
        w.postMessage({type:'open',editable:true,wasm,grammar:examples[example].grammar});
    }
    const gallery=createProductionOverview(el('result-productions'),{selectRule:drawResult,points:i=>editor.rulePoints(resultRules[i].origin-1)},true);
    for (const [verdict,label] of Object.entries(verdictLabels)) {
        const item=document.createElement('span'), icon=document.createElement('i');
        icon.dataset.verdict=verdict; icon.setAttribute('aria-hidden','true');
        item.append(icon,label); el('verdict-legend').append(item);
    }
    function clearResult() {
        resultWorker?.terminate(); resultWorker=null; svg=null; resultRules=[];
        el('result-frame').hidden=el('verdict-legend').hidden=true;
        el('diagram-status').textContent=''; gallery.clear(); el('drawing').replaceChildren();
    }
    function drawResult(index,resetZoom=true) {
        const rule=resultRules[index], points=editor.rulePoints(rule.origin-1);
        currentRule=index; gallery.select(index); if (resetZoom) scale=1;
        const drawing=el('drawing');
        drawing.replaceChildren(); el('result-frame').hidden=false;
        svg=shape(drawing,'svg',{xmlns:'http://www.w3.org/2000/svg',role:'img',
            'aria-label':'Result rule '+(index+1)+' for N'+rule.symbol+', from R'+rule.origin});
        const marker=el('draw-tip').cloneNode(true); marker.id='result-tip'; shape(svg,'defs',{}).append(marker);
        const scene=shape(svg,'g',{});
        paintRule(scene,rule,points,{readOnly:true,marker:marker.id});
        if (!scene.childElementCount) shape(scene,'text',{x:0,y:0,fill:'#466164','font-size':14},'Empty graph');
        const box=scene.getBBox(), pad=24;
        svg.setAttribute('viewBox',[box.x-pad,box.y-pad,box.width+2*pad,box.height+2*pad].join(' '));
        fit(); if (resetZoom) canvas.scrollTo(0,0);
    }
    function fit() {
        if (!svg) return;
        const box=svg.viewBox.baseVal;
        const ratio=Math.min(1.35,(canvas.clientWidth-18)/box.width,(canvas.clientHeight-50)/box.height)*scale;
        svg.style.width=Math.max(1,box.width*ratio)+'px'; svg.style.height=Math.max(1,box.height*ratio)+'px';
    }
    new ResizeObserver(fit).observe(canvas);
    function updateMarks(changedIndex) {
        const marked=new Set(editor.initialVertices().map(([r,v])=>r+':'+v));
        resultRules.forEach((rule,i)=>{
            if (changedIndex!==undefined && rule.origin!==changedIndex+1) return;
            for (const v of rule.vertices) v.initial=marked.has(rule.origin+':'+v.id);
            if (changedIndex!==undefined) {
                gallery.redrawVisible(i);
                if (i===currentRule) drawResult(i,false);
            }
        });
    }
    function showResult(stage) {
        clearResult();
        if (!stage.rules) {el('diagram-status').textContent='No complete derivation.';return;}
        const fail=msg=>{clearResult(); el('diagram-status').textContent=msg;};
        function display(data) {
            // Each refined RHS inherits the source geometry and local vertex IDs.
            const masks=new Map();
            for (let i=0;i<stage.rows.length;i+=3) masks.set(stage.rows[i]+':'+stage.rows[i+1],stage.rows[i+2]);
            const ranks=new Map();
            resultRules=data.rules.map((rule,i)=>{
                const origin=stage.origins[i]; ranks.set(rule.symbol,rule.arity);
                const vertices=rule.vertices.map(v=>{
                    const holds=v.colors.includes(stage.color);
                    const verdict=!holds?'false':masks.get(origin+':'+v.id)===1?'always':'sometimes';
                    return {...v,verdict,colors:v.colors.filter(c=>c!==stage.color)};
                });
                return {...rule,origin,vertices};
            });
            updateMarks();
            gallery.build(resultRules,data.starts,ranks);
            el('verdict-legend').hidden=false;
            const start=new Set(data.starts);
            drawResult(Math.max(0,resultRules.findIndex(rule=>start.has(rule.symbol))));
        }
        if (stage.catalog) {display(stage.catalog);return;}
        let w;
        try { w=resultWorker=new Worker(url); } catch(e) {fail(String(e)); return;}
        w.onerror=e=>{if(w===resultWorker) fail(e.message);};
        w.onmessage=({data})=>{
            if (w!==resultWorker) return;
            if (data.type==='error') {fail(data.message);return;}
            if (data.type!=='catalog') return;
            w.terminate(); resultWorker=null; display(data);
        };
        w.postMessage({type:'open',editable:true,wasm,grammar:stage.grammar});
    }
    for (const [id,factor] of [['zoom-out',1/1.4],['zoom-fit',0],['zoom-in',1.4]]) {
        el('result-'+id).onclick=()=>{scale=factor?Math.min(8,Math.max(.25,scale*factor)):1; fit();};
    }
    el('result-svg-save').onclick=()=>{
        if (!svg) return;
        const copy=svg.cloneNode(true); copy.removeAttribute('style'); saveSvg(copy,'result-rule-'+(currentRule+1));
    };
    return {loadInput,cancelInput,clearResult,showResult,updateMarks};
})();
diagram.loadInput('chain');
