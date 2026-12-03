//! The worker supplies two UTF-8 inputs and copies each result before returning.
use crate::{check_with, diagram::Diagram, grammar::Grammar, Checked};
use alloc::string::String;
use alloc::{boxed::Box, vec::Vec};
use core::arch::wasm32;

#[link(wasm_import_module = "worker")]
extern "C" {
    fn read_input(which: u32, dest: *mut u8, len: usize);
    fn stage(
        name: *const u8,
        name_len: usize,
        text: *const u8,
        text_len: usize,
        rules: usize,
        rows: *const u32,
        row_words: usize,
        color: usize,
        origins: *const u32,
    );
    fn catalog(symbols: *const u32, count: usize, starts: *const u32, start_count: usize);
    fn editor_rule(symbol: usize, arity: usize);
    fn editor_vertex(id: usize, colors: *const u32, count: usize);
    fn editor_edge(from: usize, to: usize);
    fn editor_hole(id: usize, symbol: usize, ports: *const usize, count: usize);
    fn drawing(dot: *const u8, len: usize, holes: *const u32, words: usize);
    fn error(text: *const u8, len: usize);
}
fn input(which: u32, n: usize) -> Result<String, &'static str> {
    let mut bytes = vec![0; n];
    // The worker writes exactly n bytes into this live buffer, synchronously.
    unsafe {
        read_input(which, bytes.as_mut_ptr(), n);
    }
    String::from_utf8(bytes).map_err(|_| "input is not UTF-8")
}
fn publish(s: &Checked) {
    let t = s.text();
    let origins: Vec<u32> = s
        .grammar
        .rules
        .iter()
        .map(|r| (r.origin + 1) as u32)
        .collect();
    let rows: alloc::vec::Vec<u32> = s
        .vertex_results()
        .into_iter()
        .flat_map(|((r, v), (yes, no))| [r as u32, v as u32, yes as u32 + 2 * no as u32])
        .collect();
    // Imported callbacks copy both borrowed strings before returning.
    unsafe {
        stage(
            s.property.as_ptr(),
            s.property.len(),
            t.as_ptr(),
            t.len(),
            s.grammar.rules.len(),
            rows.as_ptr(),
            rows.len(),
            s.color,
            origins.as_ptr(),
        );
    }
}
#[no_mangle]
pub extern "C" fn run(grammar_len: usize, query_len: usize) -> bool {
    let checked = (|| {
        let g = input(0, grammar_len)?;
        let q = input(1, query_len)?;
        check_with(&g, &q, publish)
    })();
    match checked {
        Ok(result) => {
            publish_catalog(&result.grammar);
            describe_rules(&result.grammar);
            true
        }
        Err(message) => {
            unsafe {
                error(message.as_ptr(), message.len());
            }
            false
        }
    }
}

fn publish_catalog(g: &Grammar) {
    let symbols: Vec<_> = g.rules.iter().map(|r| r.symbol as u32).collect();
    let starts: Vec<_> = g.starts.iter().map(|s| *s as u32).collect();
    unsafe {
        catalog(
            symbols.as_ptr(),
            symbols.len(),
            starts.as_ptr(),
            starts.len(),
        );
    }
}

// A diagram worker owns this handle for its lifetime. Parsed grammars stay
// resident across rule selections and expansion steps.
#[no_mangle]
pub extern "C" fn load_diagram(len: usize) -> *mut Grammar {
    let parsed = input(0, len)
        .map_err(String::from)
        .and_then(|s| Grammar::parse(&s));
    match parsed {
        Ok(g) => {
            publish_catalog(&g);
            Box::into_raw(Box::new(g))
        }
        Err(e) => {
            unsafe {
                error(e.as_ptr(), e.len());
            }
            core::ptr::null_mut()
        }
    }
}

