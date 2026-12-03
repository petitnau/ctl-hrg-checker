// Run the actual worker and compiled Wasm embedded in the standalone page.
// Node supplies the Worker messaging adapter. The checker and its imports are unmodified.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const html = readFileSync(path.join(root, 'web/index.html'), 'utf8');
const content = id => html.match(new RegExp('id="' + id + '">([\\s\\S]*?)</script>'))[1];
// A socket lies on the ray to its vertex, even at a rounded corner. Two
// aliased sockets must stay selectable across the perimeter's wraparound.
const {roundedBorder, spaceSockets} = runInNewContext(content('drawing-canvas') + '\n;({roundedBorder, spaceSockets})');
for (const w of [37, 92]) {
    const border = roundedBorder(w);
    for (let degree = 0; degree < 360; degree++) {
        const angle = degree * Math.PI / 180, dx = Math.cos(angle), dy = Math.sin(angle);
        const p = border.point(border.offset(dx, dy));
        assert.ok(Math.abs(p.x * dy - p.y * dx) < 1e-8 && p.x * dx + p.y * dy > 0);
        const distance = Math.hypot(Math.max(0, Math.abs(p.x) - (w-7)), Math.max(0, Math.abs(p.y) - 15));
        assert.ok(Math.abs(distance - 7) < 1e-8);
    }
    const packed = spaceSockets([1, 1, border.length-1, 80], border.length);
    assert.ok(Math.abs(packed[3] - 80) < 1e-8);
    for (let i = 0; i < packed.length; i++) for (let j = 0; j < i; j++) {
        const d = Math.abs(packed[i] - packed[j]);
        assert.ok(Math.min(d, border.length-d) >= 26 - 1e-8);
    }
}
const wasm = content('wasm');
const source = `
const { parentPort } = require('node:worker_threads');
global.self = { postMessage: message => parentPort.postMessage(message) };
${content('worker-source')}
parentPort.on('message', data => self.onmessage({ data }));
`;
execFileSync('cargo', ['build', '--locked', '--release'], { cwd: root, stdio: 'inherit' });
const cli = path.join(root, 'target/release/hrg-check');
const chain = path.join(root, 'examples/chain.hrg');
const disconnected = path.join(root, 'tests/fixtures/chain_disc.hrg');
const baFile = path.join(root, 'examples/eventually-c2.ba');
const automaton = readFileSync(baFile, 'utf8');

async function run(file, query) {
    const worker = new Worker(source, { eval: true });
    const stages = [];
    try {
        return await new Promise((resolve, reject) => {
            worker.on('error', reject);
            worker.on('message', message => {
                if (message.type === 'stage') stages.push(message);
                if (message.type === 'done') { stages.at(-1).catalog=message.catalog; resolve(stages); }
                if (message.type === 'error') reject(new Error(message.message));
            });
            worker.postMessage({ wasm, grammar: readFileSync(file, 'utf8'), query });
        });
    } finally {
        await worker.terminate();
    }
}
const fixtures = [
    [chain, 'AF c2'], [disconnected, 'AG EF c2'], [chain, automaton],
    [path.join(root, 'examples/trees.hrg'), 'EF c2'],
    [path.join(root, 'examples/ipv4_zeroconf.hrg'), 'AG EX c1']
];
for (const [file, query] of fixtures) {
    const stages = await run(file, query);
    const args = query === automaton ? [file, '--property', baFile] : [file, query];
    const expected = execFileSync(cli, args, { input: query, encoding: 'utf8' });
    assert.equal(stages.at(-1).grammar, expected);
    assert.ok(stages.at(-1).rows.length >= 3);
    if (query === 'AG EF c2') assert.deepEqual(stages.map(s => s.name), ['E F c2', 'A G E F c2']);
}
await assert.rejects(run(chain, 'AG('), /formula/);
console.log('Packaged worker and native results match on all five fixtures; invalid input is reported.');

