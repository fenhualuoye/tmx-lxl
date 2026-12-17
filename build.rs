fn main() {
    // MinGW supports direct linking to a PE DLL. The library's export table
    // identifies winsqlite3.dll as the real provider, not the link-time alias.
    if std::env::var("TARGET").unwrap() == "x86_64-pc-windows-gnu" {
        let dir=std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
        let dll=std::path::PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32/winsqlite3.dll");
        std::fs::copy(&dll,dir.join("sqlite3.dll")).expect("Windows SQLite runtime");
        println!("cargo:rustc-link-search=native={}",dir.display());
        println!("cargo:rerun-if-changed={}",dll.display());
    }
    println!("cargo:rerun-if-changed=build.rs");
}
