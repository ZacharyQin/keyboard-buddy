fn main() {
    println!("cargo:rerun-if-changed=csrc/kb_swipe_ctc.c");
    println!("cargo:rerun-if-changed=csrc/kb_ptrie.c");
    cc::Build::new()
        .file("csrc/kb_swipe_ctc.c")
        .file("csrc/kb_ptrie.c")
        .flag("-std=c11")
        .flag("-O3")
        .flag("-mavx2")
        .flag("-mfma")
        .flag("-fno-math-errno")
        .flag("-fno-trapping-math")
        .flag("-Wno-unused-parameter")
        .compile("kb_swipe_native");
}
