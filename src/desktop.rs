//! Optional per-user launcher for the installed CLI.
use anyhow::{Context, Result};
use std::{
    env, fs,
    io::Write,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

pub(crate) fn install() -> Result<()> {
    let executable = env::current_exe()?;
    let path = install_for(&executable)?;
    println!("Scena shortcut installed at {}", path.display());
    Ok(())
}

fn home() -> Result<PathBuf> {
    env::var_os("HOME")
        .map(PathBuf::from)
        .context("HOME is not set")
}

fn prepare_file(path: &Path, data: &str, mode: u32) -> Result<tempfile::NamedTempFile> {
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().context("missing parent directory")?)?;
    file.write_all(data.as_bytes())?;
    file.as_file()
        .set_permissions(fs::Permissions::from_mode(mode))?;
    Ok(file)
}

fn write_file(path: &Path, data: &str, mode: u32) -> Result<()> {
    prepare_file(path, data, mode)?.persist(path)?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn install_for(executable: &Path) -> Result<PathBuf> {
    let executable = executable
        .to_str()
        .context("desktop shortcut requires a UTF-8 CLI path")?;
    anyhow::ensure!(
        !executable.chars().any(char::is_control),
        "invalid CLI path for a desktop shortcut"
    );
    // Desktop entries decode backslashes before parsing quoted Exec arguments.
    let escaped = executable
        .replace('\\', "\\\\\\\\")
        .replace('"', "\\\\\"")
        .replace('`', "\\\\`")
        .replace('$', "\\\\$")
        .replace('%', "%%");
    let data_dir = match env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
    {
        Some(path) => path,
        None => home()?.join(".local/share"),
    };
    let directory = data_dir.join("applications");
    fs::create_dir_all(&directory)?;
    let path = directory.join("scena.desktop");
    const MARKER: &str = "X-Scena-Launcher=true";
    if path.exists() {
        anyhow::ensure!(
            fs::read_to_string(&path)?
                .lines()
                .any(|line| line == MARKER),
            "refusing to replace an unrelated launcher at {}",
            path.display()
        );
    }
    let icons = data_dir.join("icons/hicolor/scalable/apps");
    fs::create_dir_all(&icons)?;
    const ICON: &str = "co.hypolabs.scena.home";
    let icon = icons.join(format!("{ICON}.svg"));
    match prepare_file(
        &icon,
        include_str!("../web/src/assets/scena-symbol-light.svg"),
        0o644,
    )?
    .persist_noclobber(&icon)
    {
        Ok(_) => {}
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error.into()),
    }
    let entry = format!(
        "[Desktop Entry]\nType=Application\nName=Scena\n{MARKER}\nIcon={ICON}\nExec=\"{escaped}\" home --local\nTerminal=false\nCategories=Graphics;\n"
    );
    write_file(&path, &entry, 0o644)?;
    Ok(path)
}

#[cfg(target_os = "macos")]
fn install_for(executable: &Path) -> Result<PathBuf> {
    let executable = executable
        .to_str()
        .context("desktop shortcut requires a UTF-8 CLI path")?;
    let path = home()?.join("Applications/Scena Home.app");
    let contents = path.join("Contents");
    let info = contents.join("Info.plist");
    let plist = r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>co.hypolabs.scena.home</string>
<key>CFBundleName</key><string>Scena</string>
<key>CFBundleExecutable</key><string>scena-home</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
</dict></plist>"#;
    if path.exists() {
        anyhow::ensure!(
            fs::read_to_string(&info).ok().as_deref() == Some(plist),
            "{} already exists",
            path.display()
        );
    }
    let scripts = contents.join("MacOS");
    fs::create_dir_all(&scripts)?;
    let escaped = executable.replace('\'', "'\\''");
    let script = format!("#!/bin/sh\nexec '{escaped}' home --local\n");
    write_file(&scripts.join("scena-home"), &script, 0o755)?;
    write_file(&info, plist, 0o644)?;
    Ok(path)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn install_for(_: &Path) -> Result<PathBuf> {
    anyhow::bail!("desktop shortcuts are supported on Linux and macOS")
}
