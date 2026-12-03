use alloc::{boxed::Box, string::String};
use core::fmt::{self, Display};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Unary {
    Not,
    All,
    Exists,
    X,
    F,
    G,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Binary {
    And,
    Or,
    Implies,
    Iff,
    Until,
    Release,
}
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Formula {
    Const(bool),
    Atom(usize),
    Unary(Unary, Box<Self>),
    Binary(Binary, Box<Self>, Box<Self>),
}
impl Formula {
    pub fn parse(input: &str) -> Result<Self, String> {
        let mut p = Parser { s: input };
        let formula = p.expr(0)?;
        if p.s.trim().is_empty() {
            Ok(formula)
        } else {
            Err(format!("unexpected formula text '{}'", p.s.trim()))
        }
    }
    pub fn atoms(&self, out: &mut crate::grammar::Colors) {
        match self {
            Self::Atom(i) => {
                out.insert(*i);
            }
            Self::Unary(_, x) => x.atoms(out),
            Self::Binary(_, x, y) => {
                x.atoms(out);
                y.atoms(out);
            }
            Self::Const(_) => {}
        }
    }
}
impl Display for Formula {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Const(b) => write!(f, "{b}"),
            Self::Atom(i) => write!(f, "c{i}"),
            Self::Unary(op, x) => write!(
                f,
                "{} {x}",
                match op {
                    Unary::Not => "!",
                    Unary::All => "A",
                    Unary::Exists => "E",
                    Unary::X => "X",
                    Unary::F => "F",
                    Unary::G => "G",
                }
            ),
            Self::Binary(op, x, y) => write!(
                f,
                "({x} {} {y})",
                match op {
                    Binary::And => "&",
                    Binary::Or => "|",
                    Binary::Implies => "->",
                    Binary::Iff => "<->",
                    Binary::Until => "U",
                    Binary::Release => "R",
                }
            ),
        }
    }
}
struct Parser<'a> {
    s: &'a str,
}
impl Parser<'_> {
    fn eat(&mut self, t: &str) -> bool {
        self.s = self.s.trim_start();
        if let Some(s) = self.s.strip_prefix(t) {
            self.s = s;
            true
        } else {
            false
        }
    }
    fn expr(&mut self, min: u8) -> Result<Formula, String> {
        let mut left = self.prefix()?;
        loop {
            self.s = self.s.trim_start();
            let op = [
                ("<-->", Binary::Iff, 1),
                ("<->", Binary::Iff, 1),
                ("-->", Binary::Implies, 2),
                ("->", Binary::Implies, 2),
                ("||", Binary::Or, 3),
                ("|", Binary::Or, 3),
                ("&&", Binary::And, 4),
                ("&", Binary::And, 4),
                ("U", Binary::Until, 5),
                ("R", Binary::Release, 5),
            ]
            .into_iter()
            .find(|(s, _, _)| self.s.starts_with(s));
            let Some((text, op, prec)) = op else { break };
            if prec < min {
                break;
            }
            self.eat(text);
            let right = self.expr(
                if matches!(op, Binary::Implies | Binary::Until | Binary::Release) {
                    prec
                } else {
                    prec + 1
                },
            )?;
            left = Formula::Binary(op, Box::new(left), Box::new(right));
        }
        Ok(left)
    }
    fn prefix(&mut self) -> Result<Formula, String> {
        if self.eat("(") {
            let x = self.expr(0)?;
            if !self.eat(")") {
                return Err("missing ')' in formula".into());
            }
            return Ok(x);
        }
        // Qualitative modalities used in the paper, on finite Markov chains.
        // A positive probability of staying in p forever requires reaching
        // a closed p-region along a finite prefix consisting entirely of p.
        if self.eat("G>0") {
            let p = self.prefix()?;
            let closed = Formula::Unary(
                Unary::All,
                Box::new(Formula::Unary(Unary::G, Box::new(p.clone()))),
            );
            let path = Formula::Binary(Binary::Until, Box::new(p), Box::new(closed));
            return Ok(Formula::Unary(Unary::Exists, Box::new(path)));
        }
        for (token, quantifier, step) in [
            ("X>0", Unary::Exists, Unary::X),
            ("X=1", Unary::All, Unary::X),
            ("F>0", Unary::Exists, Unary::F),
            ("G=1", Unary::All, Unary::G),
        ] {
            if self.eat(token) {
                let path = Formula::Unary(step, Box::new(self.prefix()?));
                return Ok(Formula::Unary(quantifier, Box::new(path)));
            }
        }
        for (s, op) in [
            ("!", Unary::Not),
            ("-", Unary::Not),
            ("A", Unary::All),
            ("E", Unary::Exists),
            ("X", Unary::X),
            ("F", Unary::F),
            ("<>", Unary::F),
            ("G", Unary::G),
            ("[]", Unary::G),
        ] {
            if self.eat(s) {
                return Ok(Formula::Unary(op, Box::new(self.prefix()?)));
            }
        }
        if self.eat("true") {
            return Ok(Formula::Const(true));
        }
        if self.eat("false") {
            return Ok(Formula::Const(false));
        }
        if self.eat("c") {
            let n = self.s.bytes().take_while(u8::is_ascii_digit).count();
            let (s, tail) = self.s.split_at(n);
            self.s = tail;
            return crate::number(s)
                .map(Formula::Atom)
                .map_err(|_| "expected a color number after 'c'".into());
        }
        Err(format!("expected a formula near '{}'", self.s))
    }
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Ltl {
    Const(bool),
    Lit(usize, bool),
    And(Box<Self>, Box<Self>),
    Or(Box<Self>, Box<Self>),
    Next(Box<Self>),
    Until(Box<Self>, Box<Self>),
    Release(Box<Self>, Box<Self>),
}
impl Ltl {
    pub fn neg(&self) -> Self {
        match self {
            Self::Const(b) => Self::Const(!b),
            Self::Lit(i, b) => Self::Lit(*i, !b),
            Self::Next(x) => Self::Next(x.neg().into()),
            Self::And(x, y) => Self::Or(x.neg().into(), y.neg().into()),
            Self::Or(x, y) => Self::And(x.neg().into(), y.neg().into()),
            Self::Until(x, y) => Self::Release(x.neg().into(), y.neg().into()),
            Self::Release(x, y) => Self::Until(x.neg().into(), y.neg().into()),
        }
    }
}
