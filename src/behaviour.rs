//! Eliminate private vertices while retaining precisely the observable path behaviours.
//! Each alternative denotes a single word profile: unioning their NBA runs would
//! lose the distinction between "some word" and "every word".
use crate::{automaton::Automaton, grammar::Colors};
use alloc::{
    collections::{BTreeMap, BTreeSet},
    vec::Vec,
};

type Id = usize;
type Profiles = BTreeSet<Id>;
type Accepting = Vec<bool>;
type Tails = BTreeSet<Accepting>;

pub(crate) struct Algebra<'a> {
    pub machine: &'a Automaton,
    // Each byte is a set of two flags: an unmarked run (1), a marked run (2).
    matrices: Vec<Vec<u8>>,
    ids: BTreeMap<Vec<u8>, Id>,
    products: BTreeMap<(Id, Id), Id>,
    omega: BTreeMap<Id, Accepting>,
}
impl<'a> Algebra<'a> {
    pub fn new(machine: &'a Automaton) -> Self {
        let n = machine.states;
        let mut unit = vec![0; n * n];
        for i in 0..n {
            unit[i * n + i] = 1
        }
        Self {
            machine,
            matrices: vec![unit.clone()],
            ids: [(unit, 0)].into(),
            products: BTreeMap::new(),
            omega: BTreeMap::new(),
        }
    }
    fn intern(&mut self, m: Vec<u8>) -> Id {
        if let Some(id) = self.ids.get(&m) {
            return *id;
        }
        let id = self.matrices.len();
        self.ids.insert(m.clone(), id);
        self.matrices.push(m);
        id
    }
    pub fn letter(&mut self, colors: &Colors) -> Id {
        let n = self.machine.states;
        let mut m = vec![0; n * n];
        for e in &self.machine.edges {
            if e.guard.matches(colors) {
                m[e.from * n + e.to] |= if e.marked { 2 } else { 1 };
            }
        }
        self.intern(m)
    }
    fn product(&mut self, a: Id, b: Id) -> Id {
        if a == 0 {
            return b;
        }
        if b == 0 {
            return a;
        }
        if let Some(&id) = self.products.get(&(a, b)) {
            return id;
        }
        let n = self.machine.states;
        let left = &self.matrices[a];
        let right = &self.matrices[b];
        let mut out = vec![0; n * n];
        for i in 0..n {
            for k in 0..n {
                let l = left[i * n + k];
                if l == 0 {
                    continue;
                }
                for j in 0..n {
                    let r = right[k * n + j];
                    if r == 0 {
                        continue;
                    }
                    out[i * n + j] |= (l & r & 1) | ((l | r) & 2);
                }
            }
        }
        let id = self.intern(out);
        self.products.insert((a, b), id);
        id
    }
    fn join(&mut self, a: &Profiles, b: &Profiles) -> Profiles {
        let mut out = Profiles::new();
        for &i in a {
            for &j in b {
                out.insert(self.product(i, j));
            }
        }
        out
    }
    fn pre(&self, id: Id, tail: &[bool]) -> Accepting {
        let n = self.machine.states;
        (0..n)
            .map(|i| (0..n).any(|j| self.matrices[id][i * n + j] != 0 && tail[j]))
            .collect()
    }
    // States from which infinitely many repetitions of this block admit an accepting run.
    fn repeat(&mut self, id: Id) -> Accepting {
        if let Some(result) = self.omega.get(&id) {
            return result.clone();
        }
        let m = &self.matrices[id];
        let n = self.machine.states;
        let mut reach: Vec<_> = m.iter().map(|x| *x != 0).collect();
        for i in 0..n {
            reach[i * n + i] = true
        }
        for k in 0..n {
            for i in 0..n {
                if reach[i * n + k] {
                    for j in 0..n {
                        reach[i * n + j] |= reach[k * n + j];
                    }
                }
            }
        }
        let good: Vec<_> = (0..n)
            .filter(|&i| (0..n).any(|j| m[i * n + j] & 2 != 0 && reach[j * n + i]))
            .collect();
        let result: Vec<_> = (0..n)
            .map(|i| good.iter().any(|j| reach[i * n + j]))
            .collect();
        self.omega.insert(id, result.clone());
        result
    }
    fn plus(&mut self, generators: &Profiles) -> Profiles {
        let mut closure = generators.clone();
        let mut queue: Vec<_> = generators.iter().copied().collect();
        while let Some(a) = queue.pop() {
            for &b in generators {
                let c = self.product(a, b);
                if closure.insert(c) {
                    queue.push(c)
                }
            }
        }
        closure
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Default)]
pub(crate) struct Summary {
    // Ports can coincide in a context. The numbering is canonical in first-port order.
    pub ports: Vec<usize>,
    pub letters: Vec<Option<Id>>,
    // Positive-length paths, with both endpoint letters excluded.
    finite: BTreeMap<(usize, usize), Profiles>,
    // Infinite continuations with the starting vertex's letter excluded.
    infinite: BTreeMap<usize, Tails>,
}
#[derive(Clone, Default)]
pub(crate) struct Graph {
    pub letters: Vec<Option<Id>>,
    finite: BTreeMap<(usize, usize), Profiles>,
    infinite: BTreeMap<usize, Tails>,
}
impl Graph {
    pub fn edge(&mut self, i: usize, j: usize) {
        self.finite.entry((i, j)).or_default().insert(0);
    }
    pub fn attach(&mut self, s: &Summary, vertices: &[usize]) {
        for (&(i, j), words) in &s.finite {
            self.finite
                .entry((vertices[i], vertices[j]))
                .or_default()
                .extend(words);
        }
        for (&i, tails) in &s.infinite {
            self.infinite
                .entry(vertices[i])
                .or_default()
                .extend(tails.iter().cloned());
        }
    }
    fn eliminate(&mut self, v: usize, a: &mut Algebra) {
        let letter = self.letters[v].expect("only concrete vertices can be hidden");
        let read: Profiles = [letter].into();
        let raw_loops = self.finite.remove(&(v, v)).unwrap_or_default();
        let loops = a.join(&read, &raw_loops);
        let plus = a.plus(&loops);
        let mut star = plus.clone();
        star.insert(0);
        // Every infinite sequence of loop blocks has a prefix followed by infinitely
        // many factors of the same idempotent profile (finite-semigroup Ramsey theorem).
        // Conversely every prefix and every nonempty periodic block here is realizable.
        let mut infinite = Tails::new();
        for id in plus {
            infinite.insert(a.repeat(id));
        }
        for tail in self.infinite.remove(&v).unwrap_or_default() {
            infinite.insert(a.pre(letter, &tail));
        }
        let mut tails = Tails::new();
        for &p in &star {
            for mask in &infinite {
                tails.insert(a.pre(p, mask));
            }
        }
        let before_exit = a.join(&star, &read);
        let mut incoming = Vec::new();
        let mut outgoing = Vec::new();
        self.finite.retain(|&(i, j), profiles| {
            if i == v {
                outgoing.push((j, core::mem::take(profiles)));
                false
            } else if j == v {
                incoming.push((i, core::mem::take(profiles)));
                false
            } else {
                true
            }
        });
        for (i, entry) in incoming {
            if !tails.is_empty() {
                let result = self.infinite.entry(i).or_default();
                for &p in &entry {
                    for mask in &tails {
                        result.insert(a.pre(p, mask));
                    }
                }
            }
            let prefix = a.join(&entry, &before_exit);
            for (j, exit) in &outgoing {
                self.finite
                    .entry((i, *j))
                    .or_default()
                    .extend(a.join(&prefix, exit));
            }
        }
    }
    pub fn project(mut self, keep: &[usize], a: &mut Algebra) -> Summary {
        let mut ids = BTreeMap::new();
        let mut letters = Vec::new();
        let mut ports = Vec::new();
        for &v in keep {
            let id = *ids.entry(v).or_insert_with(|| {
                letters.push(self.letters[v]);
                letters.len() - 1
            });
            ports.push(id);
        }
        for v in 0..self.letters.len() {
            if !ids.contains_key(&v) {
                self.eliminate(v, a);
            }
        }
        Summary {
            ports,
            letters,
            finite: self
                .finite
                .into_iter()
                .map(|((i, j), v)| ((ids[&i], ids[&j]), v))
                .collect(),
            infinite: self
                .infinite
                .into_iter()
                .map(|(i, v)| (ids[&i], v))
                .collect(),
        }
    }
    /// Give each queried vertex a private source with a single edge to it.
    /// Sources have no incoming paths, so they can share the same elimination
    /// without adding paths between queries. Their tails include the first letter.
    pub fn verdicts(mut self, vertices: &[usize], universal: bool, a: &mut Algebra) -> Vec<bool> {
        let first_source = self.letters.len();
        for &v in vertices {
            let source = self.letters.len();
            self.letters.push(None);
            self.edge(source, v);
        }
        for v in 0..first_source {
            self.eliminate(v, a);
        }
        (first_source..self.letters.len())
            .map(|source| {
                let mut words = self.infinite.get(&source).into_iter().flatten();
                let accepted = |mask: &Accepting| a.machine.initial.iter().any(|&q| mask[q]);
                if universal {
                    words.all(accepted)
                } else {
                    words.any(accepted)
                }
            })
            .collect()
    }
}
