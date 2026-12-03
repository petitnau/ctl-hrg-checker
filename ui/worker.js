let engine, renderer, inputs, model = 0, request = 0, pendingDrawing;
const encode = new TextEncoder(), decode = new TextDecoder();
function textAt(pointer, len) {
    return decode.decode(new Uint8Array(engine.memory.buffer, pointer, len));
}
function numbersAt(pointer, len) {
    return Array.from(new Uint32Array(engine.memory.buffer, pointer, len));
}
let catalog, editRule;
function nodeKey(index) {
    return index < editRule.arity ? 'p' + index : 'v' + editRule.vertices[index - editRule.arity].id;
}
const host = {
    read_input(index, pointer, length) {
        new Uint8Array(engine.memory.buffer, pointer, length).set(inputs[index]);
    },
    stage(name, n, text, t, rules, rows, words, color, origins) {
        self.postMessage({ type: 'stage', name: textAt(name, n), grammar: textAt(text, t), rules,
            rows: numbersAt(rows, words), color, origins: numbersAt(origins, rules) });
    },
    catalog(symbols, count, starts, startCount) {
        catalog = { type: 'catalog', rules: [], symbols: numbersAt(symbols, count), starts: numbersAt(starts, startCount) };
    },
    editor_rule(symbol, arity) {
        editRule = { symbol, arity, vertices: [], edges: [], holes: [] };
        catalog.rules.push(editRule);
    },
    editor_vertex(id, pointer, count) {
        editRule.vertices.push({id, colors: numbersAt(pointer, count)});
    },
    editor_edge(from, to) { editRule.edges.push([nodeKey(from), nodeKey(to)]); },
    editor_hole(id, symbol, pointer, count) {
        editRule.holes.push({id, symbol, ports: numbersAt(pointer, count).map(nodeKey)});
    },
    drawing(pointer, len, holes, words) {
        pendingDrawing = { dot: textAt(pointer, len), holes: numbersAt(holes, words) };
    },
    error(pointer, len) {
        self.postMessage({ type: 'error', request, message: textAt(pointer, len) });
    }
};
async function handle(data) {
    request = data.request ?? 0;
    if (!engine) {
        const bytes = Uint8Array.from(atob(data.wasm), c => c.charCodeAt(0));
        const { instance } = await WebAssembly.instantiate(bytes, { worker: host });
        engine = instance.exports;
    }
    if (data.type === 'open' || data.type === 'sync') {
        if (model) engine.release_diagram(model);
        inputs = [encode.encode(data.grammar)];
        model = engine.load_diagram(inputs[0].length);
        if (model) {
            if (data.editable) {
                engine.describe_rules(model);
            }
            if (data.type === 'open') self.postMessage(catalog);
            editRule = catalog = null;
        }
    } else if (data.type === 'draw' || data.type === 'preview') {
        if (!model) throw Error('Open a valid grammar first.');
        const steps = Uint32Array.from((data.steps || []).flat());
        inputs = [null, new Uint8Array(steps.buffer)];
        pendingDrawing = null;
        engine.draw(model, data.rule, steps.length / 2, data.color != null, data.color ?? 0);
        if (!pendingDrawing) return;
        renderer ??= await self.Viz.instance();
        if (data.type === 'preview') {
            // Graphviz plain coordinates are in inches, with the positive y-axis up.
            const plain = renderer.renderString(pendingDrawing.dot, {format:'plain'});
            const nodes = [];
            for (const line of plain.split('\n')) {
                if (!line.startsWith('node ')) continue;
                const [,name,x,y] = line.split(/\s+/);
                nodes.push([name, Number(x)*72*1.55, -Number(y)*72*1.55]);
            }
            self.postMessage({type:'preview', rule:data.rule, nodes});
            return;
        }
        const svg = renderer.renderString(pendingDrawing.dot, { format: 'svg' });
        self.postMessage({ type: 'diagram', request, svg, holes: pendingDrawing.holes });
    } else {
        inputs = [encode.encode(data.grammar), encode.encode(data.query)];
        if (engine.run(inputs[0].length, inputs[1].length)) {
            self.postMessage({type:'done',catalog}); editRule=catalog=null;
        }
    }
}
// Model selection and expansion messages must retain their order across Wasm initialization.
let work = Promise.resolve();
self.onmessage = ({ data }) => {
    work = work.then(() => handle(data)).catch(e => {
        self.postMessage({ type: data.type === 'preview' ? 'preview-error' : 'error', rule:data.rule, request, message: e instanceof WebAssembly.RuntimeError
            ? 'The computation stopped before producing a result. The input may exceed available browser resources.' : String(e) });
    });
};
