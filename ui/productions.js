// Each button is one RHS. The source index stays attached when rules are grouped by LHS.
function createProductionOverview(container, actions, readOnly=false) {
    const cards = new Map(), rows = new Map();
    let selected;

    // Large benchmark results contain thousands of alternatives. Paint only
    // thumbnails near the scroll window, keeping the rule buttons navigable.
    const viewport = readOnly ? new IntersectionObserver(entries=>{
        for (const entry of entries) {
            const i=Number(entry.target.dataset.index), card=cards.get(i);
            if (card?.option!==entry.target) continue;
            if (entry.isIntersecting) draw(i,card.rule,actions.points(i),true);
            else card.picture.replaceChildren();
        }
    },{root:container,rootMargin:'120px'}) : null;

    function element(tag, className, text) {
        const node = document.createElement(tag);
        node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }
    function notation(letter, number) {
        const node = element('span', 'rule-notation', letter);
        node.append(element('sub', '', number));
        return node;
    }
    function action(text, label, fn) {
        const button = element('button', '', text);
        button.type = 'button'; button.title = label;
        button.setAttribute('aria-label', label); button.onclick = fn;
        return button;
    }
    function signature(symbol, arity, start) {
        const row = rows.get(symbol);
        if (!row) return;
        if (readOnly) {
            row.querySelector('.start-mark').hidden=!start;
            return;
        }
        const star = row.querySelector('.symbol-start');
        star.textContent = start ? '★' : '☆'; star.disabled = arity !== 0;
        star.setAttribute('aria-pressed', start);
        row.querySelector('output').value = arity;
        row.querySelector('.ports-minus').disabled = arity === 0;
        const plus = row.querySelector('.ports-plus');
        plus.title = start ? 'Add a port and unset start' : 'Add a port';
    }
    function build(rules, starts, ranks) {
        const startSymbols = new Set(starts);
        for (const [symbol,row] of rows) if (!ranks.has(symbol)) {
            row.remove(); rows.delete(symbol);
        }
        for (const [index,card] of cards) if (rules[index]?.symbol !== card.symbol) {
            card.term.remove(); cards.delete(index);
        }
        for (const symbol of [...ranks.keys()].sort((a,b)=>a-b)) {
            if (rows.has(symbol)) {
                signature(symbol,ranks.get(symbol),startSymbols.has(symbol));
                continue;
            }
            const row = element('div', 'production-row');
            row.setAttribute('role', 'group');
            row.setAttribute('aria-label', 'Productions for N'+symbol);
            const lhs = element('div', 'production-lhs');
            const name = element('div', 'symbol-name');
            name.append(notation('N',symbol)); lhs.append(name);
            if (readOnly) {
                const star=element('span','start-mark','★'); star.title='Start symbol'; name.append(star);
            } else {
                const star = action('', 'Start symbol N'+symbol, () => actions.toggleStart(symbol));
                star.className = 'symbol-start'; name.append(star);
                const ports = element('div', 'port-stepper');
                ports.setAttribute('role','group'); ports.setAttribute('aria-label','Ports on N'+symbol);
                const less = action('−','Remove a port from N'+symbol, () => actions.stepPorts(symbol,-1));
                const more = action('+','Add a port to N'+symbol, () => actions.stepPorts(symbol,1));
                less.className='ports-minus'; more.className='ports-plus';
                const count = element('output','',''); count.setAttribute('aria-label','Port count for N'+symbol);
                ports.title='Ports'; ports.append(less,count,more); lhs.append(ports);
                const add = action('+ Rule','Add production for N'+symbol,()=>actions.addRule(symbol));
                add.className = 'production-add'; lhs.append(add);
            }
            const assign = element('span', 'production-assign', ':=');
            assign.setAttribute('aria-hidden', 'true');
            const alternatives = element('div', 'production-alternatives');
            row.append(lhs, assign, alternatives);
            container.append(row); rows.set(symbol,row);
            signature(symbol, ranks.get(symbol), startSymbols.has(symbol));
        }
        rules.forEach((rule, index) => {
            if (cards.has(index)) return;
            const alternatives = rows.get(rule.symbol).querySelector('.production-alternatives');
            const option = element('button', 'production-option');
            option.type = 'button';
            option.setAttribute('aria-label', (readOnly?'View':'Edit')+' rule '+(index+1)+' for N'+rule.symbol+(readOnly?' (from R'+rule.origin+')':''));
            option.setAttribute('aria-pressed', 'false');
            option.title = option.getAttribute('aria-label');
            const picture = element('span', 'production-picture');
            picture.setAttribute('aria-hidden', 'true');
            option.append(picture, notation('R', index+1));
            option.onclick = () => actions.selectRule(index);
            const term = element('div', 'production-term');
            const bar = element('span', 'production-or', '|');
            bar.setAttribute('aria-hidden','true'); term.append(bar);
            const tile = element('div', 'production-tile');
            tile.append(option);
            if (!readOnly) {
                const remove = element('button', 'rule-remove', '×');
                remove.type = 'button'; remove.title = 'Delete rule '+(index+1)+' for N'+rule.symbol;
                remove.setAttribute('aria-label', remove.title);
                remove.onclick = () => actions.deleteProduction(index);
                tile.append(remove);
            }
            term.append(tile);
            term.dataset.index = index;
            const next = alternatives.lastElementChild && Number(alternatives.lastElementChild.dataset.index)>index
                ? [...alternatives.children].find(n=>Number(n.dataset.index)>index) : null;
            alternatives.insertBefore(term,next || null);
            cards.set(index,{symbol:rule.symbol,term,option,picture,rule});
            if (viewport) {option.dataset.index=index; viewport.observe(option);}
        });
        container.hidden = false;
    }
    function draw(index, rule, points, force) {
        const card = cards.get(index);
        if (!card || !points) return;
        if (!force && card.rule===rule && card.points===points) return;
        card.rule=rule; card.points=points;
        card.picture.replaceChildren();
        if (!rule.arity && !rule.vertices.length && !rule.holes.length) {
            card.picture.append(element('span', 'production-empty', 'Empty graph'));
            return;
        }
        const svg = shape(card.picture, 'svg', {focusable:'false'});
        const marker = el('draw-tip').cloneNode(true);
        marker.id = container.id+'-tip-'+index;
        shape(svg, 'defs', {}).append(marker);
        const scene = shape(svg, 'g', {});
        paintRule(scene, rule, points, {compact:true, marker:marker.id});
        const box = scene.getBBox();
        const w = Math.max(168, box.width+24), h = Math.max(85, box.height+24);
        svg.setAttribute('viewBox', [box.x+(box.width-w)/2, box.y+(box.height-h)/2, w, h].join(' '));
    }
    return {
        build, draw,
        redrawVisible(index) {
            const card=cards.get(index);
            if (card?.picture.childElementCount) draw(index,card.rule,actions.points(index),true);
        },
        clear() {
            viewport?.disconnect(); cards.clear(); rows.clear(); selected=undefined;
            container.replaceChildren(); container.scrollTop=0;
        },
        mark(index,count) {
            const button=cards.get(index).option;
            button.setAttribute('aria-invalid',Boolean(count));
            button.title=button.getAttribute('aria-label')+(count?' · '+count+' unwired port'+(count===1?'':'s'):'');
        },
        select(index) {
            cards.get(selected)?.option.setAttribute('aria-pressed', 'false');
            cards.get(index)?.option.setAttribute('aria-pressed', 'true');
            selected = index;
        }
    };
}
