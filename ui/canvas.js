// Arclength on the rounded hyperedge box, clockwise from the start of its top side.
function roundedBorder(halfWidth) {
    const halfHeight = 22, radius = 7;
    const topLength = 2 * (halfWidth - radius), sideLength = 2 * (halfHeight - radius);
    const quarter = Math.PI * radius / 2;
    const right = topLength + quarter, bottom = right + sideLength + quarter;
    const left = bottom + topLength + quarter, length = left + sideLength + quarter;
    function offset(dx, dy) {
        if (!dx && !dy) dy = 1;
        const t = Math.min(halfWidth / Math.abs(dx), halfHeight / Math.abs(dy));
        const x = t * dx, y = t * dy;
        if (Math.abs(x) <= halfWidth - radius) {
            return dy < 0 ? x + halfWidth - radius : bottom + halfWidth - radius - x;
        }
        if (Math.abs(y) <= halfHeight - radius) {
            return dx > 0 ? right + y + halfHeight - radius : left + halfHeight - radius - y;
        }
        // The ray exits through a rounded corner. Intersect its circle on the far side.
        const cx = Math.sign(dx) * (halfWidth - radius), cy = Math.sign(dy) * (halfHeight - radius);
        const norm = Math.hypot(dx, dy), ux = dx / norm, uy = dy / norm;
        const projection = cx * ux + cy * uy, cross = cx * uy - cy * ux;
        const hit = projection + Math.sqrt(Math.max(0, radius * radius - cross * cross));
        let angle = Math.atan2(hit * uy - cy, hit * ux - cx);
        if (dx > 0 && dy < 0) return topLength + radius * (angle + Math.PI / 2);
        if (dx > 0) return right + sideLength + radius * angle;
        if (dy > 0) return bottom + topLength + radius * (angle - Math.PI / 2);
        if (angle < 0) angle += 2 * Math.PI;
        return left + sideLength + radius * (angle - Math.PI);
    }
    function point(s) {
        s = ((s % length) + length) % length;
        if (s <= topLength) return {x: -halfWidth + radius + s, y: -halfHeight};
        if (s >= right && s <= right + sideLength) return {x: halfWidth, y: -halfHeight + radius + s - right};
        if (s >= bottom && s <= bottom + topLength) return {x: halfWidth - radius - (s - bottom), y: halfHeight};
        if (s >= left && s <= left + sideLength) return {x: -halfWidth, y: halfHeight - radius - (s - left)};
        let cx, cy, angle;
        if (s < right) {
            cx = halfWidth - radius; cy = -halfHeight + radius; angle = (s - topLength) / radius - Math.PI / 2;
        } else if (s < bottom) {
            cx = halfWidth - radius; cy = halfHeight - radius; angle = (s - right - sideLength) / radius;
        } else if (s < left) {
            cx = -halfWidth + radius; cy = halfHeight - radius; angle = (s - bottom - topLength) / radius + Math.PI / 2;
        } else {
            cx = -halfWidth + radius; cy = -halfHeight + radius; angle = (s - left - sideLength) / radius + Math.PI;
        }
        return {x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle)};
    }
    return {offset, point, length};
}

function spaceSockets(offsets, length) {
    if (offsets.length < 2) return offsets;
    const ordered = offsets.map((distance, index) => ({distance, index})).sort((a,b) => a.distance - b.distance);
    // Cut in the widest gap so that a group can straddle the start of the perimeter.
    let cut = 0, widest = -1;
    ordered.forEach(({distance}, i) => {
        const next = i + 1 < ordered.length ? ordered[i+1].distance : ordered[0].distance + length;
        if (next - distance > widest) {
            widest = next - distance;
            cut = (distance + widest / 2) % length;
        }
    });
    for (const item of ordered) item.distance = (item.distance - cut + length) % length;
    ordered.sort((a,b) => a.distance - b.distance);
    const gap = Math.min(26, length / ordered.length), blocks = [];
    // With i * gap subtracted, least-squares separation becomes isotonic regression.
    for (let i = 0; i < ordered.length; i++) {
        let mean = ordered[i].distance - i * gap, count = 1;
        while (blocks.length && blocks.at(-1).mean > mean) {
            const previous = blocks.pop();
            mean = (previous.mean * previous.count + mean * count) / (previous.count + count);
            count += previous.count;
        }
        blocks.push({mean, count});
    }
    const result = [], limit = length - gap * (ordered.length - 0.5);
    let i = 0;
    for (const block of blocks) {
        const start = Math.max(gap / 2, Math.min(limit, block.mean));
        for (let j = 0; j < block.count; j++, i++) {
            result[ordered[i].index] = (cut + start + i * gap) % length;
        }
    }
    return result;
}

