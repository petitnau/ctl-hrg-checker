//! Production diagrams and finite sequences of hyperedge replacements.
use crate::grammar::{Colors, Grammar, Rule};
use alloc::{
    collections::BTreeSet,
    string::{String, ToString},
    vec::Vec,
};
use core::fmt::Write;

struct Vertex<'a> {
    local: usize,
    colors: Option<&'a Colors>,
    occurrence: usize,
    production: usize,
}
pub struct FrontierHole {
    pub local: usize,
    pub symbol: usize,
    pub occurrence: usize,
    ports: Vec<usize>,
}

pub struct Diagram<'a> {
    vertices: Vec<Vertex<'a>>,
    edges: BTreeSet<(usize, usize)>,
    // Indices are stable across replacements, even with aliased ports or repeated symbols.
    pub holes: Vec<Option<FrontierHole>>,
    replacements: usize,
}

impl<'a> Diagram<'a> {
    pub fn new(
        grammar: &'a Grammar,
        production: usize,
        steps: &[(usize, usize)],
    ) -> Result<Self, String> {
        let root = grammar.rules.get(production).ok_or("Unknown production")?;
        let mut d = Self {
            vertices: Vec::new(),
            edges: BTreeSet::new(),
            holes: Vec::new(),
            replacements: 0,
        };
        for local in 0..root.arity {
            d.vertices.push(Vertex {
                local,
                colors: None,
                production,
                occurrence: 0,
            });
        }
        d.insert(root, production, (0..root.arity).collect());
        for &(hole, choice) in steps {
            let rule = grammar
                .rules
                .get(choice)
                .ok_or("Unknown replacement production")?;
            let h = d
                .holes
                .get_mut(hole)
                .and_then(Option::take)
                .ok_or("Unknown or already expanded hyperedge")?;
            if h.symbol != rule.symbol || h.ports.len() != rule.arity {
                return Err("Replacement symbol or arity does not match the hyperedge".into());
            }
            d.replacements += 1;
            d.insert(rule, choice, h.ports);
        }
        Ok(d)
    }

    fn insert(&mut self, rule: &'a Rule, production: usize, mut nodes: Vec<usize>) {
        for (local, colors) in &rule.vertices {
            nodes.push(self.vertices.len());
            self.vertices.push(Vertex {
                local: *local,
                colors: Some(colors),
                occurrence: self.replacements,
                production,
            });
        }
        for &(a, b) in &rule.edges {
            self.edges.insert((nodes[a], nodes[b]));
        }
        for h in &rule.holes {
            self.holes.push(Some(FrontierHole {
                local: h.id,
                symbol: h.symbol,
                occurrence: self.replacements,
                ports: h.ports.iter().map(|&v| nodes[v]).collect(),
            }));
        }
    }

    pub fn dot(&self, result: Option<usize>) -> String {
        let mut out = String::from(
            r##"digraph HRG {
  graph [rankdir=LR, bgcolor="transparent", pad=0.35, nodesep=0.48, ranksep=0.65, outputorder=edgesfirst];
  node [fontname="Helvetica", fontsize=12, fontcolor="#172f35", penwidth=1.6, color="#506669"];
  edge [fontname="Helvetica", fontsize=11, arrowsize=0.72, penwidth=1.6, color="#496065"];
"##,
        );
        let palette = [
            "#e4eae7", "#f5bfba", "#bedaf4", "#c4e1bb", "#e1c9ef", "#f5dea1", "#afdeda", "#f5caa6",
        ];
        for (i, n) in self.vertices.iter().enumerate() {
            if let Some(colors) = n.colors {
                let original: Vec<_> = colors
                    .iter()
                    .copied()
                    .filter(|c| Some(*c) != result)
                    .collect();
                let labels: Vec<_> = original
                    .chunks(4)
                    .map(|line| {
                        line.iter()
                            .map(|c| format!("c{c}"))
                            .collect::<Vec<_>>()
                            .join(", ")
                    })
                    .collect();
                let fills = if original.is_empty() {
                    String::from("#f4f6f2")
                } else {
                    original
                        .iter()
                        .map(|c| palette[c % palette.len()])
                        .collect::<Vec<_>>()
                        .join(":")
                };
                let style = if original.len() > 1 {
                    "wedged"
                } else {
                    "filled"
                };
                let name = instance_label("v", n.local, n.occurrence);
                let label = core::iter::once(name.as_str())
                    .chain(labels.iter().map(String::as_str))
                    .collect::<Vec<_>>()
                    .join("\\n");
                let (ring, verdict) = match result {
                    Some(c) if colors.contains(&c) => (
                        ", peripheries=2, color=\"#087467\", penwidth=2.6",
                        "; satisfies the selected property",
                    ),
                    Some(_) => ("", "; does not satisfy the selected property"),
                    None => ("", ""),
                };
                let production = n.production + 1;
                let tooltip = format!(
                    "Production {production}, vertex {}, occurrence {}{verdict}",
                    n.local, n.occurrence
                );
                writeln!(out,
                    "  n{i} [id=\"vertex-{i}\", shape=circle, style={style}, fillcolor=\"{fills}\", \
                     label=\"{label}\"{ring}, tooltip=\"{tooltip}\"];"
                ).unwrap();
            } else {
                let port = n.local;
                writeln!(
                    out,
                    "  n{i} [id=\"port-{i}\", shape=diamond, style=filled, fillcolor=\"#344c53\", \
                     fontcolor=white, label=\"{{{port}}}\", tooltip=\"External port {port}\"];"
                )
                .unwrap();
            }
        }
        for &(u, v) in &self.edges {
            let both = u != v && self.edges.contains(&(v, u));
            if both && u > v {
                continue;
            }
            writeln!(
                out,
                "  n{u} -> n{v} [dir={}];",
                if both { "both" } else { "forward" }
            )
            .unwrap();
        }
        for (i, hole) in self.holes.iter().enumerate() {
            let Some(h) = hole else { continue };
            let name = instance_label("h", h.local, h.occurrence);
            let symbol = h.symbol;
            let tooltip = format!(
                "Hyperedge {}, symbol N{symbol}, occurrence {}",
                h.local, h.occurrence
            );
            writeln!(out,
                "  h{i} [id=\"hole-{i}\", shape=box, style=\"rounded,filled\", color=\"#99713f\", \
                 fillcolor=\"#ffebc9\", margin=\"0.15,0.10\", label=\"{name}\\nN{symbol}\", tooltip=\"{tooltip}\"];"
            ).unwrap();
            for (p, v) in h.ports.iter().enumerate() {
                writeln!(out,
                    "  h{i} -> n{v} [dir=none, style=dashed, color=\"#a58152\", fontcolor=\"#77582e\", \
                     label=\"{p}\", tooltip=\"Attachment at port {p}\"];"
                ).unwrap();
            }
        }
        out.push_str("}\n");
        out
    }
}

fn instance_label(prefix: &str, local: usize, occurrence: usize) -> String {
    let mut label = format!("{prefix}{local}");
    if occurrence > 0 {
        label.push('@');
        label.push_str(&occurrence.to_string());
    }
    label
}
