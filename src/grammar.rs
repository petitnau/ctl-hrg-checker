use alloc::{
    collections::{BTreeMap, BTreeSet},
    string::{String, ToString},
    vec::Vec,
};
use core::fmt::Write;

pub type Colors = BTreeSet<usize>;
#[derive(Clone, Debug)]
pub struct Hole {
    pub id: usize,
    pub symbol: usize,
    pub ports: Vec<usize>,
}
#[derive(Clone, Debug)]
pub struct Rule {
    pub symbol: usize,
    pub origin: usize,
    pub arity: usize,
    // Local indices 0..arity are external. Concrete vertices follow in input ID order.
    pub vertices: Vec<(usize, Colors)>,
    pub edges: Vec<(usize, usize)>,
    pub holes: Vec<Hole>,
}
#[derive(Clone, Default, Debug)]
pub struct Grammar {
    pub starts: Vec<usize>,
    pub rules: Vec<Rule>,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Node {
    Port(usize),
    Vertex(usize),
    Hole(usize),
}
struct Scanner<'a> {
    tail: &'a str,
}
impl Scanner<'_> {
    fn eat(&mut self, s: &str) -> bool {
        self.tail = self.tail.trim_start();
        if let Some(rest) = self.tail.strip_prefix(s) {
            self.tail = rest;
            true
        } else {
            false
        }
    }
    fn want(&mut self, s: &str) -> Result<(), String> {
        if self.eat(s) {
            Ok(())
        } else {
            Err(format!("expected '{s}' near '{}'", self.tail))
        }
    }
    fn nat(&mut self) -> Result<usize, String> {
        self.tail = self.tail.trim_start();
        let n = self.tail.bytes().take_while(u8::is_ascii_digit).count();
        let (s, rest) = self.tail.split_at(n);
        self.tail = rest;
        crate::number(s).map_err(|_| format!("expected a nonnegative integer near '{s}{rest}'"))
    }
}
#[derive(Default)]
struct Body {
    ports: BTreeSet<usize>,
    vertices: BTreeMap<usize, Colors>,
    holes: BTreeMap<usize, (usize, BTreeMap<usize, Node>)>,
    edges: BTreeSet<(Node, Node)>,
}
impl Body {
    fn node(&mut self, s: &mut Scanner) -> Result<Node, String> {
        if s.eat("{") {
            let i = s.nat()?;
            s.want("}")?;
            self.ports.insert(i);
            return Ok(Node::Port(i));
        }
        if s.eat("[") {
            let i = s.nat()?;
            s.want(":")?;
            let symbol = s.nat()?;
            s.want("]")?;
            if self
                .holes
                .entry(i)
                .or_insert_with(|| (symbol, BTreeMap::new()))
                .0
                != symbol
            {
                return Err(format!("conflicting labels for hyperedge {i}"));
            }
            return Ok(Node::Hole(i));
        }
        s.want("(")?;
        let i = s.nat()?;
        s.want(":")?;
        let mut colors = Colors::new();
        if !s.eat(")") {
            loop {
                colors.insert(s.nat()?);
                if !s.eat(",") {
                    break;
                }
            }
            s.want(")")?;
        }
        if self
            .vertices
            .insert(i, colors.clone())
            .is_some_and(|old| old != colors)
        {
            return Err(format!("conflicting colors for vertex {i}"));
        }
        Ok(Node::Vertex(i))
    }
    fn parse(symbol: usize, origin: usize, src: &str) -> Result<Rule, String> {
        let mut b = Self::default();
        let mut s = Scanner { tail: src.trim() };
        if !s.tail.is_empty() {
            let mut left = b.node(&mut s)?;
            while !s.tail.trim().is_empty() {
                if s.eat(";") {
                    left = b.node(&mut s)?;
                    continue;
                }
                let forward = s.eat("-->");
                let backward = !forward && s.eat("<--");
                let both = !forward && !backward && s.eat("<->");
                if forward || backward || both {
                    let right = b.node(&mut s)?;
                    if matches!(left, Node::Hole(_)) || matches!(right, Node::Hole(_)) {
                        return Err("an ordinary arrow must join two vertices".into());
                    }
                    if forward || both {
                        b.edges.insert((left, right));
                    }
                    if backward || both {
                        b.edges.insert((right, left));
                    }
                    left = right;
                } else {
                    s.want("-")?;
                    let port = s.nat()?;
                    s.want("-")?;
                    let right = b.node(&mut s)?;
                    let (id, node) = match (left, right) {
                        (Node::Hole(_), Node::Hole(_)) => {
                            return Err("cannot attach two hyperedges".into())
                        }
                        (Node::Hole(id), n) | (n, Node::Hole(id)) => (id, n),
                        _ => return Err("attachment needs a hyperedge".into()),
                    };
                    if b.holes
                        .get_mut(&id)
                        .unwrap()
                        .1
                        .insert(port, node)
                        .is_some_and(|n| n != node)
                    {
                        return Err(format!(
                            "conflicting attachments at port {port} of hyperedge {id}"
                        ));
                    }
                    left = right;
                }
            }
        }
        let arity = b.ports.len();
        if !b.ports.iter().copied().eq(0..arity) {
            return Err("external ports must be numbered from zero without gaps".into());
        }
        let vertices: Vec<_> = b.vertices.into_iter().collect();
        let index = |n: Node| match n {
            Node::Port(p) => p,
            Node::Vertex(id) => arity + vertices.binary_search_by_key(&id, |v| v.0).unwrap(),
            Node::Hole(_) => unreachable!(),
        };
        let edges = b
            .edges
            .into_iter()
            .map(|(i, j)| (index(i), index(j)))
            .collect();
        let mut holes = Vec::new();
        for (id, (symbol, at)) in b.holes {
            if !at.keys().copied().eq(0..at.len()) {
                return Err(format!("missing attachment on hyperedge {id}"));
            }
            holes.push(Hole {
                id,
                symbol,
                ports: at.into_values().map(index).collect(),
            });
        }
        Ok(Rule {
            symbol,
            arity,
            origin,
            edges,
            holes,
            vertices,
        })
    }
}

