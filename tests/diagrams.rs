use hrg_check::{diagram::Diagram, grammar::Grammar};

#[test]
fn replacement_identifies_ports_and_keeps_each_concrete_occurrence_fresh() {
    let g = Grammar::parse(
        "0: (9:1) -0- [7:1] -1- (9:1); (9:1) -0- [8:1] -1- (9:1)\n1: {0} --> (9:2) --> {1}",
    )
    .unwrap();
    let d = Diagram::new(&g, 0, &[(0, 1), (1, 1)]).unwrap();
    let dot = d.dot(Some(2));
    assert_eq!(dot.matches("shape=circle").count(), 3);
    assert_eq!(dot.matches("peripheries=2").count(), 2);
    assert!(dot.contains("n0 -> n1 [dir=both]") && dot.contains("n0 -> n2 [dir=both]"));
    assert!(dot.contains("v9@1") && dot.contains("v9@2"));
    assert!(!dot.contains("shape=box"));
    assert!(Diagram::new(&g, 0, &[(0, 1), (0, 1)]).is_err());
}
#[test]
fn open_fragments_keep_external_ports_and_nullary_holes() {
    let g = Grammar::parse("0: (0:) -0- [0:1]\n1: {0} -0- [0:1]; [1:2]\n2: ").unwrap();
    let d = Diagram::new(&g, 1, &[(0, 1), (1, 2)]).unwrap();
    let dot = d.dot(None);
    assert_eq!(dot.matches("shape=diamond").count(), 1);
    assert_eq!(dot.matches("shape=box").count(), 2);
    assert!(dot.contains("h2 -> n0 [dir=none") && dot.contains("h1@1"));
    assert!(!dot.contains("peripheries=2"));
}
