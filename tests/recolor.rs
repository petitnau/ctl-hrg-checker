// Independent oracle: enumerate complete derivations up to a height, glue the
// actual graphs, and evaluate on their vertices. No behaviour summaries are used.
use hrg_check::{
    check,
    grammar::{Colors, Grammar},
};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Debug)]
struct Tree {
    rule: usize,
    children: Vec<Tree>,
}
fn derivations(g: &Grammar, a: usize, depth: u8) -> Vec<Tree> {
    if depth == 0 {
        return Vec::new();
    }
    let mut trees = Vec::new();
    for (i, r) in g.rules.iter().enumerate().filter(|(_, r)| r.symbol == a) {
        let mut assignments = vec![Vec::new()];
        for h in &r.holes {
            let choices = derivations(g, h.symbol, depth - 1);
            assignments = assignments
                .into_iter()
                .flat_map(|prefix| {
                    choices.iter().map(move |t| {
                        let mut v = prefix.clone();
                        v.push(t.clone());
                        v
                    })
                })
                .collect();
        }
        trees.extend(
            assignments
                .into_iter()
                .map(|children| Tree { rule: i, children }),
        );
    }
    trees
}
#[derive(Default, Debug, PartialEq)]
struct Lts {
    labels: Vec<Colors>,
    edges: BTreeSet<(usize, usize)>,
}
fn expand(g: &Grammar, t: &Tree, ports: &[usize], graph: &mut Lts, key: &mut Vec<usize>) {
    let r = &g.rules[t.rule];
    key.push(r.origin);
    let mut vertices = ports.to_vec();
    for (_, label) in &r.vertices {
        vertices.push(graph.labels.len());
        graph.labels.push(label.clone());
    }
    for &(i, j) in &r.edges {
        graph.edges.insert((vertices[i], vertices[j]));
    }
    for (child, h) in t.children.iter().zip(&r.holes) {
        expand(
            g,
            child,
            &h.ports.iter().map(|&v| vertices[v]).collect::<Vec<_>>(),
            graph,
            key,
        );
    }
}
fn graphs(g: &Grammar, depth: u8) -> BTreeMap<Vec<usize>, Lts> {
    let mut map = BTreeMap::new();
    for s in &g.starts {
        for t in derivations(g, *s, depth) {
            let mut graph = Lts::default();
            let mut key = Vec::new();
            expand(g, &t, &[], &mut graph, &mut key);
            if let Some(prior) = map.get(&key) {
                assert_eq!(prior, &graph);
            } else {
                map.insert(key, graph);
            }
        }
    }
    map
}
impl Lts {
    fn labels(&self, c: usize) -> Vec<bool> {
        self.labels.iter().map(|cs| cs.contains(&c)).collect()
    }
    fn pre(&self, set: &[bool]) -> Vec<bool> {
        (0..set.len())
            .map(|i| self.edges.iter().any(|&(u, v)| u == i && set[v]))
            .collect()
    }
    fn fix(&self, initial: bool, f: impl Fn(&[bool]) -> Vec<bool>) -> Vec<bool> {
        let mut set = vec![initial; self.labels.len()];
        loop {
            let next = f(&set);
            if next == set {
                return next;
            }
            set = next
        }
    }
    fn eg(&self, p: &[bool]) -> Vec<bool> {
        self.fix(true, |s| zip(p, &self.pre(s), |l, r| l && r))
    }
    fn ef(&self, p: &[bool]) -> Vec<bool> {
        let live = self.eg(&vec![true; p.len()]);
        self.fix(false, |s| {
            zip(&zip(p, &live, |l, r| l && r), &self.pre(s), |l, r| l || r)
        })
    }
}
fn zip(x: &[bool], y: &[bool], f: impl Fn(bool, bool) -> bool) -> Vec<bool> {
    x.iter().zip(y).map(|(&l, &r)| f(l, r)).collect()
}
fn neg(x: &[bool]) -> Vec<bool> {
    x.iter().map(|b| !b).collect()
}
fn compare(src: &str, query: &str, depth: u8, oracle: impl Fn(&Lts) -> Vec<bool>) {
    let input = Grammar::parse(src).unwrap();
    let result = check(src, query).unwrap();
    let original = graphs(&input, depth);
    let recolored = graphs(&result.grammar, depth);
    assert!(!original.is_empty());
    assert!(
        original.keys().eq(recolored.keys()),
        "complete derivations differ for {query}"
    );
    for (key, mut actual) in recolored {
        let g = &original[&key];
        assert_eq!(
            actual.labels(result.color),
            oracle(g),
            "{query}, derivation {key:?}"
        );
        for cs in &mut actual.labels {
            cs.remove(&result.color);
        }
        assert_eq!(
            &actual, g,
            "erasing the result color must recover the original graph"
        );
    }
    let roundtrip = Grammar::parse(&result.text()).unwrap();
    assert_eq!(roundtrip.to_hrg(), result.grammar.to_hrg());
}
const CHAIN: &str = include_str!("../examples/chain.hrg");
const DISCONNECTED: &str = include_str!("fixtures/chain_disc.hrg");
const EVENTUALLY: &str = "initial 0\naccept 1\n0 * -> 0\n0 c2 -> 1\n1 * -> 1";
#[test]
fn chains_and_contexts() {
    for src in [CHAIN, DISCONNECTED] {
        compare(src, "EF c2", 7, |g| g.ef(&g.labels(2)));
        compare(src, "AF c2", 7, |g| neg(&g.eg(&neg(&g.labels(2)))));
        compare(
            src,
            "AG EF c2",
            6,
            |g| neg(&g.ef(&neg(&g.ef(&g.labels(2))))),
        );
        compare(src, &format!("all\n{EVENTUALLY}"), 6, |g| {
            neg(&g.eg(&neg(&g.labels(2))))
        });
        compare(src, &format!("exists\n{EVENTUALLY}"), 6, |g| {
            g.ef(&g.labels(2))
        });
    }
}
#[test]
fn siblings_aliases_sparse_ids_and_deadlocks() {
    let src="0: (7:) -0- [0:1] -1- (7:); (7:) -0- [1:1] -1- (9:2) --> (9:2)\n1: {0} --> (4:) --> {1}\n1: {0}; {1}";
    for q in ["EF c2", "EX c2", "AX c2"] {
        compare(src, q, 3, |g| {
            let p = g.labels(2);
            let live = g.eg(&vec![true; p.len()]);
            match q {
                "EF c2" => g.ef(&p),
                "EX c2" => g.pre(&zip(&p, &live, |l, r| l && r)),
                _ => neg(&g.pre(&zip(&neg(&p), &live, |l, r| l && r))),
            }
        });
    }
    compare("0: (0:1) --> (1:2)", "A false", 1, |g| {
        vec![true; g.labels.len()]
    });
    compare("0: (0:1) --> (1:2)", "E true", 1, |g| {
        vec![false; g.labels.len()]
    });
}
#[test]
fn nondeterministic_automata_quantify_over_words_before_runs() {
    // Guesses on the first letter which color occurs at the next position.
    let both = "initial 0\naccept 3\n0 * -> 1\n0 * -> 2\n1 c1 -> 3\n2 c2 -> 3\n3 * -> 3";
    let graph = "0: (0:) --> (1:1) --> (1:1); (0:) --> (2:2) --> (2:2); (0:) --> (3:) --> (3:)";
    for mode in ["all", "exists"] {
        compare(graph, &format!("{mode}\n{both}"), 1, |g| {
            let okay = zip(&g.labels(1), &g.labels(2), |a, b| a || b);
            if mode == "all" {
                neg(&g.pre(&neg(&okay)))
            } else {
                g.pre(&okay)
            }
        });
    }
    let graph = graph.split("; (0:) --> (3:)").next().unwrap();
    compare(graph, &format!("all\n{both}"), 1, |_| vec![true; 3]);
}
#[test]
fn distinct_acceptance_obligations_and_branching() {
    let fork = "0: (0:) --> (1:1) --> (1:1); (0:) --> (2:2) --> (2:2)";
    compare(fork, "E(G F c1 & G F c2)", 1, |_| vec![false; 3]);
    compare(fork, "A(F G c1 | F G c2)", 1, |_| vec![true; 3]);
    compare(fork, "(EF c1 & EF c2) & !E(F c1 & F c2)", 1, |_| {
        vec![true, false, false]
    });
    compare("0: (0:1) <-> (1:2)", "A(G F c1 & G F c2)", 1, |_| {
        vec![true; 2]
    });
}
#[test]
fn grammar_validation_empty_languages_and_color_freshness() {
    for src in [
        "0: (0:) -1- [0:4]",
        "0: {0}",
        "0: (9:1); (9:2)",
        "0: (0:) --> [0:1]",
        "0: [0:1]\n1: {0}",
    ] {
        assert!(Grammar::parse(src).is_err(), "{src}")
    }
    for q in ["c1", "EG c1"] {
        let r = check("0: [7:0]", q).unwrap();
        assert!(r.grammar.rules.is_empty() && r.grammar.starts.is_empty());
    }
    compare("0: (0:1) --> (0:1)", "(EF c1 & !c0) & !c2", 1, |_| {
        vec![true]
    });
    assert!(check(CHAIN, "X c2").is_err());
    assert!(check(CHAIN, "all\ninitial 0\naccept 1\n0 garbage -> 1").is_err());
}
#[test]
fn existing_grammar_files_parse() {
    for name in [
        "dining_cryptographers",
        "ipv4_zeroconf",
        "robbery",
        "sierp",
        "spgs",
        "trees",
    ] {
        let path = format!("{}/examples/{name}.hrg", env!("CARGO_MANIFEST_DIR"));
        let g = Grammar::parse(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert!(!g.rules.is_empty(), "{name}");
    }
}

#[test]
fn alternating_loops_have_their_own_infinite_behaviour() {
    // Each individual loop eventually stays in one color. Alternation violates
    // the disjunction. The accepting/rejecting cycle crosses production boundaries.
    let grammar = "0: (0:) -0- [0:1]; (0:) -0- [1:2]\n1: {0} <-> (2:1)\n2: {0} <-> (2:2)";
    compare(grammar, "A(F G !c1 | F G !c2)", 2, |_| vec![false; 3]);
    compare(grammar, "E(G F c1 & G F c2)", 2, |_| vec![true; 3]);
}

// Evaluate LTL on a deterministic lasso by least/greatest fixed points on
// positions of its finite representation. Independent of the NBA translation.
#[test]
fn ltl_on_small_lassos() {
    use hrg_check::formula::{Binary, Formula, Unary};
    fn eval(f: &Formula, g: &Lts) -> Vec<bool> {
        match f {
            Formula::Atom(c) => g.labels(*c),
            Formula::Const(b) => vec![*b; g.labels.len()],
            Formula::Unary(op, x) => {
                let x = eval(x, g);
                match op {
                    Unary::Not => neg(&x),
                    Unary::X => g.pre(&x),
                    Unary::F => g.fix(false, |s| zip(&x, &g.pre(s), |l, r| l || r)),
                    Unary::G => g.fix(true, |s| zip(&x, &g.pre(s), |l, r| l && r)),
                    Unary::All | Unary::Exists => x,
                }
            }
            Formula::Binary(op, x, y) => {
                let x = eval(x, g);
                let y = eval(y, g);
                match op {
                    Binary::Until => g.fix(false, |s| {
                        zip(&y, &zip(&x, &g.pre(s), |a, b| a && b), |a, b| a || b)
                    }),
                    Binary::Release => g.fix(true, |s| {
                        zip(&y, &zip(&x, &g.pre(s), |a, b| a || b), |a, b| a && b)
                    }),
                    Binary::And => zip(&x, &y, |a, b| a && b),
                    Binary::Or => zip(&x, &y, |a, b| a || b),
                    Binary::Implies => zip(&x, &y, |a, b| !a || b),
                    Binary::Iff => zip(&x, &y, |a, b| a == b),
                }
            }
        }
    }
    for bits in 0..8 {
        let v = |i: usize| format!("({i}:{})", if bits & (1 << i) != 0 { "1" } else { "2" });
        for back in 0..3 {
            let src = format!("0: {} --> {} --> {} --> {}", v(0), v(1), v(2), v(back));
            for q in [
                "A((c1 U c2) R X c1)",
                "E((G F c1) & (G F c2))",
                "A(!((X c2) U (G c1)))",
                "E((F c1) U (c2 U (X c1)))",
                "A((F G c2) <-> (G F c2))",
                "A(!E(c1 U X c2) -> X c1)",
            ] {
                let f = Formula::parse(q).unwrap();
                compare(&src, q, 1, |g| eval(&f, g));
            }
        }
    }
}

#[test]
fn qualitative_paper_properties_and_protocol_automaton() {
    // Staying in the blue self-loop is possible, but leaving it has positive
    // probability at each visit. The probability of staying forever is zero.
    let leak = "0: (0:2) --> (0:2); (0:2) --> (1:) --> (1:)";
    let at_root = |graph, query| check(graph, query).unwrap().vertex_results()[&(1, 0)];
    assert_eq!(at_root(leak, "EG c2"), (true, false));
    assert_eq!(at_root(leak, "G>0 c2"), (false, true));
    let closed = "0: (0:2) --> (1:2) --> (1:2); (0:2) --> (2:) --> (2:)";
    for q in ["G>0 c2", "F>0 c2", "X>0 c2"] {
        assert_eq!(at_root(closed, q), (true, false));
    }
    for q in ["G=1 c2", "X=1 c2"] {
        assert_eq!(at_root(closed, q), (false, true));
    }
    let correctness = include_str!("../examples/dining-correctness.ba");
    assert_eq!(
        at_root("0: (0:3) --> (1:2) --> (2:4) --> (2:4)", correctness),
        (true, false)
    );
    assert_eq!(
        at_root("0: (0:3) --> (1:2) --> (2:3) --> (2:3)", correctness),
        (false, true)
    );
}
