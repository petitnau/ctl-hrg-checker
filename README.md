# CTL* grammar checker

[Run the checker in your browser](https://petitnau.github.io/ctl-hrg-checker/)

Open `web/index.html` to try the checker, or copy that single file to a static website. It embeds the Rust checker, the Graphviz renderer, and the examples, including all six benchmark grammars from the paper. Checking and drawing both run offline in the browser. Stop terminates an active property check.

## Draw a grammar

The grammar overview groups productions by nonterminal. **+ Symbol** creates the next available symbol with zero ports and an empty production. **+ Rule** adds an alternative for that symbol. Click a drawing to edit it, or use the × on its thumbnail to delete it.

Use **−** and **+** beneath a symbol to change its arity across every alternative and occurrence. Increasing it leaves each new attachment open. Decreasing it removes trailing attachments. If a removed external port still carries a transition or attachment inside a production, it becomes a local vertex. The star beside a zero-port symbol toggles its start status. Adding a port unsets that status. **Undo edit** reverses the entire change.

Choose **New grammar** or open an example. Double-click empty space to place a vertex. Hover near a vertex to reveal its round handle below it. Drag the handle onto another vertex to draw a transition, back onto itself for a self-loop, or into empty space to create a connected vertex. Drag a vertex to move it. Select a vertex to change its colors, or select a transition and press Delete to remove it. Drag the background to pan.

The floating toolbar at the lower left of the canvas has tools for selection, vertices, transitions, and hyperedges. Click **Add hyperedge** to open the symbol grid. Choose a tile and click the canvas, or drag the tile into place. Each numbered port starts unwired. Right-clicking an empty spot opens the same grid at that location. Drag a socket onto a vertex or external port to connect it, or onto empty space to disconnect it. Deleting a vertex also frees any sockets attached to it. An incomplete production has a red border. Checking becomes available when every socket is connected. The sockets follow their vertices around the hyperedge border. Ports that share a vertex stay individually selectable.

The **Colors** control in the grammar header sets the available vertex labels. The minus button removes the last color and its labels. **Undo** and **Redo** cover grammar edits and vertex moves. The floating toolbar also includes zoom, fit, and SVG export. Layout coordinates belong to the current editing session.

## Inspect the results

Choose an **Example**, select its **Property**, and click **Check property**. The gallery contains the doubly linked list example and the six benchmark families. Each property menu starts with the selected family’s cases and then lists the other paper properties. The presets cover the full evaluation table, including the IPv4 qualitative queries and the dining cryptographers’ correctness automaton. In the last robbery implication the consequent is `EF c3`, as printed in the paper.

Select a concrete vertex in any production and toggle **Initial** to mark it with an incoming arrow. The examples start with `v0` marked in each start production. New grammars start without marks. The page header reports how many generated graphs satisfy the property from every initial vertex and how many have at least one satisfying initial vertex. These quantify over each complete graph before comparing graphs. A graph with no initial vertices satisfies the universal condition vacuously and fails the existential condition. Changing the marks updates both answers immediately.

Click a result production to see it at full size. The graph uses the input rule’s layout. Red marks a vertex where the property is false in that rule. A single green ring marks a true vertex whose truth varies among occurrences of the same input vertex. Two green rings mark a vertex satisfying the property in every occurrence. The result supports zoom, fit and SVG export. For a nested property, **View** selects a subformula.

## Command line

Run these commands from the repository root.

```sh
cargo run --release -- examples/chain.hrg 'AF c2'
cargo run --release -- examples/trees.hrg 'EF c2'
cargo run --release -- examples/chain.hrg --property examples/eventually-c2.ba
```

Each command writes a reusable HRG to standard output. The first comment identifies the fresh result color. Subsequent comments report the source production of each refined rule and whether the property holds in all, some, or no generated occurrences of a source vertex. A production with no reachable complete derivation contributes no occurrences. Original colors are preserved. Quantifiers range over infinite paths. At a dead end, an existential path formula is false and a universal one is vacuously true.

Use `--dot N` to write the diagram for production N (numbered from 1). A grammar alone selects an input production. Adding a property selects a production in the recolored grammar and marks satisfying vertices. With Graphviz installed, pipe the output to `dot` to save an SVG.

```sh
cargo run --release -- --dot 1 examples/chain.hrg
cargo run --release -- --dot 1 examples/chain.hrg 'AF c2' | dot -Tsvg > rule.svg
```

## Inputs

Grammars use the artifact’s line-based `.hrg` syntax. Write `(7:1,2)` for concrete vertex 7 with colors 1 and 2, `{0}` for external port 0, and `[3:1]` for hyperedge 3 labeled with symbol 1. Use `-->`, `<--`, or `<->` for transitions, `-i-` for attachment at port i, and `;` for a new chain on the same right-hand side. Port positions are contiguous from zero. Concrete vertex and hyperedge IDs may be sparse. The optional line `start 0 4` declares multiple start symbols. The default is symbol 0. A bare `start` declares an empty set. All start symbols have arity zero.

Write CTL* state formulas using `cN`, `true`, `false`, Boolean connectives, and path quantifiers `A` and `E`. Path formulas additionally admit `X`, `F`, `G`, `U`, and release `R`. For example, `E(G F c1 & G F c2)` asks for one path that visits both colors infinitely often. Parenthesize compound path formulas as in `A(c1 U c2)`. Both `!` and `-` express negation. Numeric identifiers use unsigned 32-bit integers.

For a supplied Büchi automaton, begin the property with `all` or `exists` on its own line. Declare the initial and accepting states, then list transitions. States with no outgoing transition are allowed. Guards admit colors, Boolean constants, `!`, `&` and `|`. The guard `*` matches any letter. Here is the complete automaton query for `AF c2`.

```text
all
initial 0
accept 1
0 * -> 0
0 c2 -> 1
1 * -> 1
```

## Implementation

The specification is the paper “CTL* Model Checking on Infinite Families of Finite-State Labeled Transition Systems”. The implementation uses its bottom-up refinement of possible fillings, followed by top-down propagation of the context of each reachable hole. A context includes the surrounding production and the behaviours of its other children. Repeated attachments can identify multiple ports with the same concrete vertex.

The checker evaluates the concrete vertices of a production together. It gives each vertex a private source with one outgoing edge and eliminates the production graph once. Each source then holds the infinite-word profiles for paths starting at its vertex. When computing a child's context, the checker reuses the result across different fillings of that child whenever the surrounding context and sibling summaries agree. During minimization, refined rules with the same source production and vertex colors share one stored copy of the production body.

Finite word profiles record which automaton-state pairs admit runs with and without an accepting visit. Infinite word profiles record the set of states admitting an accepting run on a single word. The checker keeps distinct alternatives when eliminating private vertices. For an infinite sequence of returns to an eliminated vertex, it considers a finite prefix and a repeating nonempty block from the closure of loop profiles. Repeating the block accepts precisely from states that can reach a cycle with a marked transition. Finiteness of the profile semigroup gives an equivalent such factorization for every infinite sequence of returns.

The CTL* frontend recolors nested state formulas and translates the remaining path formula using an LTL tableau with one fairness obligation per until. After a path step, partition refinement merges symbols having the same colored production alternatives and ordered child blocks. Its purpose is to reduce intermediate grammars. Complex formulas and large interfaces can still produce large profile sets and grammars.

The checker also accepts the qualitative operators used in the paper’s finite Markov chain benchmarks: `X>0`, `X=1`, `F>0`, `G=1`, and `G>0`. In particular, `G>0 p` reduces to `E(p U AG p)` on a finite Markov chain with positive probabilities on its transitions.

## Build and test

The Rust project has no external crate dependencies. To rebuild the standalone page, run the following with Rust 1.89 or later and Python 3.

```sh
rustup target add wasm32-unknown-unknown
cargo build --locked --release --lib --target wasm32-unknown-unknown
python3 package_web.py
```

```sh
cargo test --locked
node tests/web.mjs
```

The Rust suite unfolds finite derivations of the original and recolored grammars. It checks that erasing the fresh color recovers each original graph and compares vertex truth values with an independent finite-graph evaluator. Additional cases cover nondeterministic Büchi acceptance, alternating cycles through two productions, deadlocks, shared attachments, and nested temporal operators on lassos. The Node tests execute the workers embedded in `web/index.html`, compare checker results with the CLI, and render SVGs with network access disabled.
