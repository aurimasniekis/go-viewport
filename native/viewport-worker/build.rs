//! Tells the worker which IronRDP it holds, from the lock file.

fn main() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    let lock = std::fs::read_to_string("Cargo.lock").unwrap_or_default();
    let version = lock
        .split("[[package]]")
        .find(|p| p.contains("name = \"ironrdp-client\""))
        .map(|p| {
            let field = |name: &str| {
                p.lines().find_map(|l| l.strip_prefix(&format!("{name} = \""))).unwrap_or("").trim_end_matches('"')
            };
            let commit = field("source").split_once('#').map(|(_, c)| &c[..c.len().min(12)]).unwrap_or("");
            format!("{}+{commit}", field("version"))
        })
        .unwrap_or_else(|| "unknown".into());
    println!("cargo:rustc-env=IRONRDP_VERSION={version}");
}