// The editor uses the same parsed rule bodies and vertex indices as the checker.
#[no_mangle]
pub extern "C" fn describe_rules(g: &Grammar) {
    for rule in &g.rules {
        unsafe { editor_rule(rule.symbol, rule.arity) };
        for (id, colors) in &rule.vertices {
            let colors: Vec<u32> = colors.iter().map(|&c| c as u32).collect();
            unsafe { editor_vertex(*id, colors.as_ptr(), colors.len()) };
        }
        for &(from, to) in &rule.edges {
            unsafe { editor_edge(from, to) };
        }
        for hole in &rule.holes {
            unsafe { editor_hole(hole.id, hole.symbol, hole.ports.as_ptr(), hole.ports.len()) };
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn release_diagram(g: *mut Grammar) {
    if !g.is_null() {
        drop(Box::from_raw(g));
    }
}

#[no_mangle]
pub unsafe extern "C" fn draw(g: &Grammar, index: usize, count: usize, marked: bool, color: usize) {
    // The worker writes exactly count pairs (frontier ID, production index).
    let mut words = vec![0u32; count * 2];
    read_input(1, words.as_mut_ptr().cast(), words.len() * 4);
    let steps: Vec<_> = words
        .chunks_exact(2)
        .map(|p| (p[0] as usize, p[1] as usize))
        .collect();
    match Diagram::new(g, index, &steps) {
        Ok(d) => {
            let dot = d.dot(marked.then_some(color));
            let holes: Vec<u32> = d
                .holes
                .iter()
                .enumerate()
                .filter_map(|(i, h)| {
                    h.as_ref().map(|h| {
                        [
                            i as u32,
                            h.local as u32,
                            h.symbol as u32,
                            h.occurrence as u32,
                        ]
                    })
                })
                .flatten()
                .collect();
            drawing(dot.as_ptr(), dot.len(), holes.as_ptr(), holes.len());
        }
        Err(e) => error(e.as_ptr(), e.len()),
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    wasm32::unreachable()
}

mod heap {
    use core::{
        alloc::{GlobalAlloc, Layout},
        arch::wasm32,
        cell::UnsafeCell,
        ptr,
    };
    const PAGE: usize = 65536;
    struct Heap {
        next: usize,
        end: usize,
        free: [*mut u8; 32],
    }
    struct Local(UnsafeCell<Heap>);
    // Every worker owns one instance with unshared memory, no callbacks during allocation.
    #[cfg(target_feature = "atomics")]
    compile_error!("The worker allocator requires unshared Wasm memory.");
    unsafe impl Sync for Local {}
    #[global_allocator]
    static HEAP: Local = Local(UnsafeCell::new(Heap {
        next: 0,
        end: 0,
        free: [ptr::null_mut(); 32],
    }));

    fn block(layout: Layout) -> Option<usize> {
        layout
            .size()
            .max(layout.align())
            .max(size_of::<*mut u8>())
            .checked_next_power_of_two()
    }
    unsafe impl GlobalAlloc for Local {
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            let Some(size) = block(layout) else {
                return ptr::null_mut();
            };
            let h = &mut *self.0.get();
            let head = &mut h.free[size.trailing_zeros() as usize];
            if !head.is_null() {
                let result = *head;
                *head = result.cast::<*mut u8>().read();
                return result;
            }
            // Start above the module's data and stack; allocation owns all subsequent pages.
            if h.end == 0 {
                h.end = wasm32::memory_size::<0>() * PAGE;
                h.next = h.end;
            }
            // A recycled block must meet the alignment of *any* request in its class.
            let Some(start) = h.next.checked_add(size - 1).map(|s| s & !(size - 1)) else {
                return ptr::null_mut();
            };
            let Some(end) = start.checked_add(size) else {
                return ptr::null_mut();
            };
            if end > h.end {
                let pages = (end - h.end).div_ceil(PAGE);
                let Some(new_end) = pages.checked_mul(PAGE).and_then(|n| h.end.checked_add(n))
                else {
                    return ptr::null_mut();
                };
                if wasm32::memory_grow::<0>(pages) == usize::MAX {
                    return ptr::null_mut();
                }
                h.end = new_end;
            }
            h.next = end;
            start as *mut u8
        }
        unsafe fn dealloc(&self, p: *mut u8, layout: Layout) {
            let size = block(layout).unwrap();
            let head = &mut (*self.0.get()).free[size.trailing_zeros() as usize];
            p.cast::<*mut u8>().write(*head);
            *head = p;
        }
    }
}
