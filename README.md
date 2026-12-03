# CTL* grammar checker

[Run the checker in your browser](https://petitnau.github.io/ctl-hrg-checker/)

Open `web/index.html` to try the checker, or copy that single file to a static website. It embeds the Rust checker, the Graphviz renderer, and the examples, including all six benchmark grammars from the paper. Checking and drawing both run offline in the browser. Stop terminates an active property check.

## Explore a grammar

The diagram opens on an input production. Arrows show transitions, diamonds are external ports, and boxes are hyperedges. Each dashed line carries its attachment position. To follow a derivation, click a hyperedge, choose a matching production under **Replace with**, and click **Expand**. A label such as `v0@2` identifies local vertex 0 introduced by the second expansion. **Undo expansion** takes you back one step. **Save SVG** exports the current diagram at any depth.

To see why the checker splits a production, choose **Disconnected chain**, enter `EF c2`, and click **Check property**. Under **Source production**, choose rule 1. Switch **Refined rule** from rule 1 to rule 2. Vertex `v0` has a double outline in the first, where it can reach `c2`, and a single outline in the second. The table reports “Some occurrences” for that vertex across the family. For a nested formula such as `AG EF c2`, use **View** to inspect the recoloring for each subformula.

## Command line

Run these commands from the repository root.

```sh
cargo run --release -- examples/chain.hrg 'AF c2'
cargo run --release -- examples/chain_disc.hrg 'AG EF c2'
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

The implementation covers CTL* and direct Büchi queries. The old tool’s qPCTL syntax, witness extraction, and finite/infinite family counts are outside this version.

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
