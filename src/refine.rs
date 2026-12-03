use crate::{
    automaton::Automaton,
    behaviour::{Algebra, Graph, Summary},
    grammar::{Grammar, Rule},
};
use alloc::{
    collections::{BTreeMap, BTreeSet},
    vec::Vec,
};

#[derive(Default)]
struct Summaries {
    values: Vec<Summary>,
    ids: BTreeMap<Summary, usize>,
}
impl Summaries {
    fn intern(&mut self, s: Summary) -> usize {
        if let Some(&i) = self.ids.get(&s) {
            return i;
        }
        let i = self.values.len();
        self.values.push(s.clone());
        self.ids.insert(s, i);
        i
    }
}
struct Instance {
    graph: Graph,
    local: Vec<usize>,
}
impl Instance {
    fn build(
        r: &Rule,
        children: &[usize],
        context: Option<&Summary>,
        omit: Option<usize>,
        summaries: &Summaries,
        letters: &[usize],
    ) -> Self {
        let mut graph = Graph::default();
        let mut local = if let Some(ctx) = context {
            graph.letters = ctx.letters.clone();
            graph.attach(ctx, &(0..ctx.letters.len()).collect::<Vec<_>>());
            ctx.ports.clone()
        } else {
            graph.letters = vec![None; r.arity];
            (0..r.arity).collect()
        };
        for &letter in letters {
            local.push(graph.letters.len());
            graph.letters.push(Some(letter));
        }
        for &(u, v) in &r.edges {
            graph.edge(local[u], local[v]);
        }
        for (i, h) in r.holes.iter().enumerate() {
            if Some(i) != omit {
                let ports: Vec<_> = h.ports.iter().map(|&p| local[p]).collect();
                // An inside summary has one distinct, uncolored vertex per port.
                graph.attach(&summaries.values[children[i]], &ports);
            }
        }
        Self { graph, local }
    }
}

fn combinations(choices: &[Vec<usize>], mut visit: impl FnMut(&[usize])) {
    if choices.iter().any(Vec::is_empty) {
        return;
    }
    let mut index = vec![0; choices.len()];
    loop {
        let tuple: Vec<_> = choices.iter().zip(&index).map(|(c, i)| c[*i]).collect();
        visit(&tuple);
        let Some(k) = (0..choices.len())
            .rev()
            .find(|&k| index[k] + 1 < choices[k].len())
        else {
            return;
        };
        index[k] += 1;
        index[k + 1..].fill(0);
    }
}

struct Variant {
    rule: usize,
    children: Vec<usize>,
}

