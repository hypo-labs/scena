use std::{env, fs, path::Path};

fn main() {
    let dist = fs::canonicalize("web/dist").expect("run npm --prefix web run build first");
    println!("cargo:rerun-if-changed=web/dist");
    let mut entries = String::from("match path.as_str() {\n");
    for entry in fs::read_dir(dist.join("assets")).unwrap() {
        let file = entry.unwrap().path();
        let name = file.file_name().unwrap().to_str().unwrap();
        let mime = match file.extension().and_then(|e| e.to_str()) {
            Some("js") => "text/javascript",
            Some("css") => "text/css",
            Some("svg") => "image/svg+xml",
            Some("png") => "image/png",
            Some("webmanifest") => "application/manifest+json",
            Some("woff2") => "font/woff2",
            _ => panic!("unknown shell asset type: {name}"),
        };
        entries.push_str(&format!(
            "{name:?} => Some(({mime:?}, include_bytes!({file:?}).as_slice())),\n"
        ));
    }
    entries.push_str("_ => None }");
    fs::write(
        Path::new(&env::var_os("OUT_DIR").unwrap()).join("assets.rs"),
        entries,
    )
    .unwrap();
}
