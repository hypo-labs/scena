pub mod ribbon;

use clap::builder::{Styles, styling::AnsiColor};
use std::{
    env,
    fmt::Display,
    io::{self, IsTerminal},
};

#[derive(Clone, Copy)]
pub struct Terminal {
    interactive: bool,
    color: bool,
    indexed_color: bool,
}

impl Terminal {
    pub fn stdout() -> Self {
        Self::new(io::stdout().is_terminal())
    }

    pub fn stderr() -> Self {
        Self::new(io::stderr().is_terminal())
    }

    fn new(is_tty: bool) -> Self {
        let term = env::var("TERM").unwrap_or_default();
        let interactive = is_tty && !term.is_empty() && term != "dumb";
        let color = interactive && env::var_os("NO_COLOR").is_none_or(|value| value.is_empty());
        let indexed_color = color
            && (term.contains("256color")
                || env::var_os("COLORTERM")
                    .is_some_and(|value| value == "truecolor" || value == "24bit"));
        Self {
            interactive,
            color,
            indexed_color,
        }
    }

    pub fn interactive(self) -> bool {
        self.interactive
    }

    pub fn color(self) -> bool {
        self.color
    }

    pub(super) fn style(self, code: &str, value: &str) -> String {
        if self.color {
            format!("\x1b[{code}m{value}\x1b[0m")
        } else {
            value.to_owned()
        }
    }

    fn accent(self, value: &str) -> String {
        self.style(if self.indexed_color { "38;5;173" } else { "33" }, value)
    }

    pub fn heading(self, text: &str) -> String {
        format!(
            "  {} {}",
            self.accent("╭─"),
            self.style("1", &visible(text))
        )
    }

    pub fn stage(self, text: &str) -> String {
        format!(
            "  {} {}",
            self.accent("├─"),
            self.style("1", &visible(text))
        )
    }

    pub fn field(self, label: &str, value: impl Display) -> String {
        let label = self.style("2", &format!("{label:<11}"));
        self.line(&format!("{label} {}", visible(&value.to_string())))
    }

    pub fn detail(self, text: &str) -> String {
        self.line(&visible(text))
    }

    fn line(self, text: &str) -> String {
        format!("  {}  {text}", self.accent("│"))
    }

    pub fn close(self) -> String {
        format!("  {}", self.accent("╰─"))
    }

    pub fn card(self, title: &str, fields: &[(&str, &dyn Display)]) -> String {
        let mut output = self.heading(title);
        for &(label, value) in fields {
            output.push('\n');
            output.push_str(&self.field(label, value));
        }
        output.push('\n');
        output.push_str(&self.close());
        output
    }

    pub fn notice(self, text: &str) -> String {
        format!("  {}  {}", self.style("32", "✓"), visible(text))
    }

    pub fn warning(self, text: &str) -> String {
        format!(
            "  {}  {} {}",
            self.accent("│"),
            self.style("33", "!"),
            visible(text)
        )
    }

    pub fn report_error(self, error: &anyhow::Error) {
        if !self.interactive {
            eprintln!("Error: {error:?}");
            return;
        }
        eprintln!(
            "  {} {}",
            self.accent("╭─"),
            self.style("1;31", "Scena error")
        );
        for (index, cause) in error.chain().enumerate() {
            for line in cause.to_string().lines() {
                eprintln!(
                    "{}",
                    if index == 0 {
                        self.detail(line)
                    } else {
                        self.field("Caused by", line)
                    }
                );
            }
        }
        eprintln!("{}", self.close());
    }

    pub fn help_banner(self) -> String {
        ribbon::COMPACT
            .iter()
            .enumerate()
            .map(|(index, line)| {
                let title = if index == 1 {
                    format!(
                        "    {}",
                        self.style("1", concat!("Scena  v", env!("CARGO_PKG_VERSION")))
                    )
                } else {
                    String::new()
                };
                format!("  {}{title}\n", self.accent(&format!("{line:10}")))
            })
            .collect()
    }

    fn ribbon_color(self, light: u8) -> &'static str {
        match (self.color, self.indexed_color) {
            (false, _) => "",
            (true, false) => [
                "\x1b[36m",
                "\x1b[36m",
                "\x1b[36m",
                "\x1b[1;36m",
                "\x1b[1;37m",
            ][light as usize],
            (true, true) => [
                "\x1b[38;5;24m",
                "\x1b[38;5;31m",
                "\x1b[38;5;117m",
                "\x1b[38;5;153m",
                "\x1b[38;5;195m",
            ][light as usize],
        }
    }
}

pub fn help_styles() -> Styles {
    Styles::styled()
        .header(AnsiColor::Yellow.on_default().bold())
        .usage(AnsiColor::Yellow.on_default().bold())
        .literal(AnsiColor::Yellow.on_default().bold())
}

pub fn visible(text: &str) -> String {
    let mut visible = String::with_capacity(text.len());
    for ch in text.chars() {
        if ch.is_control() {
            visible.extend(ch.escape_default());
        } else {
            visible.push(ch);
        }
    }
    visible
}
