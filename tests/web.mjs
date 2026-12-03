// Run the actual worker and compiled Wasm embedded in the standalone page.
// Node supplies the Worker messaging adapter. The checker and its imports are unmodified.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const html = readFileSync(path.join(root, 'web/index.html'), 'utf8');
const content = id => html.match(new RegExp('id="' + id + '">([\\s\\S]*?)</script>'))[1];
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
const disconnected = path.join(root, 'examples/chain_disc.hrg');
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
                if (message.type === 'done') resolve(stages);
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
