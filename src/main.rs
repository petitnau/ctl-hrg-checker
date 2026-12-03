use hrg_check::{check, diagram::Diagram, grammar::Grammar};
use std::{env, fs, process::ExitCode};

fn run() -> Result<(), String> {
    let args: Vec<_> = env::args().skip(1).collect();
    let usage = "Usage: hrg-check GRAMMAR.hrg 'AG EF c2'\n       hrg-check GRAMMAR.hrg --property QUERY_FILE\n       hrg-check --dot PRODUCTION GRAMMAR.hrg [FORMULA | --property QUERY_FILE]";
    if matches!(args.as_slice(),[flag] if flag=="--help" || flag=="-h") {
        println!("{usage}");
        return Ok(());
    }
    let (production, args) = match args.as_slice() {
        [flag, n, rest @ ..] if flag == "--dot" => {
            let index = n
                .parse::<usize>()
                .ok()
                .and_then(|i| i.checked_sub(1))
                .ok_or("Production numbers start at 1")?;
            (Some(index), rest)
        }
        args => (None, args),
    };
    let read = |p: &str| fs::read_to_string(p).map_err(|e| format!("{p}: {e}"));
    let (path, query) = match args {
        [path] if production.is_some() => (path, None),
        [path, query] => (path, Some(query.clone())),
        [path, flag, file] if flag == "--property" => (path, Some(read(file)?)),
        _ => return Err(usage.into()),
    };
    let src = read(path)?;
    let result = query.map(|q| check(&src, &q)).transpose()?;
    if let Some(index) = production {
        let (grammar, color) = match result {
            Some(r) => (r.grammar, Some(r.color)),
            None => (Grammar::parse(&src)?, None),
        };
        print!("{}", Diagram::new(&grammar, index, &[])?.dot(color));
    } else if let Some(r) = result {
        print!("{}", r.text());
    }
    Ok(())
}
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