impl Grammar {
    pub fn parse(src: &str) -> Result<Self, String> {
        let mut rules = Vec::new();
        let mut starts = None;
        let mut ranks = BTreeMap::new();
        for (i, line) in src.lines().enumerate() {
            let line = line.split('#').next().unwrap().trim();
            if line.is_empty() {
                continue;
            }
            let parsed = (|| {
                if line.split_whitespace().next() == Some("start") {
                    if starts.is_some() {
                        return Err("duplicate start declaration".into());
                    }
                    starts = Some(
                        line.split_whitespace()
                            .skip(1)
                            .map(|s| {
                                crate::number(s).map_err(|_| "invalid start symbol".to_string())
                            })
                            .collect::<Result<Vec<_>, _>>()?,
                    );
                    return Ok(());
                }
                let (lhs, rhs) = line
                    .split_once(':')
                    .ok_or("expected 'nonterminal : body'")?;
                let lhs = crate::number(lhs.trim()).map_err(|_| "invalid nonterminal")?;
                let rule = Body::parse(lhs, rules.len(), rhs)?;
                for (a, k) in core::iter::once((lhs, rule.arity))
                    .chain(rule.holes.iter().map(|h| (h.symbol, h.ports.len())))
                {
                    if ranks.insert(a, k).is_some_and(|previous| previous != k) {
                        return Err(format!("inconsistent arity for nonterminal {a}"));
                    }
                }
                rules.push(rule);
                Ok(())
            })();
            parsed.map_err(|e: String| format!("grammar line {}: {e}", i + 1))?;
        }
        let mut starts = starts.unwrap_or_else(|| vec![0]);
        starts.sort_unstable();
        starts.dedup();
        if starts.iter().any(|a| ranks.get(a).is_some_and(|k| *k != 0)) {
            return Err("start symbols must have arity zero".into());
        }
        Ok(Self { starts, rules })
    }
    pub fn to_hrg(&self) -> String {
        let mut text = String::from("start");
        for a in &self.starts {
            write!(text, " {a}").unwrap();
        }
        text.push('\n');
        for r in &self.rules {
            let node = |v: usize| {
                if v < r.arity {
                    return format!("{{{v}}}");
                }
                let (id, cs) = &r.vertices[v - r.arity];
                format!(
                    "({id}:{})",
                    cs.iter()
                        .map(usize::to_string)
                        .collect::<Vec<_>>()
                        .join(",")
                )
            };
            let mut parts: Vec<_> = r
                .edges
                .iter()
                .map(|&(a, b)| format!("{} --> {}", node(a), node(b)))
                .collect();
            let mut used: BTreeSet<_> = r.edges.iter().flat_map(|&(a, b)| [a, b]).collect();
            for h in &r.holes {
                let label = format!("[{}:{}]", h.id, h.symbol);
                if h.ports.is_empty() {
                    parts.push(label.clone());
                }
                for (p, v) in h.ports.iter().enumerate() {
                    parts.push(format!("{label} -{p}- {}", node(*v)));
                    used.insert(*v);
                }
            }
            for v in 0..r.arity + r.vertices.len() {
                if !used.contains(&v) {
                    parts.push(node(v));
                }
            }
            writeln!(text, "{} : {}", r.symbol, parts.join("; ")).unwrap();
        }
        text
    }
}