function shape(parent, tag, attrs, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
}

function holeWidth(arity) { return Math.max(74, arity*29+12); }

function paintRule(scene, r, points, {selection, op, preview, compact=false, readOnly=false, marker='draw-tip'} = {}) {
    const palette=['#e4eae7','#f5bfba','#bedaf4','#c4e1bb','#e1c9ef','#f5dea1','#afdeda','#f5caa6'];
    function label(parent,x,y,text,attrs={}) {
        return shape(parent,'text',{x,y,fill:'#193e43','text-anchor':'middle','dominant-baseline':'central',
            'font-family':'system-ui,sans-serif','font-size':13,'pointer-events':'none',...attrs},text);
    }
    function socketsFor(h) {
        const p=points.get('h'+h.id), border=roundedBorder(holeWidth(h.ports.length)/2);
        const offsets=h.ports.map((v,i)=>{
            const q=preview?.id===h.id && preview.port===i ? preview.to : points.get(v);
            return q ? border.offset(q.x-p.x,q.y-p.y) : border.offset((i-(h.ports.length-1)/2)*29,22);
        });
        return spaceSockets(offsets,border.length).map(s=>{
            const q=border.point(s);return {x:p.x+q.x,y:p.y+q.y};
        });
    }
    const edgeKey = (a,b) => a+'>'+b;
    function anchor(p,q,key,extra=0) {
        const dx=q.x-p.x, dy=q.y-p.y;
        const length=Math.hypot(dx,dy)||1;
        const k=key.startsWith('p') ? 29/(Math.abs(dx)+Math.abs(dy)||1) : 26/length;
        return [p.x+dx*(k+extra/length),p.y+dy*(k+extra/length)];
    }
    function transition(a,b,paired) {
        const p=points.get(a), q=points.get(b);
        if (a===b) return 'M '+(p.x-15)+' '+(p.y-22)+' c -42 -55 67 -55 33 -2';
        const len=Math.hypot(q.x-p.x,q.y-p.y)||1, bend=paired ? 34 : 0;
        const m={x:(p.x+q.x)/2-(q.y-p.y)*bend/len,y:(p.y+q.y)/2+(q.x-p.x)*bend/len};
        return 'M '+anchor(p,m,a)+' Q '+[m.x,m.y]+' '+anchor(q,m,b,3);
    }
    function focusable(parent,attrs,title) {
        if (compact) return shape(parent,'g',attrs);
        if (readOnly) {
            const g=shape(parent,'g',attrs);
            shape(g,'title',{},title);
            return g;
        }
        const g=shape(parent,'g',{...attrs,tabindex:0,role:'button','aria-label':title});
        shape(g,'title',{},title);
        return g;
    }
    scene.replaceChildren();
    const allEdges=new Set(r.edges.map(([a,b])=>edgeKey(a,b)));
    for (const [a,b] of r.edges) {
        const key=edgeKey(a,b), d=transition(a,b,allEdges.has(edgeKey(b,a)));
        const g=focusable(scene,{'data-edge':key,class:'draw-edge'},'Transition '+a+' to '+b);
        if (!compact) shape(g,'path',{d,fill:'none',stroke:'transparent','stroke-width':15,'data-ui':''});
        shape(g,'path',{d,fill:'none',stroke:selection===key?'#087d71':'#546d70','stroke-width':compact?3:selection===key?3.5:2,'marker-end':'url(#'+marker+')'});
    }
    const holes = r.holes;
    const sockets=new Map(holes.map(h=>[h.id,socketsFor(h)]));
    for (const h of holes) {
        h.ports.forEach((v,i)=>{
            if (v===null || (preview?.id===h.id && preview.port===i)) return;
            const p=sockets.get(h.id)[i], q=points.get(v);
            const end=anchor(q,p,v);
            shape(scene,'path',{d:'M '+p.x+' '+p.y+' L '+end,
                fill:'none',stroke:'#9a7446','stroke-width':compact?2.8:1.8,'stroke-dasharray':'5 4','pointer-events':'none'});
        });
    }
    function node(key,p,title) {
        const current=key===(op?.from ?? selection);
        return focusable(scene,{'data-node':key,transform:'translate('+p.x+' '+p.y+')',
            class:'draw-node'+(current?' chosen':'')},title);
    }
    function bodyStyle(key,fill,stroke) {
        const active=key===(op?.from ?? selection);
        return {fill,stroke:active?'#08796d':stroke,'stroke-width':active?3.5:1.7,class:'node-body'};
    }
    const vertices = new Map(r.vertices.map(v=>['v'+v.id,v]));
    for (const key of [...vertices.keys(),...Array.from({length:r.arity},(_,i)=>'p'+i)]) {
        const port=key[0]==='p', vertex=vertices.get(key), colors=vertex?.colors || [], name=port?'External port ':'Vertex ';
        const verdict=vertex?.verdict;
        const g=node(key,points.get(key),name+key.slice(1)+(colors.length?' · '+colors.map(c=>'c'+c).join(', '):'')+
            (vertex?.initial?' · Initial vertex':'')+(verdict?' · '+verdictLabels[verdict]:''));
        if (vertex?.initial) {
            shape(g,'path',{'data-initial':'',d:'M -51 -30 L -33 -19 M -36 -27 L -33 -19 -42 -19',
                fill:'none',stroke:'#214d55','stroke-width':compact?4:3,'stroke-linecap':'round','stroke-linejoin':'round'});
        }
        if (verdict) {
            const stroke=verdict==='false'?'#ad3941':'#167342';
            const rings=shape(g,'g',{'data-verdict':verdict,fill:'none',stroke,'stroke-width':compact?4:3});
            shape(rings,'circle',{r:30});
            if (verdict==='always') shape(rings,'circle',{r:36});
        }
        if (port) shape(g,'path',{d:'M 0 -29 L 29 0 0 29 -29 0 Z',...bodyStyle(key,'#344f57','#203b42')});
        else {
            shape(g,'circle',{r:26,...bodyStyle(key,colors.length?palette[colors[0]%palette.length]:'#edf5f1','#496a68')});
            if (colors.length>1) colors.forEach((c,i)=>{
                const a=2*Math.PI*i/colors.length-Math.PI/2,b=a+2*Math.PI/colors.length;
                const point=t=>[24.5*Math.cos(t),24.5*Math.sin(t)];
                shape(g,'path',{d:'M 0 0 L '+point(a)+' A 24.5 24.5 0 0 1 '+point(b)+' Z',fill:palette[c%palette.length],'pointer-events':'none'});
            });
        }
        if (compact && port) label(g,0,0,key.slice(1),{fill:'white','font-size':23});
        if (!compact) label(g,0,colors.length?-6:0,key,{'font-weight':650,fill:port?'white':'#183d3b'});
        if (!compact && colors.length) label(g,0,10,colors.length>2?'c'+colors[0]+' +'+(colors.length-1):colors.map(c=>'c'+c).join(' '),{'font-size':10});
        if (compact || readOnly) continue;
        // Keep the handle reachable while crossing the gap below the vertex.
        g.prepend(shape(g,'circle',{r:36,fill:'transparent','data-ui':''}));
        const handle=shape(g,'g',{'data-handle':key,class:'draw-handle','data-ui':'',tabindex:0,role:'button','aria-label':'Draw transition from '+key});
        shape(handle,'title',{},'Drag to draw a transition');
        shape(handle,'circle',{cy:35,r:11,fill:'transparent'});
        shape(handle,'circle',{cy:35,r:6,fill:'white',stroke:'#14796c','stroke-width':2});
    }
    for (const h of holes) {
        const key='h'+h.id, w=holeWidth(h.ports.length), p=points.get(key);
        const g=node(key,p,'Hyperedge '+h.id+' · N'+h.symbol);
        shape(g,'rect',{x:-w/2,y:-22,width:w,height:44,rx:7,...bodyStyle(key,'#fff0d6','#a07a49')});
        label(g,0,-1,compact?'N'+h.symbol:'N'+h.symbol+' · '+key,{'font-size':compact?19:13,'font-weight':650,fill:'#633f18'});
        h.ports.forEach((v,i)=>{
            const pt=sockets.get(h.id)[i], x=pt.x-p.x, y=pt.y-p.y;
            const pin=focusable(g,{'data-pin':i,'data-hole':h.id,class:'draw-pin','data-unwired':v===null}, (v===null?'Connect':'Reconnect')+' port '+i+' of hyperedge '+h.id);
            shape(pin,'circle',{cx:x,cy:y,r:10,fill:v===null?'#fff':'#ffdfaa',stroke:v===null?'#aa392c':'#977141','stroke-width':v===null?2.3:1.5});
            label(pin,x,y,i,{'font-size':compact?13:10,fill:'#5b3816'});
        });
    }
    return sockets;
}

