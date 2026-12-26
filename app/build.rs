//! Tells the app which versions it was built from, for Settings to show.

use std::process::Command;

fn main() {
    println!("cargo:rerun-if-changed=Cargo.lock");
    println!("cargo:rerun-if-changed=../.git/HEAD");
    let lock = std::fs::read_to_string("Cargo.lock").unwrap_or_default();
    // The version of a package, as the lock file names what was really built.
    let version = |name: &str| {
        let named = format!("name = \"{name}\"\nversion = \"");
        let rest = lock.split_once(&named)?.1;
        Some(rest.split_once('"')?.0.to_string())
    };
    for (key, name) in [("KOI_VERSION", "yokai"), ("GPUI_VERSION", "gpui")] {
        let found = version(name).unwrap_or_else(|| "unknown".into());
        println!("cargo:rustc-env={key}={found}");
    }
    let commit = Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .filter(|said| said.status.success())
        .map(|said| String::from_utf8_lossy(&said.stdout).trim().to_string())
        .unwrap_or_default();
    println!("cargo:rustc-env=SCENA_APP_COMMIT={commit}");
}
