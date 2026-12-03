let engine, renderer, inputs, model = 0, request = 0, pendingDrawing;
const encode = new TextEncoder(), decode = new TextDecoder();
function textAt(pointer, len) {
    return decode.decode(new Uint8Array(engine.memory.buffer, pointer, len));
}
function numbersAt(pointer, len) {
    return Array.from(new Uint32Array(engine.memory.buffer, pointer, len));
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
        self.postMessage({ type: 'catalog', symbols: numbersAt(symbols, count), starts: numbersAt(starts, startCount) });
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
    if (data.type === 'open') {
        if (model) engine.release_diagram(model);
        inputs = [encode.encode(data.grammar)];
        model = engine.load_diagram(inputs[0].length);
    } else if (data.type === 'draw') {
        if (!model) throw Error('Open a valid grammar first.');
        const steps = Uint32Array.from(data.steps.flat());
        inputs = [null, new Uint8Array(steps.buffer)];
        pendingDrawing = null;
        engine.draw(model, data.rule, data.steps.length, data.color != null, data.color ?? 0);
        if (!pendingDrawing) return;
        renderer ??= await self.Viz.instance();
        const svg = renderer.renderString(pendingDrawing.dot, { format: 'svg' });
        self.postMessage({ type: 'diagram', request, svg, holes: pendingDrawing.holes });
    } else {
        inputs = [encode.encode(data.grammar), encode.encode(data.query)];
        if (engine.run(inputs[0].length, inputs[1].length)) self.postMessage({ type: 'done' });
    }
}
// Model selection and expansion messages must retain their order across Wasm initialization.
let work = Promise.resolve();
self.onmessage = ({ data }) => {
    work = work.then(() => handle(data)).catch(e => {
        self.postMessage({ type: 'error', request, message: e instanceof WebAssembly.RuntimeError
            ? 'The computation stopped before producing a result. The input may exceed available browser resources.' : String(e) });
    });
};
