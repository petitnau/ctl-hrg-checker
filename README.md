# CTL\* grammar checker

[Open the web checker](https://petitnau.github.io/ctl-hrg-checker/)

A finite set of graph production rules can describe infinitely many finite-state systems. For example, a recursive rule can generate doubly linked lists of unbounded length. Given a hyperedge replacement grammar and a CTL\* property, this checker analyzes the rules using finite summaries of how each graph fragment interacts with its surroundings. It returns a grammar for the same family, with a new color marking exactly the states that satisfy the property in each generated system.

The algorithm is described by Roberto Pettinau and Christoph Matheja in [*CTL\* Model Checking on Infinite Families of Finite-State Labeled Transition Systems* (TACAS 2026)](https://doi.org/10.1007/978-3-032-22749-2_15). The paper also shows how the resulting grammar can be used to decide whether infinitely many systems satisfy a property. [Technical report with proofs](https://arxiv.org/abs/2601.15756)

## Try the doubly linked lists

1. Open the web checker with **Doubly linked lists** selected. Click **Check property** for `AF c2`. This asks whether every infinite path from a vertex eventually reaches a blue vertex (`c2`).
2. Read the verdict beside the title. In every list, a path from the marked initial vertex can move back and forth between two red vertices forever, so `AF c2` fails there.
3. Click a production under **Result** to inspect its vertices. A red ring means the property is false there. One green ring means it holds there but can fail in another occurrence of the same input vertex. Two green rings mean it holds in every occurrence.

To check your own family, edit a production in the left pane. Double-click to add a vertex, drag its round handle to draw a transition, or add a hyperedge and connect its numbered ports. Select a vertex and toggle **Initial** to include it in the verdict. The two sentences report, respectively, whether **all, some, or no** generated graphs satisfy the property from **every** initial vertex and from **at least one** initial vertex. In a graph with no initial vertices, the first condition holds vacuously and the second fails.

Checking and drawing run locally in the browser. For offline use, download [the standalone HTML file](https://raw.githubusercontent.com/petitnau/ctl-hrg-checker/main/web/index.html) and open it. It includes the paper’s example grammars and properties.

## Command line

From the repository root, check a formula or supply a Büchi automaton as the path property.

```sh
cargo run --release -- examples/chain.hrg 'AF c2'
cargo run --release -- examples/chain.hrg --property examples/eventually-c2.ba
```

Both commands print the refined grammar. The comments identify the new color and map the refined productions back to the input. To render a production as an SVG, pass its number (starting at 1) and pipe the DOT output to Graphviz.

```sh
cargo run --release -- --dot 1 examples/chain.hrg 'AF c2' | dot -Tsvg > rule.svg
```

<details>
<summary>Grammar and property syntax</summary>

In a `.hrg` production, `(7:1,2)` is vertex 7 with colors 1 and 2, `{0}` is external port 0, and `[3:1]` is hyperedge 3 with symbol 1. Arrows (`-->`, `<--`, `<->`) are transitions. Write `-i-` to attach port *i* of a hyperedge. Port numbers start at zero. The default start symbol is 0. An optional line such as `start 0 4` declares alternative start symbols, each of arity zero. [Example grammars and properties](examples/)

CTL\* formulas use color propositions such as `c2`, Boolean connectives, path quantifiers `A` and `E`, and temporal operators `X`, `F`, `G`, `U`, and `R`. For example, `E(G F c1 & G F c2)` asks for a single path that visits both colors infinitely often. Path quantifiers range over infinite paths. The checker also accepts the qualitative operators used in the paper’s finite Markov chain examples (`X>0`, `X=1`, `F>0`, `G=1`, and `G>0`).

</details>

## Build and test

The Rust checker has no external crate dependencies. To rebuild the standalone web interface, use Rust 1.89 or later and Python 3.

```sh
rustup target add wasm32-unknown-unknown
cargo build --locked --release --lib --target wasm32-unknown-unknown
python3 package_web.py
```

Use Cargo to test the checker and Node.js to test the packaged web interface.

```sh
cargo test --locked
node tests/web.mjs
```
