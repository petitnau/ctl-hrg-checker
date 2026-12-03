use crate::{
    formula::{Binary, Formula, Ltl, Unary},
    grammar::Colors,
};
use alloc::{
    collections::{BTreeMap, BTreeSet},
    string::String,
    vec::Vec,
};

#[derive(Clone, Debug)]
pub enum Guard {
    True,
    False,
    Has(usize),
    Not(Box<Self>),
    And(Box<Self>, Box<Self>),
    Or(Box<Self>, Box<Self>),
    Literals(Vec<(usize, bool)>),
}
use alloc::boxed::Box;
impl Guard {
    pub fn matches(&self, colors: &Colors) -> bool {
        match self {
            Self::True => true,
            Self::False => false,
            Self::Has(c) => colors.contains(c),
            Self::Not(g) => !g.matches(colors),
            Self::And(x, y) => x.matches(colors) && y.matches(colors),
            Self::Or(x, y) => x.matches(colors) || y.matches(colors),
            Self::Literals(ls) => ls.iter().all(|(c, b)| colors.contains(c) == *b),
        }
    }
    fn parse(s: &str) -> Result<Self, String> {
        if s.trim() == "*" {
            return Ok(Self::True);
        }
        fn convert(f: Formula) -> Result<Guard, String> {
            Ok(match f {
                Formula::Const(true) => Guard::True,
                Formula::Const(false) => Guard::False,
                Formula::Atom(i) => Guard::Has(i),
                Formula::Unary(Unary::Not, x) => Guard::Not(convert(*x)?.into()),
                Formula::Binary(Binary::And, x, y) => {
                    Guard::And(convert(*x)?.into(), convert(*y)?.into())
                }
                Formula::Binary(Binary::Or, x, y) => {
                    Guard::Or(convert(*x)?.into(), convert(*y)?.into())
                }
                _ => return Err("guards support colors, constants, !, & and |".into()),
            })
        }
        convert(Formula::parse(s)?)
    }
}
#[derive(Debug)]
pub struct Transition {
    pub from: usize,
    pub guard: Guard,
    pub to: usize,
    pub marked: bool,
}
#[derive(Debug)]
pub struct Automaton {
    pub states: usize,
    pub initial: Vec<usize>,
    pub edges: Vec<Transition>,
}
impl Automaton {
    /// Text format: 'initial 0', 'accept 1', and '0 c2 -> 1'. State IDs are interned.
    pub fn parse(input: &str) -> Result<Self, String> {
        let mut states = BTreeSet::new();
        let mut initial = None;
        let mut finals = None;
        let mut edges = Vec::new();
        for (line, s) in input.lines().enumerate() {
            let s = s.split('#').next().unwrap().trim();
            if s.is_empty() {
                continue;
            }
            let parse = || -> Result<usize, String> {
                Err(format!(
                    "invalid state number on automaton line {}",
                    line + 1
                ))
            };
            let mut words = s.split_whitespace();
            let first = words.next().unwrap();
            if first == "initial" || first == "accept" {
                let set = if first == "initial" {
                    &mut initial
                } else {
                    &mut finals
                };
                if set.is_some() {
                    return Err(format!("duplicate '{first}' declaration"));
                }
                let ids: Vec<_> = words
                    .map(|w| crate::number(w).or_else(|_| parse()))
                    .collect::<Result<_, _>>()?;
                states.extend(&ids);
                *set = Some(ids);
                continue;
            }
            let from = crate::number(first).or_else(|_| parse())?;
            let (guard, to) = s[first.len()..].rsplit_once("->").ok_or_else(|| {
                format!("expected 'from guard -> to' on automaton line {}", line + 1)
            })?;
            let to = crate::number(to.trim()).or_else(|_| parse())?;
            states.extend([from, to]);
            edges.push((from, Guard::parse(guard)?, to));
        }
        let initial = initial.ok_or("missing 'initial' declaration")?;
        let finals = finals.ok_or("missing 'accept' declaration")?;
        let ids: BTreeMap<usize, usize> = states
            .into_iter()
            .enumerate()
            .map(|(i, q)| (q, i))
            .collect();
        Ok(Self {
            states: ids.len(),
            initial: initial.into_iter().map(|q| ids[&q]).collect(),
            edges: edges
                .into_iter()
                .map(|(p, guard, q)| Transition {
                    from: ids[&p],
                    to: ids[&q],
                    guard,
                    marked: finals.contains(&p) || finals.contains(&q),
                })
                .collect(),
        })
    }
}

