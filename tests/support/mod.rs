use std::{env, ffi::OsStr, process::Command};

/// Let each fixture opt into credentials, storage and destinations explicitly.
/// Keep the test process environment intact for concurrent tests.
pub fn command(program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(program);
    for (name, _) in env::vars_os() {
        if name.as_encoded_bytes().starts_with(b"SCENA_") {
            command.env_remove(name);
        }
    }
    command
}