// Load the exact Viz.js bytes embedded in the page as a classic worker script.
// A successful render with fetch disabled also checks offline packaging.
const layoutWorker = new Worker(`
const {parentPort} = require('node:worker_threads');
global.self = globalThis;
global.location = {href:'blob:offline-diagram'};
global.fetch = () => { throw Error('Unexpected network access'); };
global.postMessage = m => parentPort.postMessage(m);
(function (exports, module, define) { ${content('viz-source')} })(undefined, undefined, undefined);
${content('worker-source')}
parentPort.on('message', data => self.onmessage({data}));
`, {eval:true});
function send(payload) {
    return new Promise((resolve,reject)=>{
        const timer = setTimeout(() => done(new Error('Diagram worker timed out')), 10000);
        function done(err,value) {
            clearTimeout(timer);
            layoutWorker.off('error',onError); layoutWorker.off('message',onMessage);
            if (err) reject(err); else resolve(value);
        }
        const onError = e => done(e);
        const onMessage = m => m.type === 'error' ? done(Error(m.message)) : done(null,m);
        layoutWorker.once('error',onError); layoutWorker.once('message',onMessage);
        layoutWorker.postMessage(payload);
    });
}
try {
    const input = '0: (7:3) -0- [4:2] -1- (7:3); [8:3]\n2: {0} --> (42:2) --> {1}\n3: (6:1) --> (6:1)';
    const open = grammar => send({type:'open',grammar,wasm});
    const draw = (rule, steps=[], color=null) => send({type:'draw',request:1,rule,steps,color});
    const catalog = await open(input);
    assert.deepEqual(catalog.symbols,[0,2,3]);
    assert.deepEqual(catalog.starts,[0]);
    const describe = grammar => send({type: 'open', grammar, wasm, editable: true});
    const editorSource = content('grammar-editor');
    const {ruleSource: serializeRule, resizeRule, initialGraphOutcomes, familyVerdict} = runInNewContext(
        editorSource.slice(0, editorSource.indexOf('const editor =')) + '\n;({ruleSource,resizeRule,initialGraphOutcomes,familyVerdict})', {structuredClone});
    const lists=(await run(chain,'AF c2')).at(-1);
    assert.equal(initialGraphOutcomes(lists,[[1,0]]),4); // Every graph has only a failing mark.
    assert.equal(initialGraphOutcomes(lists,[[1,2]]),2); // Every graph has only a satisfying mark.
    assert.equal(initialGraphOutcomes(lists,[[1,0],[1,2]]),8); // The two marks occur together.
    assert.equal(initialGraphOutcomes(lists,[[2,0]]),1|4); // Some lists omit the recursive rule.
    assert.equal(initialGraphOutcomes(lists,[]),1);
    const graphCases=[
        ['0: (0:1)\n0: (0:)',[[1,0],[2,0]],2|4], // True and false belong to different graphs.
        ['0: [0:1]; [1:1]\n1: (0:1)\n1: (0:)',[[2,0],[3,0]],2|4|8], // Independent sibling choices.
        ['0: [0:1]\n1: [0:1]; (0:1)\n1: (0:)',[[2,0],[3,0]],4|8], // Recursive finite derivations.
        ['start 3 8\n3: (17:1)\n8: (17:)',[[1,17]],1|2],
        ['0: [0:0]',[],0],
    ];
    for (const [grammar,marks,expected] of graphCases) {
        const {rules,starts}=await describe(grammar);
        const stage={catalog:{rules,starts},color:1,origins:rules.map((_,i)=>i+1)};
        assert.equal(initialGraphOutcomes(stage,marks),expected,grammar);
    }
    assert.match(familyVerdict(8)[0],/^No generated graph/);
    assert.match(familyVerdict(8)[1],/^Every generated graph/);
    assert.match(familyVerdict(2|4)[0],/^Some generated graphs/);
    assert.match(familyVerdict(2|4)[1],/^Some generated graphs/);
    assert.match(familyVerdict(1)[0],/^Every generated graph/);
    assert.match(familyVerdict(1)[1],/^No generated graph/);
    assert.match(familyVerdict(1)[2],/vacuously/);
    const recursive = (await describe([
        '0: (7:2) -0- [4:3] -1- (7:2); (7:2) -0- [8:3] -1- (0:0)',
        '3: {0} --> {1}; [2:3] -0- {1}; [2:3] -1- {1}; [5:9] -0- {1}; (0:1) --> {1}',
        '3: {0}; {1}', '9: {0}'
    ].join('\n'))).rules;
    const resized = async arity => (await describe(recursive.map(r =>
        serializeRule(resizeRule(r, 3, arity)?.rule || r)).join('\n'))).rules;
    const grown = recursive.map(r=>resizeRule(r,3,3)?.rule || r);
    assert.deepEqual(grown[0].holes.map(h=>h.ports), [['v7','v7',null],['v7','v0',null]]);
    assert.deepEqual(grown[1].holes[0].ports, ['p1','p1',null]);
    assert.deepEqual(grown.map(r=>r.arity), [0,3,3,1]);
    const serialize = rs=>rs.map(serializeRule).join('\n');
    await assert.rejects(describe(serialize(grown)),/grammar line/);
    for (const rule of grown) for (const h of rule.holes) {
        h.ports = h.ports.map(p=>p===null ? h.ports[0] : p);
    }
    assert.deepEqual((await describe(serialize(grown))).rules,grown);
    const shrunk = await resized(1);
    assert.deepEqual(shrunk[1].edges, [['p0','v1'],['v0','v1']]);
    assert.deepEqual(shrunk[1].holes.map(h => h.ports), [['v1'],['v1']]);
    assert.deepEqual(shrunk[2].vertices, []);
    assert.deepEqual((await resized(0))[0].holes.map(h => h.ports), [[],[]]);
    assert.deepEqual(recursive[1].holes[0].ports, ['p1','p1']);
    for (const grammar of [
        input, 'start 9 2\n9: [45:4]\n2: (17:0,3) <-> (42:)\n4:', 'start',
        readFileSync(disconnected,'utf8'),
        ...['chain', 'trees', 'robbery', 'spgs', 'sierp', 'ipv4_zeroconf', 'dining_cryptographers']
            .map(name => readFileSync(path.join(root, 'examples', name + '.hrg'), 'utf8'))
    ]) {
        const {rules, starts} = await describe(grammar);
        const rebuilt = [['start', ...starts].join(' '), ...rules.map(serializeRule)].join('\n');
        const roundtrip = await describe(rebuilt);
        assert.deepEqual(roundtrip.rules, rules);
        assert.deepEqual(roundtrip.starts, starts);
    }
    const model = await describe(input);
    for (const [rule, expected] of [[0, ['h0','h1','n0']], [1, ['n0','n1','n2']]]) {
        const layout = await send({type:'preview', rule});
        assert.equal(layout.type, 'preview');
        assert.equal(layout.rule, rule);
        assert.deepEqual(layout.nodes.map(([name]) => name).sort(), expected);
        assert.ok(layout.nodes.every(([,x,y]) => Number.isFinite(x) && Number.isFinite(y)));
    }
    assert.deepEqual(model.rules[0].holes[0], {id: 4, symbol: 2, ports: ['v7','v7']});
    assert.deepEqual(model.rules[1].edges, [['p0','v42'],['v42','p1']]);
    const a = await draw(0);
    assert.deepEqual(a.holes,[0,4,2,0, 1,8,3,0]);
    assert.match(a.svg,/<svg\b/);
    assert.equal((a.svg.match(/class="edge"/g)||[]).length,2);
    assert.match(a.svg,/Attachment at port 1/);
    const body = await draw(1);
    assert.match(body.svg,/External port 0/);
    const b = await draw(0,[[0,1],[1,2]],2);
    assert.deepEqual(b.holes,[]);
    assert.match(b.svg,/v42@1/);
    assert.match(b.svg,/satisfies the selected property/);
    assert.equal((b.svg.match(/class="node"/g)||[]).length,3);
    assert.equal((b.svg.match(/class="edge"/g)||[]).length,2); // A bidirectional link and a self-loop.
    assert.equal((await draw(0)).svg,a.svg);
    await assert.rejects(draw(0,[[0,2]]),/does not match/);
    const checked = (await run(disconnected,'AG EF c2')).at(-1);
    const colors = await open(checked.grammar);
    assert.equal(colors.symbols.length,checked.origins.length);
    const marked = await draw(0,[],checked.color);
    assert.match(marked.svg,/selected property/);
    const reach = (await run(disconnected, 'EF c2')).at(-1);
    assert.deepEqual(reach.origins.slice(0, 2), [1, 1]);
    await open(reach.grammar);
    const connected = await draw(0, [], reach.color);
    const disconnectedRule = await draw(1, [], reach.color);
    assert.match(connected.svg, /vertex 0, occurrence 0; satisfies the selected property/);
    assert.match(disconnectedRule.svg, /vertex 0, occurrence 0; does not satisfy the selected property/);
    assert.deepEqual((await open('start')).symbols,[]);
    await assert.rejects(open('0: (0:) --> [0:2]'),/grammar line/);
    console.log('Offline diagrams, recoloring, aliased attachments, expansion, undo and invalid inputs passed.');
} finally { await layoutWorker.terminate(); }