/// Refine complete derivations bottom up, then propagate only reachable outside
/// contexts. A child context includes its siblings and excludes the child itself.
pub fn recolor(g: &Grammar, machine: &Automaton, universal: bool, color: usize) -> Grammar {
    let mut a = Algebra::new(machine);
    // Refinement changes colors and child symbols but preserves the geometry
    // of each source production. Equal letter profiles make these copies
    // indistinguishable to this automaton for the given child summaries.
    let mut shapes = BTreeMap::new();
    let mut copies = Vec::new();
    let letters: Vec<Vec<_>> = g
        .rules
        .iter()
        .map(|r| r.vertices.iter().map(|(_, cs)| a.letter(cs)).collect())
        .collect();
    let shape_ids: Vec<_> = g
        .rules
        .iter()
        .zip(&letters)
        .map(|(r, letters)| {
            let next = shapes.len();
            let id = *shapes.entry((r.origin, letters)).or_insert_with(|| {
                copies.push(0);
                next
            });
            copies[id] += 1;
            id
        })
        .collect();
    let mut summaries = Summaries::default();
    let empty = summaries.intern(Summary::default());
    let mut inside: BTreeMap<usize, BTreeSet<usize>> = BTreeMap::new();
    let mut seen = vec![BTreeSet::new(); g.rules.len()];
    let mut variants: BTreeMap<(usize, usize), Vec<Variant>> = BTreeMap::new();
    loop {
        let mut changed = false;
        for (i, r) in g.rules.iter().enumerate() {
            let choices: Vec<Vec<_>> = r
                .holes
                .iter()
                .map(|h| {
                    inside
                        .get(&h.symbol)
                        .into_iter()
                        .flatten()
                        .copied()
                        .collect()
                })
                .collect();
            combinations(&choices, |children| {
                if !seen[i].insert(children.to_vec()) {
                    return;
                }
                let inst = Instance::build(r, children, None, None, &summaries, &letters[i]);
                let id = summaries.intern(inst.graph.project(&inst.local[..r.arity], &mut a));
                changed |= inside.entry(r.symbol).or_default().insert(id);
                variants.entry((r.symbol, id)).or_default().push(Variant {
                    rule: i,
                    children: children.to_vec(),
                });
            });
        }
        if !changed {
            break;
        }
    }
    let mut starts = Vec::new();
    let mut pending = Vec::new();
    let mut ids = BTreeMap::new();
    let mut intern = |key, pending: &mut Vec<_>| {
        *ids.entry(key).or_insert_with(|| {
            let i = pending.len();
            pending.push(key);
            i
        })
    };
    for start in &g.starts {
        for &id in inside.get(start).into_iter().flatten() {
            starts.push(intern((*start, id, empty), &mut pending));
        }
    }
    let mut rules = Vec::new();
    let mut templates = Vec::new();
    let mut template_ids = BTreeMap::new();
    let mut context_cache = BTreeMap::new();
    let mut verdict_cache = BTreeMap::new();
    let mut pos = 0;
    while pos < pending.len() {
        let (symbol, inside, ctx) = pending[pos];
        for Variant { rule: i, children } in &variants[&(symbol, inside)] {
            let r = &g.rules[*i];
            let shape = shape_ids[*i];
            let mut evaluate = || {
                if r.vertices.is_empty() {
                    return Vec::new();
                }
                let inst = Instance::build(
                    r,
                    children,
                    Some(&summaries.values[ctx]),
                    None,
                    &summaries,
                    &letters[*i],
                );
                inst.graph
                    .verdicts(&inst.local[r.arity..], universal, &mut a)
            };
            // With a unique shape each full tuple is visited just once.
            let computed;
            let verdicts: &[bool] = if copies[shape] > 1 {
                verdict_cache
                    .entry((shape, ctx, children.clone()))
                    .or_insert_with(evaluate)
            } else {
                computed = evaluate();
                &computed
            };
            // Keep a single colored RHS for all variants sharing those colors.
            // Only its symbol and its ordered child symbols vary during compaction.
            let key = (r.origin, &r.vertices, verdicts.to_vec());
            let template = *template_ids.entry(key).or_insert_with(|| {
                let mut template = r.clone();
                for ((_, colors), &holds) in template.vertices.iter_mut().zip(verdicts) {
                    if holds {
                        colors.insert(color);
                    }
                }
                let id = templates.len();
                templates.push(template);
                id
            });
            let mut child_symbols = Vec::with_capacity(r.holes.len());
            for (j, h) in r.holes.iter().enumerate() {
                // The child being replaced cannot influence its own outside context.
                let siblings: Vec<_> = children[..j]
                    .iter()
                    .chain(&children[j + 1..])
                    .copied()
                    .collect();
                let outside = *context_cache
                    .entry((shape, ctx, j, siblings))
                    .or_insert_with(|| {
                        let partial = Instance::build(
                            r,
                            children,
                            Some(&summaries.values[ctx]),
                            Some(j),
                            &summaries,
                            &letters[*i],
                        );
                        let ports: Vec<_> = h.ports.iter().map(|&v| partial.local[v]).collect();
                        summaries.intern(partial.graph.project(&ports, &mut a))
                    });
                child_symbols.push(intern((h.symbol, children[j], outside), &mut pending));
            }
            rules.push(RefinedRule {
                symbol: pos,
                template,
                children: child_symbols,
            });
        }
        pos += 1;
    }
    compact(starts, rules, templates, pending.len())
}

// Merge refined symbols that have the same alternatives modulo a stable partition.
// A production's origin identifies its fixed geometry; its colors and ordered child
// blocks account for everything that can differ between two copies of that rule.
struct RefinedRule {
    symbol: usize,
    template: usize,
    children: Vec<usize>,
}
fn compact(
    mut starts: Vec<usize>,
    variants: Vec<RefinedRule>,
    templates: Vec<Rule>,
    symbols: usize,
) -> Grammar {
    let mut blocks = vec![0; symbols];
    loop {
        let mut alternatives = vec![BTreeSet::new(); symbols];
        for r in &variants {
            alternatives[r.symbol].insert((
                r.template,
                r.children
                    .iter()
                    .map(|&symbol| blocks[symbol])
                    .collect::<Vec<_>>(),
            ));
        }
        let mut classes = BTreeMap::new();
        let refined = alternatives
            .into_iter()
            .map(|signature| {
                let next = classes.len();
                *classes.entry(signature).or_insert(next)
            })
            .collect::<Vec<_>>();
        if blocks == refined {
            break;
        }
        blocks = refined;
    }
    let mut seen = BTreeSet::new();
    let mut rules = Vec::new();
    for mut variant in variants {
        let symbol = blocks[variant.symbol];
        for child in &mut variant.children {
            *child = blocks[*child];
        }
        let key = (symbol, variant.template, variant.children);
        if seen.contains(&key) {
            continue;
        }
        let mut rule = templates[variant.template].clone();
        rule.symbol = symbol;
        for (hole, &child) in rule.holes.iter_mut().zip(&key.2) {
            hole.symbol = child;
        }
        seen.insert(key);
        rules.push(rule);
    }
    for s in &mut starts {
        *s = blocks[*s];
    }
    starts.sort_unstable();
    starts.dedup();
    Grammar { starts, rules }
}