// One tableau branch describes the current letter and the obligations for the next
// letter. A deferred until misses its generalized Büchi set on this transition.
#[derive(Default, Clone)]
struct Branch {
    pending: Vec<Ltl>,
    seen: BTreeSet<Ltl>,
    next: BTreeSet<Ltl>,
    literals: BTreeMap<usize, bool>,
    deferred: BTreeSet<Ltl>,
}
fn expand(obligations: &BTreeSet<Ltl>) -> Vec<Branch> {
    let mut work = vec![Branch {
        pending: obligations.iter().cloned().collect(),
        ..Default::default()
    }];
    let mut done = Vec::new();
    while let Some(mut b) = work.pop() {
        let Some(f) = b.pending.pop() else {
            done.push(b);
            continue;
        };
        if b.seen.insert(f.clone()) {
            match f {
                Ltl::Const(false) => continue,
                Ltl::Const(true) => {}
                Ltl::Lit(i, v) => {
                    if b.literals.insert(i, v).is_some_and(|x| x != v) {
                        continue;
                    }
                }
                Ltl::Next(x) => {
                    b.next.insert(*x);
                }
                Ltl::And(x, y) => {
                    b.pending.extend([*x, *y]);
                }
                Ltl::Or(x, y) => {
                    let mut alt = b.clone();
                    alt.pending.push(*y);
                    work.push(alt);
                    b.pending.push(*x);
                }
                Ltl::Until(ref x, ref y) => {
                    let mut later = b.clone();
                    later.pending.push(*x.clone());
                    later.next.insert(f.clone());
                    later.deferred.insert(f.clone());
                    work.push(later);
                    b.pending.push(*y.clone());
                }
                Ltl::Release(ref x, ref y) => {
                    b.pending.push(*y.clone());
                    let mut later = b.clone();
                    later.next.insert(f.clone());
                    work.push(later);
                    b.pending.push(*x.clone());
                }
            }
        }
        work.push(b);
    }
    done
}
pub(crate) fn translate(f: Ltl) -> Automaton {
    fn collect(f: &Ltl, until: &mut BTreeSet<Ltl>) {
        match f {
            Ltl::Next(x) => collect(x, until),
            Ltl::And(x, y) | Ltl::Or(x, y) | Ltl::Release(x, y) | Ltl::Until(x, y) => {
                if matches!(f, Ltl::Until(..)) {
                    until.insert(f.clone());
                }
                collect(x, until);
                collect(y, until);
            }
            _ => {}
        }
    }
    let mut sets = BTreeSet::new();
    collect(&f, &mut sets);
    let sets: Vec<_> = sets.into_iter().collect();
    let initial = (BTreeSet::from([f]), 0usize);
    let mut queue = vec![initial.clone()];
    let mut ids = BTreeMap::from([(initial, 0)]);
    let mut edges = Vec::new();
    let mut at = 0;
    while at < queue.len() {
        let (obligations, phase) = &queue[at];
        let phase = *phase;
        for b in expand(obligations) {
            let hit = sets.is_empty() || !b.deferred.contains(&sets[phase]);
            let marked = hit && (sets.is_empty() || phase + 1 == sets.len());
            let after = if hit && !sets.is_empty() {
                (phase + 1) % sets.len()
            } else {
                phase
            };
            let target = (b.next, after);
            let to = *ids.entry(target.clone()).or_insert_with(|| {
                let id = queue.len();
                queue.push(target);
                id
            });
            edges.push(Transition {
                from: at,
                to,
                guard: Guard::Literals(b.literals.into_iter().collect()),
                marked,
            });
        }
        at += 1;
    }
    Automaton {
        states: queue.len(),
        initial: vec![0],
        edges,
    }
}
