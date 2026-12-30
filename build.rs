fn main() {
    println!("cargo:rerun-if-changed=cpp/music.cpp");
    cc::Build::new()
        .cpp(true)
        .std("c++17")
        .file("cpp/music.cpp")
        .flag_if_supported("-fno-exceptions")
        .flag_if_supported("-fno-rtti")
        // Nothing from the standard library is used, so there is none to link or ship.
        .cpp_link_stdlib(None)
        .compile("music");
    tauri_build::build()
}
