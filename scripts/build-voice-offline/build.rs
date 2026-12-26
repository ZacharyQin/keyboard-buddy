fn main() {
    println!("cargo:rerun-if-changed=csrc/para_shim.c");
    println!("cargo:rerun-if-changed=csrc/c-api.h");
    cc::Build::new()
        .file("csrc/para_shim.c")
        .include("csrc")
        .opt_level(3)
        .flag_if_supported("-fPIC")
        .compile("para_shim");
    println!("cargo:rustc-link-lib=dl");
}
