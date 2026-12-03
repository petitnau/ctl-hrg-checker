//! CTL* recoloring of families of finite transition systems given by HRGs.
#![cfg_attr(target_arch = "wasm32", no_std)]
#[macro_use]
extern crate alloc;
use alloc::{
    collections::{BTreeMap, BTreeSet},
    string::{String, ToString},
    vec::Vec,
};
// Numeric identifiers have the same accepted range in native and WebAssembly builds.
fn number(s: &str) -> Result<usize, core::num::ParseIntError> {
    s.parse::<u32>().map(|n| n as usize)
}

pub mod automaton;
mod behaviour;
pub mod diagram;
pub mod formula;
pub mod grammar;
mod refine;
#[cfg(target_arch = "wasm32")]
mod web;

use automaton::{translate, Automaton};
use formula::{Binary, Formula, Ltl, Unary};
use grammar::{Colors, Grammar};

#[derive(Clone, Debug)]
pub struct Checked {
    pub grammar: Grammar,
    pub color: usize,
    pub property: String,
}
impl Checked {
    /// For each source vertex, record which truth values occur in complete derivations.
    pub fn vertex_results(&self) -> BTreeMap<(usize, usize), (bool, bool)> {
        let mut rows = BTreeMap::new();
        for r in &self.grammar.rules {
            for (v, cs) in &r.vertices {
                let entry = rows.entry((r.origin + 1, *v)).or_insert((false, false));
                if cs.contains(&self.color) {
                    entry.0 = true
                } else {
                    entry.1 = true
                }
            }
        }
        rows
    }
    pub fn text(&self) -> String {
        let mut out = format!(
            "# c{} marks vertices satisfying {}\n",
            self.color, self.property
        );
        let origins: Vec<_> = self
            .grammar
            .rules
            .iter()
            .map(|r| (r.origin + 1).to_string())
            .collect();
        out.push_str(&format!(
            "# Source production of each output rule (one-based): {}\n",
            origins.join(" ")
        ));
        for ((rule, vertex), (yes, no)) in self.vertex_results() {
            let verdict = match (yes, no) {
                (true, true) => "some",
                (true, false) => "all",
                _ => "no",
            };
            out.push_str(&format!(
                "# Production {rule}, vertex {vertex}: true in {verdict} generated occurrences\n"
            ));
        }
        out.push_str(&self.grammar.to_hrg());
        out
    }
}
impl Grammar {
    fn trim(&mut self) {
        let mut productive = BTreeSet::new();
        loop {
            let n = productive.len();
            for r in &self.rules {
                if r.holes.iter().all(|h| productive.contains(&h.symbol)) {
                    productive.insert(r.symbol);
                }
            }
            if productive.len() == n {
                break;
            }
        }
        self.starts.retain(|s| productive.contains(s));
        self.rules
            .retain(|r| r.holes.iter().all(|h| productive.contains(&h.symbol)));
        let mut reachable: BTreeSet<_> = self.starts.iter().copied().collect();
        loop {
            let n = reachable.len();
            for r in &self.rules {
                if reachable.contains(&r.symbol) {
                    reachable.extend(r.holes.iter().map(|h| h.symbol));
                }
            }
            if reachable.len() == n {
                break;
            }
        }
        self.rules.retain(|r| reachable.contains(&r.symbol));
    }
}
struct Checker<'a> {
    g: Grammar,
    original: Colors,
    reserved: Colors,
    next: usize,
    cache: BTreeMap<Formula, usize>,
    observe: Option<&'a mut dyn FnMut(&Checked)>,
}
impl Checker<'_> {
    fn fresh(&mut self) -> usize {
        while self.reserved.contains(&self.next) {
            self.next += 1
        }
        let id = self.next;
        self.next += 1;
        id
    }
    fn snapshot(&self, color: usize, property: String) -> Checked {
        let mut grammar = self.g.clone();
        for r in &mut grammar.rules {
            for (_, cs) in &mut r.vertices {
                cs.retain(|c| *c == color || self.original.contains(c));
            }
        }
        Checked {
            grammar,
            color,
            property,
        }
    }
    fn state(&mut self, f: &Formula) -> Result<usize, String> {
        if let Some(&c) = self.cache.get(f) {
            return Ok(c);
        }
        let color = self.fresh();
        match f {
            Formula::Unary(op @ (Unary::All | Unary::Exists), x) => {
                let path = self.path(x)?;
                self.g = refine::recolor(&self.g, &translate(path), *op == Unary::All, color);
            }
            Formula::Unary(Unary::Not, x) => {
                let i = self.state(x)?;
                self.paint(color, |cs| !cs.contains(&i));
            }
            Formula::Binary(op, x, y) if !matches!(op, Binary::Until | Binary::Release) => {
                let i = self.state(x)?;
                let j = self.state(y)?;
                self.paint(color, |cs| {
                    let l = cs.contains(&i);
                    let r = cs.contains(&j);
                    match op {
                        Binary::And => l && r,
                        Binary::Or => l || r,
                        Binary::Implies => !l || r,
                        Binary::Iff => l == r,
                        _ => unreachable!(),
                    }
                });
            }
            Formula::Atom(i) => self.paint(color, |cs| cs.contains(i)),
            Formula::Const(v) => self.paint(color, |_| *v),
            _ => {
                return Err(format!(
                    "temporal operator in state formula '{f}' needs A or E"
                ))
            }
        }
        self.cache.insert(f.clone(), color);
        if self.observe.is_some() {
            let stage = self.snapshot(color, f.to_string());
            self.observe.as_mut().unwrap()(&stage);
        }
        Ok(color)
    }
    fn paint(&mut self, color: usize, test: impl Fn(&Colors) -> bool) {
        for rule in &mut self.g.rules {
            for (_, cs) in &mut rule.vertices {
                if test(cs) {
                    cs.insert(color);
                }
            }
        }
    }
    fn path(&mut self, f: &Formula) -> Result<Ltl, String> {
        Ok(match f {
            Formula::Const(v) => Ltl::Const(*v),
            Formula::Atom(i) => Ltl::Lit(*i, true),
            Formula::Unary(Unary::All | Unary::Exists, _) => Ltl::Lit(self.state(f)?, true),
            Formula::Unary(op, x) => {
                let x = self.path(x)?;
                match op {
                    Unary::Not => x.neg(),
                    Unary::X => Ltl::Next(x.into()),
                    Unary::F => Ltl::Until(Ltl::Const(true).into(), x.into()),
                    Unary::G => Ltl::Release(Ltl::Const(false).into(), x.into()),
                    _ => unreachable!(),
                }
            }
            Formula::Binary(op, x, y) => {
                let x = self.path(x)?;
                let y = self.path(y)?;
                match op {
                    Binary::And => Ltl::And(x.into(), y.into()),
                    Binary::Or => Ltl::Or(x.into(), y.into()),
                    Binary::Until => Ltl::Until(x.into(), y.into()),
                    Binary::Release => Ltl::Release(x.into(), y.into()),
                    Binary::Implies => Ltl::Or(x.neg().into(), y.into()),
                    Binary::Iff => Ltl::Or(
                        Ltl::And(x.neg().into(), y.neg().into()).into(),
                        Ltl::And(x.into(), y.into()).into(),
                    ),
                }
            }
        })
    }
}
pub fn check(grammar: &str, query: &str) -> Result<Checked, String> {
    solve(grammar, query, None)
}
/// Each reported grammar contains the original colors plus just the selected result.
pub fn check_with(
    grammar: &str,
    query: &str,
    mut observe: impl FnMut(&Checked),
) -> Result<Checked, String> {
    solve(grammar, query, Some(&mut observe))
}
fn solve(
    grammar: &str,
    query: &str,
    observe: Option<&mut dyn FnMut(&Checked)>,
) -> Result<Checked, String> {
    let mut g = Grammar::parse(grammar)?;
    let original: Colors = g
        .rules
        .iter()
        .flat_map(|r| r.vertices.iter().flat_map(|(_, cs)| cs.iter().copied()))
        .collect();
    g.trim();
    let mut c = Checker {
        g,
        original: original.clone(),
        reserved: original,
        next: 0,
        cache: BTreeMap::new(),
        observe,
    };
    let mut lines = query.trim().lines();
    match lines.next().map(str::trim) {
        Some(mode @ ("all" | "exists")) => {
            let m = Automaton::parse(&lines.collect::<Vec<_>>().join("\n"))?;
            let color = c.fresh();
            c.g = refine::recolor(&c.g, &m, mode == "all", color);
            let stage = c.snapshot(
                color,
                format!("{mode} paths accepted by the supplied automaton"),
            );
            if let Some(observe) = c.observe {
                observe(&stage);
            }
            Ok(stage)
        }
        _ => {
            let f = Formula::parse(query)?;
            f.atoms(&mut c.reserved);
            let color = c.state(&f)?;
            Ok(c.snapshot(color, f.to_string()))
        }
    }
}