// The input canvas keeps drawing coordinates separate from the formal grammar.
function createCanvas(svg, actions) {
    let layouts = new Map(), layout, rule, selection, operation, gesture, lastTap;
    let seeds = new Map();
    let sockets = new Map(), preview;
    const scene = svg.querySelector('[data-scene]'), overlay = svg.querySelector('[data-overlay]');
    function keys(r) {
        return [...Array.from({length:r.arity}, (_,i) => 'p'+i),
            ...r.vertices.map(v => 'v'+v.id), ...r.holes.map(h => 'h'+h.id)];
    }
    function rulePoints(index, r) {
        const points = layouts.get(index)?.points || seeds.get(index);
        if (r && points && !keys(r).every(key => points.has(key))) return;
        return points;
    }
    // When the signature grows, Graphviz lays out a new graph around positions
    // the user may already have moved. Keep those positions and give new nodes clearance.
    function fillPositions(r, points, incoming) {
        if (!incoming.length) return;
        if (!points.size) {
            for (const [key, p] of incoming) points.set(key, p);
            return;
        }
        const widths = new Map(r.holes.map(h => ['h'+h.id, holeWidth(h.ports.length)/2+10]));
        const halfWidth = key => widths.get(key) || 33;
        const placed = [...points].map(([key,p]) => ({...p,w:halfWidth(key)})).sort((a,b) => a.y-b.y);
        for (const [key, p] of incoming) {
            const w = halfWidth(key);
            let y = p.y;
            for (const other of placed) {
                if (other.y-y >= 78) break;
                if (y-other.y < 78 && Math.abs(p.x-other.x) < w+other.w+12) y = other.y+78;
            }
            const point = {x:p.x, y};
            points.set(key, point);
            const next = placed.findIndex(other => other.y > y);
            placed.splice(next < 0 ? placed.length : next, 0, {...point,w});
        }
    }
    function ensureLayout(index,r) {
        const points = rulePoints(index) || new Map();
        const incoming = keys(r).flatMap((key,i) => points.has(key) ? [] :
            [[key,{x:(i%5)*120, y:Math.floor(i/5)*110}]]);
        fillPositions(r,points,incoming);
        seeds.set(index,points);
        return points;
    }
    function open(index,r) {
        rule = r;
        if (!layouts.has(index)) layouts.set(index,{points:ensureLayout(index,r),view:null});
        layout = layouts.get(index);
        svg.removeAttribute('hidden');
        if (!layout.view) zoom(0); else applyView();
    }
    function center() { const v=layout.view; return {x:v.x+v.w/2,y:v.y+v.h/2}; }
    function applyView() {
        const v=layout.view;
        svg.setAttribute('viewBox', [v.x,v.y,v.w,v.h].join(' '));
        actions.reposition();
    }
    function zoom(factor, anchor) {
        if (!layout) return;
        if (!factor) {
            let left=Infinity, right=-Infinity, top=Infinity, bottom=-Infinity;
            const widths=new Map(rule.holes.map(h=>['h'+h.id, holeWidth(h.ports.length)/2]));
            for (const key of keys(rule)) {
                const p=layout.points.get(key), radius=widths.get(key) || 32;
                left=Math.min(left,p.x-radius); right=Math.max(right,p.x+radius);
                top=Math.min(top,p.y-65); bottom=Math.max(bottom,p.y+36);
            }
            if (!Number.isFinite(left)) left=right=top=bottom=0;
            const h=Math.max(300,bottom-top+80), w=Math.max(h*(svg.clientWidth||850)/(svg.clientHeight||370),right-left+120);
            layout.view={x:(left+right-w)/2,y:(top+bottom-h)/2,w,h};
        } else {
            const v=layout.view, p=anchor || center();
            const w=Math.min(1e6,Math.max(120,v.w/factor)), k=w/v.w;
            layout.view={x:p.x+(v.x-p.x)*k,y:p.y+(v.y-p.y)*k,w,h:v.h*k};
        }
        applyView();
    }
    function world(e, matrix=svg.getScreenCTM().inverse()) {
        const p=svg.createSVGPoint(); p.x=e.clientX; p.y=e.clientY;
        const t=p.matrixTransform(matrix); return {x:t.x,y:t.y};
    }
    function render(r, selected, op) {
        if (!layout || !r) return;
        rule=r; selection=selected; operation=op;
        sockets=paintRule(scene,r,layout.points,{selection,op,preview});
        svg.dataset.mode=op?.kind || 'select';
        overlay.replaceChildren(); actions.reposition();
    }
    function targetAt(e) {
        return document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-node]')?.dataset.node;
    }
    function objectAt(target) {
        const item=target.closest('[data-pin],[data-handle],[data-node],[data-edge]');
        return item?.dataset || {};
    }
    function resetGesture() {
        const old=gesture;
        gesture=null; overlay.replaceChildren();
        if (preview) {preview=null;render(rule,selection,operation);}
        svg.querySelector('.drop-target')?.classList.remove('drop-target');
        svg.classList.remove('dragging');
        if (old && svg.hasPointerCapture(old.id)) svg.releasePointerCapture(old.id);
    }
    svg.addEventListener('pointerdown', e=>{
        if (gesture || e.button!==0) return;
        const item=objectAt(e.target), matrix=svg.getScreenCTM().inverse(), p=world(e,matrix);
        const kind=item.pin!==undefined?'pin':item.handle?'link': item.node?'move':item.edge?'edge':'pan';
        if (kind!=='pan') lastTap=null;
        gesture={id:e.pointerId,kind,item:{...item},start:p,matrix,clientX:e.clientX,clientY:e.clientY,
            original: item.node?{...layout.points.get(item.node)}:null, view:{...layout.view},moved:false};
        svg.focus({preventScroll:true}); svg.setPointerCapture(e.pointerId);
        e.preventDefault();
    });
    function updatePointer(e) {
        if (!gesture || gesture.id!==e.pointerId) return;
        const g=gesture, p=world(e,g.matrix);
        if (!g.moved && Math.hypot(e.clientX-g.clientX,e.clientY-g.clientY)<4) return;
        g.moved=true; lastTap=null;
        const dx=p.x-g.start.x,dy=p.y-g.start.y;
        svg.classList.add('dragging');
        if (g.kind==='move') {
            layout.points.set(g.item.node,{x:g.original.x+dx,y:g.original.y+dy});
            render(rule,selection,operation);
        } else if (g.kind==='pan') {
            layout.view={...g.view,x:g.view.x-dx,y:g.view.y-dy}; applyView();
        } else if (g.kind==='link' || g.kind==='pin') {
            const to=targetAt(e), id=Number(g.item.hole), port=Number(g.item.pin);
            if (g.kind==='pin') {
                preview={id,port,to:to && to[0]!=='h'?layout.points.get(to):p};
                render(rule,selection,operation);
            }
            const from=g.kind==='link'?layout.points.get(g.item.handle):sockets.get(id)[port];
            svg.querySelector('.drop-target')?.classList.remove('drop-target');
            if (to && to[0]!=='h') svg.querySelector('[data-node="'+to+'"]').classList.add('drop-target');
            overlay.replaceChildren();
            shape(overlay,'path',{d:'M '+from.x+' '+from.y+' L '+p.x+' '+p.y,stroke:'#08796d','stroke-width':2,
                'stroke-dasharray':'5 4','marker-end':'url(#draw-tip)'});
        }
    }
    function hoverTool(e) {
        if (gesture || e.pointerType==='touch' || !['place','arrow','wire'].includes(operation?.kind)) return;
        overlay.replaceChildren();
        const p=world(e);
        if (operation?.kind==='place') {
            const w=holeWidth(operation.arity);
            shape(overlay,'rect',{x:p.x-w/2,y:p.y-22,width:w,height:44,rx:7,
                fill:'#fff0d6','fill-opacity':.8,stroke:'#99713f','stroke-dasharray':'4 3'});
            shape(overlay,'text',{x:p.x,y:p.y+5,'text-anchor':'middle',fill:'#633f18',
                'font-family':'system-ui','font-size':14},'N'+operation.symbol);
        } else if (operation?.kind==='wire' || (operation?.kind==='arrow' && operation.from)) {
            const from=operation.kind==='wire'?sockets.get(operation.id)[operation.next]:layout.points.get(operation.from);
            shape(overlay,'path',{d:'M '+from.x+' '+from.y+' L '+p.x+' '+p.y,fill:'none',stroke:'#08796d',
                'stroke-width':2,'stroke-dasharray':'4 4'});
        }
    }
    svg.addEventListener('pointermove', hoverTool);
    svg.addEventListener('pointerleave', ()=>{if (!gesture) overlay.replaceChildren();});
    svg.addEventListener('pointermove', updatePointer);
    svg.addEventListener('pointerup', e=>{
        if (gesture?.id!==e.pointerId) return;
        updatePointer(e);
        const g=gesture,p=world(e), dest=targetAt(e);
        const inside=svg.contains(document.elementFromPoint(e.clientX,e.clientY));
        resetGesture();
        if (g.moved) {
            if (g.kind==='move') actions.moved(g.item.node,g.original);
            if (inside && g.kind==='link' && dest?.[0]!=='h') actions.link(g.item.handle,dest,p);
            if (inside && g.kind==='pin' && dest?.[0]!=='h') actions.pin(Number(g.item.hole),Number(g.item.pin),dest || null);
        } else if (g.kind==='pin') actions.choosePin(Number(g.item.hole),Number(g.item.pin));
        else if (g.kind==='link') actions.from(g.item.handle);
        else if (g.kind==='move') actions.pick(g.item.node);
        else if (g.kind==='edge') actions.pick(g.item.edge);
        else if (actions.blank(p)) lastTap=null;
        else {
            const now=performance.now();
            if (lastTap && now-lastTap.time<450 && Math.hypot(e.clientX-lastTap.x,e.clientY-lastTap.y)<10) {
                lastTap=null; actions.vertex(p);
            } else lastTap={time:now,x:e.clientX,y:e.clientY};
        }
    });
    function abort() {
        if (!gesture) return;
        if (gesture.kind==='move') layout.points.set(gesture.item.node,gesture.original);
        if (gesture.kind==='pan') {layout.view=gesture.view;applyView();}
        resetGesture(); render(rule,selection,operation);
    }
    svg.addEventListener('pointercancel',abort);
    svg.addEventListener('lostpointercapture',abort);
    svg.addEventListener('keydown',e=>{
        if (e.key==='Escape') abort();
        if (e.key==='Enter'||e.key===' ') {
            e.preventDefault();
            const item=objectAt(e.target);
            if (item.pin!==undefined) {svg.focus({preventScroll:true});actions.choosePin(Number(item.hole),Number(item.pin));}
            else if (item.handle) {svg.focus({preventScroll:true});actions.from(item.handle);}
            else if (item.node||item.edge) actions.pick(item.node||item.edge);
            else actions.blank(center());
        }
    });
    svg.addEventListener('wheel',e=>{
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault(); zoom(Math.exp(-Math.max(-100,Math.min(100,e.deltaY))*.01),world(e));
    },{passive:false});
    return {
        open,render,zoom,center,world,points:()=>layout.points,
        rulePoints, ensureLayout,
        updatePorts(index, before, after, promoted) {
            const points = rulePoints(index);
            if (!points) return;
            const oldKeys = new Set(keys(before)), newKeys = new Set(keys(after));
            const positions = [...promoted].map(([from,to]) => [to,points.get(from)]);
            for (const key of points.keys()) {
                if (!oldKeys.has(key) || !newKeys.has(key)) points.delete(key);
            }
            for (const [key,position] of positions) if (position) points.set(key,position);
        },
        seed(index,r,nodes) {
            const points = rulePoints(index) || new Map(), incoming = [];
            for (const [name,x,y] of nodes) {
                const i=Number(name.slice(1));
                const key=name[0]==='h'?'h'+r.holes[i].id:i<r.arity?'p'+i:'v'+r.vertices[i-r.arity].id;
                if (!points.has(key)) incoming.push([key,{x,y}]);
            }
            fillPositions(r, points, incoming);
            seeds.set(index,points);
        },
        checkpoint:()=>structuredClone({seeds,layouts}),
        restore(value) {
            seeds=value?.seeds || new Map(); layouts=value?.layouts || new Map();
            layout=null; lastTap=null;
        },
        removeRule(i) {
            const shift=map=>new Map([...map].filter(([j])=>i!==j).map(([j,v])=>[j>i?j-1:j,v]));
            layouts=shift(layouts); seeds=shift(seeds);
        },
        close() {abort();lastTap=null;svg.setAttribute('hidden','');layout=null;},
        export() {
            const copy=svg.cloneNode(true);
            copy.querySelectorAll('[data-ui],[data-overlay]').forEach(n=>n.remove());
            for (const attr of ['id','class','data-mode','tabindex','hidden','style']) copy.removeAttribute(attr);
            copy.setAttribute('width',svg.clientWidth); copy.setAttribute('height',svg.clientHeight);
            return copy;
        }
    };
}
