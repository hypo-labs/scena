use super::recipes::Target as Platform;
use super::{Bundle, GOOGLE_ISSUER, Setup, check_destination, google_provider, hostname, private};
use anyhow::{Context, Result, ensure};
use ratatui::crossterm::{
    cursor::Show,
    event::{
        self, DisableBracketedPaste, EnableBracketedPaste, Event, KeyCode, KeyEvent, KeyEventKind,
        KeyModifiers,
    },
    execute,
    terminal::{EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode},
};
use ratatui::{
    Frame, Terminal,
    backend::CrosstermBackend,
    layout::{Constraint, Layout, Margin, Rect},
    style::{Color, Modifier, Style},
    text::{Line, Span},
    widgets::{Block, Borders, Paragraph, Wrap},
};
use std::{io, path::PathBuf};

const APP_PORT: u16 = 8787;
const PREVIEW_PORT: u16 = 8788;
const MIN_WIDTH: u16 = 38;
const MIN_HEIGHT: u16 = 16;
const DEFAULT_DIRECTORY: &str = "scena-hosted";

struct TerminalGuard;

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        let _ = execute!(
            io::stderr(),
            DisableBracketedPaste,
            LeaveAlternateScreen,
            Show
        );
        let _ = disable_raw_mode();
    }
}

pub(super) fn run(args: Setup) -> Result<Option<Bundle>> {
    terminal_loop(
        Wizard::new(args, private::interfaces)?,
        Wizard::draw,
        large_enough,
        |wizard, event| match event {
            Event::Key(key) => wizard.key(key),
            Event::Paste(value) => {
                wizard.paste(&value);
                None
            }
            _ => None,
        },
    )
}

pub(crate) fn choose(title: &str, choices: &[(&str, &str)]) -> Result<Option<usize>> {
    choose_with_details(title, &[], choices)
}

pub(crate) fn choose_with_details(
    title: &str,
    details: &[&str],
    choices: &[(&str, &str)],
) -> Result<Option<usize>> {
    ensure!(!choices.is_empty(), "setup needs at least one choice");
    terminal_loop(
        0,
        |selected, frame| {
            draw_prompt(frame, title, details, choices, *selected);
        },
        |area| details_fit(area, details),
        |selected, event| {
            let Event::Key(key) = event else { return None };
            if key.code == KeyCode::Enter && key.kind == KeyEventKind::Press {
                return Some(*selected);
            }
            *selected = next_choice(*selected, choices.len(), key.code);
            None
        },
    )
}

pub(crate) fn text(title: &str, hint: &str, default: &str) -> Result<Option<String>> {
    terminal_loop(
        Editor::new(default.to_owned()),
        |editor, frame| {
            let [heading, content, footer] = screen(frame.area());
            draw_heading(frame, heading, title.to_owned());
            let [help, input] =
                Layout::vertical([Constraint::Length(5), Constraint::Length(3)]).areas(content);
            frame.render_widget(Paragraph::new(hint).wrap(Wrap { trim: false }), help);
            editor.draw(frame, input, "Value");
            draw_footer(frame, footer, "Enter Select · Ctrl+U Clear");
        },
        large_enough,
        |editor, event| {
            match event {
                Event::Key(key)
                    if key.code == KeyCode::Enter && key.kind == KeyEventKind::Press =>
                {
                    return Some(editor.input.trim().to_owned());
                }
                Event::Key(key) => editor.edit(key),
                Event::Paste(value) => editor.insert(value.trim()),
                _ => {}
            }
            None
        },
    )
}

fn terminal_loop<S, T>(
    mut state: S,
    draw: impl Fn(&S, &mut Frame),
    fits: impl Fn(Rect) -> bool,
    handle: impl Fn(&mut S, Event) -> Option<T>,
) -> Result<Option<T>> {
    enable_raw_mode().context("opening interactive terminal")?;
    let _guard = TerminalGuard;
    execute!(io::stderr(), EnterAlternateScreen, EnableBracketedPaste)?;
    let mut terminal = Terminal::new(CrosstermBackend::new(io::stderr()))?;
    loop {
        let completed = terminal.draw(|frame| {
            if fits(frame.area()) {
                draw(&state, frame);
            } else {
                frame.render_widget(
                    Paragraph::new("Enlarge terminal to continue. Esc cancels.")
                        .wrap(Wrap { trim: true }),
                    frame.area(),
                );
            }
        })?;
        let event = event::read()?;
        if let Event::Key(key) = &event {
            if cancelled(*key) {
                return Ok(None);
            }
            if key.kind == KeyEventKind::Release {
                continue;
            }
        }
        if fits(completed.area)
            && let Some(result) = handle(&mut state, event)
        {
            return Ok(Some(result));
        }
    }
}

fn large_enough(area: Rect) -> bool {
    area.width >= MIN_WIDTH && area.height >= MIN_HEIGHT
}

fn draw_prompt(
    frame: &mut Frame,
    title: &str,
    details: &[&str],
    choices: &[(&str, &str)],
    selected: usize,
) {
    let [heading, content, footer] = screen(frame.area());
    draw_heading(frame, heading, title.to_owned());
    let [context, options] =
        Layout::vertical([Constraint::Length(details.len() as u16), Constraint::Min(0)])
            .areas(content);
    let lines: Vec<_> = details.iter().copied().map(Line::raw).collect();
    frame.render_widget(Paragraph::new(lines), context);
    draw_choices(frame, options, choices, selected);
    draw_footer(frame, footer, "↑↓ Choose · Enter Select");
}

// Publication details are part of consent. Never accept Enter on a clipped origin or UUID.
fn details_fit(area: Rect, details: &[&str]) -> bool {
    if !large_enough(area) {
        return false;
    }
    let [_, content, _] = screen(area);
    details.len() + 6 <= usize::from(content.height)
        && details
            .iter()
            .all(|line| Line::raw(*line).width() <= usize::from(content.width))
}

fn screen(area: Rect) -> [Rect; 3] {
    Layout::vertical([
        Constraint::Length(2),
        Constraint::Min(0),
        Constraint::Length(2),
    ])
    .areas(area.inner(Margin {
        horizontal: 1,
        vertical: 0,
    }))
}

fn draw_heading(frame: &mut Frame, area: Rect, title: String) {
    frame.render_widget(
        Paragraph::new(vec![
            Line::styled(
                "Scena / Setup",
                Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD),
            ),
            Line::raw(title),
        ]),
        area,
    );
}

fn draw_footer(frame: &mut Frame, area: Rect, hint: &str) {
    frame.render_widget(
        Paragraph::new(vec![Line::raw(hint), Line::raw("Esc Cancel")]),
        area,
    );
}

fn draw_choices(frame: &mut Frame, area: Rect, choices: &[(&str, &str)], selected: usize) {
    let mut lines = Vec::new();
    let visible = usize::from(area.height.saturating_sub(4).max(1));
    let first = (selected + 1).saturating_sub(visible);
    for (index, (label, detail)) in choices.iter().enumerate().skip(first) {
        let (marker, style) = if selected == index {
            (
                ">",
                Style::new().fg(Color::Cyan).add_modifier(Modifier::BOLD),
            )
        } else {
            (" ", Style::new())
        };
        lines.push(Line::styled(
            format!("{marker} {}. {label}", index + 1),
            style,
        ));
        if selected == index {
            lines.push(Line::raw(*detail));
        }
    }
    frame.render_widget(Paragraph::new(lines).wrap(Wrap { trim: true }), area);
}

fn next_choice(selected: usize, count: usize, key: KeyCode) -> usize {
    match key {
        KeyCode::Up | KeyCode::Left => selected.saturating_sub(1),
        KeyCode::Down | KeyCode::Right => (selected + 1).min(count - 1),
        KeyCode::Char(number @ '1'..='9') => {
            let index = number as usize - '1' as usize;
            if index < count { index } else { selected }
        }
        _ => selected,
    }
}

fn cancelled(key: KeyEvent) -> bool {
    key.kind != KeyEventKind::Release
        && (key.code == KeyCode::Esc
            || (key.code == KeyCode::Char('c') && key.modifiers.contains(KeyModifiers::CONTROL)))
}

#[derive(Clone, Copy, PartialEq)]
enum Step {
    Mode,
    Target,
    PrivateIp,
    AppPort,
    PreviewPort,
    App,
    Preview,
    Issuer,
    ClientId,
    Proxy,
    BindIp,
    FlyApp,
    Region,
    ProxyNetwork,
    Output,
    Action,
    SecretFile,
    Review,
}

impl Step {
    fn title(self) -> &'static str {
        match self {
            Self::Mode => "How will people reach Scena?",
            Self::Target => "Deployment platform",
            Self::PrivateIp => "Private IPv4 address",
            Self::AppPort => "App port",
            Self::PreviewPort => "Preview port",
            Self::App => "App hostname",
            Self::Preview => "Preview hostname",
            Self::Issuer => "Identity provider",
            Self::ClientId => "OIDC client ID",
            Self::Proxy => "HTTPS proxy",
            Self::BindIp => "Caddy bind IP",
            Self::FlyApp => "Fly app name",
            Self::Region => "Fly region",
            Self::ProxyNetwork => "Docker proxy network",
            Self::Output => "Deployment directory",
            Self::Action => "What should Scena do?",
            Self::SecretFile => "OIDC client secret file",
            Self::Review => "Review setup",
        }
    }

    fn choices(self) -> &'static [(&'static str, &'static str)] {
        match self {
            Self::Mode => &[
                (
                    "Private network",
                    "Use an IP address on a trusted network. Anyone who connects has full access.",
                ),
                (
                    "Authenticated",
                    "Use two HTTPS hostnames and sign in with Google or another OIDC provider.",
                ),
            ],
            Self::Target => &[
                ("Docker Compose", "Use Docker on this host."),
                (
                    "Portainer",
                    "Generate a stack for your existing HTTPS proxy.",
                ),
                ("Fly.io", "Generate configuration for Fly Machines."),
            ],
            Self::Proxy => &[
                ("Bundled Caddy", "Let Caddy handle HTTPS."),
                ("Existing proxy", "Use an HTTPS proxy you already run."),
            ],
            Self::Action => &[
                (
                    "Deploy with Docker Compose",
                    "Save the deployment files and start Scena on this host.",
                ),
                ("Generate files", "Save the deployment files for later."),
            ],
            _ => &[],
        }
    }
}

struct Wizard {
    original: Setup,
    args: Setup,
    mode_given: bool,
    private: bool,
    edit_private_details: bool,
    interfaces: Vec<private::Interface>,
    step: Step,
    choice: usize,
    editor: Editor,
    error: Option<String>,
    plan: Option<Bundle>,
    scroll: u16,
}

impl Wizard {
    fn new(
        mut args: Setup,
        interfaces: impl FnOnce() -> Result<Vec<private::Interface>>,
    ) -> Result<Self> {
        let private = args.private_ip.is_some()
            || args.app_port.is_some()
            || args.preview_port.is_some()
            || args.accept_full_access;
        let authenticated = args.app.is_some()
            || args.preview.is_some()
            || args.issuer.is_some()
            || args.client_id.is_some()
            || args.ca_file.is_some()
            || args.secret_file.is_some()
            || args.bind_ip.is_some()
            || args.external_proxy
            || matches!(
                args.recipe.target,
                Some(Platform::Portainer | Platform::Fly)
            )
            || args.recipe.fly_app.is_some()
            || args.recipe.region.is_some()
            || args.recipe.proxy_network.is_some();
        ensure!(
            !private || !authenticated,
            "private network flags cannot be combined with authenticated setup flags"
        );
        if args.recipe.target.is_none() {
            args.recipe.target = if args.recipe.fly_app.is_some() || args.recipe.region.is_some() {
                Some(Platform::Fly)
            } else if args.recipe.proxy_network.is_some() {
                Some(Platform::Portainer)
            } else if args.deploy
                || args.external_proxy
                || args.bind_ip.is_some()
                || args.secret_file.is_some()
            {
                Some(Platform::Compose)
            } else {
                None
            };
        }
        let mut wizard = Self {
            original: args.clone(),
            args,
            mode_given: private || authenticated,
            private: !authenticated,
            edit_private_details: false,
            interfaces: interfaces().unwrap_or_default(),
            step: Step::Mode,
            choice: 0,
            editor: Editor::new(String::new()),
            error: None,
            plan: None,
            scroll: 0,
        };
        wizard.start_mode();
        let first = wizard.steps()[0];
        wizard.open(first);
        Ok(wizard)
    }

    fn start_mode(&mut self) {
        if self.private {
            self.args.private_ip.get_or_insert(
                self.interfaces
                    .first()
                    .map_or(std::net::Ipv4Addr::LOCALHOST, |item| item.ip),
            );
            self.args.app_port.get_or_insert(APP_PORT);
            self.args.preview_port.get_or_insert(PREVIEW_PORT);
            self.args
                .output
                .get_or_insert_with(|| PathBuf::from(DEFAULT_DIRECTORY));
            self.args.deploy = true;
            self.edit_private_details = false;
        }
    }

    fn steps(&self) -> Vec<Step> {
        use Step::*;
        let mut steps = Vec::new();
        if !self.mode_given {
            steps.push(Mode);
        }
        if self.private {
            steps.push(PrivateIp);
            if self.edit_private_details {
                steps.extend([AppPort, PreviewPort, Output]);
                if !self.original.deploy {
                    steps.push(Action);
                }
            }
        } else {
            if self.original.recipe.target.is_none() {
                steps.push(Target);
            }
            steps.extend([App, Preview, Issuer, ClientId]);
            let target = self.args.recipe.target.unwrap_or_default();
            match target {
                Platform::Compose => {
                    if !self.original.external_proxy && self.original.bind_ip.is_none() {
                        steps.push(Proxy);
                    }
                    if !self.args.external_proxy {
                        steps.push(BindIp);
                    }
                }
                Platform::Portainer => steps.push(ProxyNetwork),
                Platform::Fly => steps.extend([FlyApp, Region]),
            }
            steps.push(Output);
            if target == Platform::Compose {
                if !self.original.deploy {
                    steps.push(Action);
                }
                if self.args.deploy && !self.args.dry_run {
                    steps.push(SecretFile);
                }
            }
        }
        steps.push(Review);
        steps
    }

    fn open(&mut self, step: Step) {
        use Step::*;
        self.step = step;
        self.error = None;
        self.plan = None;
        self.scroll = 0;
        self.choice = match step {
            Mode => usize::from(!self.private),
            Target => match self.args.recipe.target.unwrap_or_default() {
                Platform::Compose => 0,
                Platform::Portainer => 1,
                Platform::Fly => 2,
            },
            Proxy => usize::from(self.args.external_proxy),
            Action => usize::from(!self.args.deploy),
            _ => 0,
        };
        let input = match step {
            PrivateIp => self
                .args
                .private_ip
                .unwrap_or(std::net::Ipv4Addr::LOCALHOST)
                .to_string(),
            AppPort => self.args.app_port.unwrap_or(APP_PORT).to_string(),
            PreviewPort => self.args.preview_port.unwrap_or(PREVIEW_PORT).to_string(),
            App => self.args.app.clone().unwrap_or_default(),
            Preview => self
                .args
                .preview
                .clone()
                .or_else(|| self.args.app.as_deref().and_then(suggest_preview))
                .unwrap_or_default(),
            Issuer => self
                .args
                .issuer
                .as_deref()
                .unwrap_or(GOOGLE_ISSUER)
                .to_owned(),
            ClientId => self.args.client_id.clone().unwrap_or_default(),
            BindIp => self
                .args
                .bind_ip
                .map_or_else(|| "127.0.0.1".to_owned(), |ip| ip.to_string()),
            FlyApp => self.args.recipe.fly_app.clone().unwrap_or_default(),
            Region => self
                .args
                .recipe
                .region
                .as_deref()
                .unwrap_or("iad")
                .to_owned(),
            ProxyNetwork => self.args.recipe.proxy_network.clone().unwrap_or_default(),
            Output => self.args.output.as_ref().map_or_else(
                || DEFAULT_DIRECTORY.to_owned(),
                |path| path.to_string_lossy().into_owned(),
            ),
            SecretFile => self
                .args
                .secret_file
                .as_ref()
                .map_or_else(String::new, |path| path.to_string_lossy().into_owned()),
            _ => String::new(),
        };
        self.editor = Editor::new(input);
        if step == Review {
            match self.prepare() {
                Ok(bundle) => self.plan = Some(bundle),
                Err(error) => self.error = Some(format!("{error:#}")),
            }
        }
    }

    fn prepare(&self) -> Result<Bundle> {
        let mut args = self.args.clone();
        if self.private {
            // Planning has no side effects. The wizard holds the plan until explicit acceptance.
            args.accept_full_access = true;
        }
        let bundle = Bundle::prepare(args.clone())?;
        if self.private && args.deploy && !args.dry_run {
            private::check_ports(
                args.private_ip.context("enter a private IPv4 address")?,
                args.app_port.unwrap_or(APP_PORT),
                args.preview_port.unwrap_or(PREVIEW_PORT),
            )?;
        }
        Ok(bundle)
    }

    fn move_step(&mut self, offset: isize) {
        let steps = self.steps();
        let current = steps
            .iter()
            .position(|step| *step == self.step)
            .unwrap_or(0);
        if let Some(next) = current
            .checked_add_signed(offset)
            .and_then(|index| steps.get(index))
        {
            self.open(*next);
        }
    }

    fn store_answer(&mut self) -> Result<()> {
        use Step::*;
        let value = self.editor.input.trim();
        match self.step {
            Mode => {
                let private = self.choice == 0;
                if self.private != private {
                    self.args = self.original.clone();
                    self.private = private;
                    self.start_mode();
                }
            }
            Target => {
                let target = [Platform::Compose, Platform::Portainer, Platform::Fly][self.choice];
                if self.args.recipe.target != Some(target) {
                    self.args.recipe.target = Some(target);
                    self.args.recipe.fly_app = None;
                    self.args.recipe.region = None;
                    self.args.recipe.proxy_network = None;
                    self.args.external_proxy = false;
                    self.args.bind_ip = None;
                    self.args.secret_file = None;
                    self.args.deploy = false;
                }
            }
            PrivateIp => {
                let address = value.parse().context("Enter a private IPv4 address.")?;
                private::validate(address, APP_PORT, PREVIEW_PORT)?;
                self.args.private_ip = Some(address);
            }
            AppPort => self.args.app_port = Some(parse_port(value, "app")?),
            PreviewPort => {
                let port = parse_port(value, "preview")?;
                ensure!(
                    self.args.app_port != Some(port),
                    "Use different app and preview ports."
                );
                self.args.preview_port = Some(port);
            }
            App => {
                let app = hostname(value, "app")?;
                let old_suggestion = self.args.app.as_deref().and_then(suggest_preview);
                if self.original.preview.is_none() && self.args.preview == old_suggestion {
                    self.args.preview = None;
                }
                self.args.app = Some(app);
            }
            Preview => {
                let preview = hostname(value, "preview")?;
                ensure!(
                    self.args.app.as_deref() != Some(&preview),
                    "Use different app and preview hostnames."
                );
                self.args.preview = Some(preview);
            }
            Issuer => {
                google_provider(value)?;
                self.args.issuer = Some(value.to_owned());
            }
            ClientId => {
                ensure!(
                    !value.is_empty() && value.len() <= 512,
                    "Enter your provider's client ID."
                );
                self.args.client_id = Some(value.to_owned());
            }
            Proxy => {
                self.args.external_proxy = self.choice == 1;
                if self.args.external_proxy {
                    self.args.bind_ip = None;
                }
            }
            BindIp => {
                self.args.bind_ip = Some(value.parse().context("Enter an IP address for Caddy.")?)
            }
            FlyApp => self.args.recipe.fly_app = Some(value.to_owned()),
            Region => self.args.recipe.region = Some(value.to_owned()),
            ProxyNetwork => self.args.recipe.proxy_network = Some(value.to_owned()),
            Output => {
                let path = PathBuf::from(value);
                check_destination(&path)?;
                self.args.output = Some(path);
            }
            Action => {
                self.args.deploy = self.choice == 0;
                if !self.args.deploy {
                    self.args.secret_file = None;
                }
            }
            SecretFile => {
                let path = PathBuf::from(value);
                ensure!(
                    path.is_file(),
                    "Enter the path to an existing client secret file."
                );
                self.args.secret_file = Some(path);
            }
            Review => unreachable!(),
        }
        Ok(())
    }

    fn key(&mut self, key: KeyEvent) -> Option<Bundle> {
        use KeyCode::*;
        if key.code == BackTab || (key.code == Tab && key.modifiers.contains(KeyModifiers::SHIFT)) {
            self.move_step(-1);
            return None;
        }
        if self.step == Step::PrivateIp
            && matches!(key.code, Up | Down)
            && !self.interfaces.is_empty()
        {
            let index = self
                .interfaces
                .iter()
                .position(|item| Some(item.ip) == self.editor.input.parse().ok());
            let count = self.interfaces.len();
            let next = match (key.code, index) {
                (Down, Some(i)) => (i + 1) % count,
                (Up, Some(i)) => (i + count - 1) % count,
                _ => 0,
            };
            self.editor = Editor::new(self.interfaces[next].ip.to_string());
            self.error = None;
            return None;
        }
        if self.step == Step::Review {
            match key.code {
                Char('e' | 'E')
                    if !key
                        .modifiers
                        .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT)
                        && (!self.needs_acceptance() || self.editor.input.is_empty()) =>
                {
                    let step = if self.private {
                        self.edit_private_details = true;
                        Step::AppPort
                    } else {
                        self.steps()[0]
                    };
                    self.open(step);
                }
                Up => self.scroll = self.scroll.saturating_sub(1),
                Down => self.scroll = self.scroll.saturating_add(1).min(20),
                Enter if key.kind == KeyEventKind::Press && self.plan.is_some() => {
                    if !self.needs_acceptance()
                        || self.editor.input.trim().eq_ignore_ascii_case("yes")
                    {
                        return self.plan.take();
                    }
                    self.error = Some("Type yes to accept full access.".to_owned());
                }
                _ if self.needs_acceptance() => self.editor.edit(key),
                _ => {}
            }
            return None;
        }
        if key.code == Enter && key.kind == KeyEventKind::Press {
            match self.store_answer() {
                Ok(()) => self.move_step(1),
                Err(error) => self.error = Some(error.to_string()),
            }
        } else if !self.step.choices().is_empty() {
            self.choice = next_choice(self.choice, self.step.choices().len(), key.code);
        } else {
            self.editor.edit(key);
        }
        None
    }

    fn needs_acceptance(&self) -> bool {
        self.step == Step::Review
            && self.plan.is_some()
            && self.private
            && !self.args.accept_full_access
    }

    fn paste(&mut self, text: &str) {
        if !self.step.choices().is_empty()
            || (self.step == Step::Review && !self.needs_acceptance())
        {
            return;
        }
        self.editor.insert(text.trim());
    }

    fn detail(&self) -> String {
        match self.step {
            Step::PrivateIp => {
                let current = self.interfaces.iter().find(|item| Some(item.ip) == self.editor.input.parse().ok());
                let name = current.map_or("Manual address", |item| item.name.as_str());
                format!("{name} · ↑↓ Switch interface or type a fixed IP. Loopback serves this host only.")
            }
            Step::AppPort => "Open the app and publish reviews through this port.".to_owned(),
            Step::PreviewPort => "Use a different port for isolated artifact previews.".to_owned(),
            Step::App => "Enter a DNS name you manage, such as reviews.example.com. Both hostnames need HTTPS.".to_owned(),
            Step::Preview => "Use a separate DNS name with HTTPS. Keep the suggested name or enter a preview name from your DNS provider.".to_owned(),
            Step::Issuer => {
                "Press Enter for Google. For another provider, enter its HTTPS issuer URL."
                    .to_owned()
            }
            Step::ClientId | Step::SecretFile => {
                let host = self.args.app.as_deref().unwrap_or("reviews.example.com");
                let issuer = self.args.issuer.as_deref().unwrap_or(GOOGLE_ISSUER);
                let provider = if google_provider(issuer).unwrap_or(false) {
                    "google"
                } else {
                    "local"
                };
                let note = if self.step == Step::SecretFile {
                    "Enter the path to an owner-only file (chmod 600) containing the client secret."
                } else {
                    "Register this redirect URI with your provider, then enter the client ID."
                };
                format!("{note}\nhttps://{host}/auth/callback/{provider}")
            }
            Step::BindIp => {
                "Use 127.0.0.1 for this host only. For network clients, enter a reachable host IP."
                    .to_owned()
            }
            Step::FlyApp => {
                "Use a lowercase name with letters, digits, or internal hyphens.".to_owned()
            }
            Step::Region => "Enter the three-letter region for the Fly volume.".to_owned(),
            Step::ProxyNetwork => "Enter the Docker network used by your HTTPS proxy.".to_owned(),
            Step::Output => {
                "Choose a new directory. Existing files and deployments stay in place.".to_owned()
            }
            _ => String::new(),
        }
    }

    fn review(&self) -> Vec<Line<'_>> {
        let action = match (self.args.dry_run, self.args.deploy) {
            (true, true) => "Plan deployment without writing files",
            (true, false) => "Plan bundle without writing files",
            (false, true) => "Generate files and deploy",
            (false, false) => "Generate files",
        };
        if self.private {
            let ip = self
                .args
                .private_ip
                .unwrap_or(std::net::Ipv4Addr::LOCALHOST);
            let app = self.args.app_port.unwrap_or(APP_PORT);
            let preview = self.args.preview_port.unwrap_or(PREVIEW_PORT);
            let output = self
                .args
                .output
                .as_deref()
                .unwrap_or(std::path::Path::new(DEFAULT_DIRECTORY));
            return vec![
                format!("Action     {action}").into(),
                format!("Directory  {}", output.display()).into(),
                format!("App        http://{ip}:{app}").into(),
                format!("Preview    http://{ip}:{preview}").into(),
            ];
        }
        let Some(bundle) = &self.plan else {
            return vec!["Setup needs a change before it can continue.".into()];
        };
        let plan = &bundle.plan;
        let mut lines = vec![
            format!("Action     {action}").into(),
            format!("Target     {} ({})", plan.target, plan.proxy).into(),
            format!("Directory  {}", plan.output.display()).into(),
            format!("App        {}", plan.app_url).into(),
            format!("Preview    {}", plan.preview_origin).into(),
        ];
        lines.push(format!("Redirect   {}", plan.callback_url).into());
        if let Some(ip) = plan.bind_ip {
            lines.push(format!("Bind IP    {ip}").into());
        }
        lines.push(format!("Image      {}", plan.image).into());
        lines
    }

    fn draw(&self, frame: &mut Frame) {
        let steps = self.steps();
        let position = steps
            .iter()
            .position(|step| *step == self.step)
            .unwrap_or(0)
            + 1;
        let [heading, content, footer] = screen(frame.area());
        draw_heading(
            frame,
            heading,
            format!("{position}/{}  {}", steps.len(), self.step.title()),
        );
        let hints = if self.step == Step::Review && self.plan.is_none() {
            "E Edit · Shift+Tab Back · ↑↓ Scroll"
        } else if self.step == Step::Review {
            "Enter Confirm · E Edit · ↑↓ Scroll"
        } else if self.step.choices().is_empty() {
            "Enter Next · Shift+Tab Back"
        } else {
            "↑↓ Choose · Enter Next · Shift+Tab Back"
        };
        draw_footer(frame, footer, hints);

        let choices = self.step.choices();
        if self.step == Step::Review {
            self.draw_review(frame, content);
        } else if choices.is_empty() {
            let [help, input, status] = Layout::vertical([
                Constraint::Length(5),
                Constraint::Length(3),
                Constraint::Min(0),
            ])
            .areas(content);
            frame.render_widget(
                Paragraph::new(self.detail()).wrap(Wrap { trim: false }),
                help,
            );
            self.editor.draw(frame, input, "Value");
            self.draw_error(frame, status);
        } else {
            draw_choices(frame, content, choices, self.choice);
        }
    }

    fn draw_review(&self, frame: &mut Frame, content: Rect) {
        let warning_rows = if self.private { 4 } else { 0 };
        let input_rows = if self.needs_acceptance() { 3 } else { 0 };
        let error_rows = if self.error.is_some() { 2 } else { 0 };
        let [warning, review, status, input] = Layout::vertical([
            Constraint::Length(warning_rows),
            Constraint::Min(1),
            Constraint::Length(error_rows),
            Constraint::Length(input_rows),
        ])
        .areas(content);
        if self.private {
            frame.render_widget(
                Paragraph::new(
                    "HTTP without login. Anyone who connects has full access. Keep both ports on the trusted network.",
                )
                .style(Style::new().fg(Color::Yellow).add_modifier(Modifier::BOLD))
                .wrap(Wrap { trim: true }),
                warning,
            );
        }
        let lines = self.review();
        let start = usize::from(self.scroll).min(lines.len().saturating_sub(1));
        frame.render_widget(
            Paragraph::new(lines[start..].to_vec()).wrap(Wrap { trim: false }),
            review,
        );
        self.draw_error(frame, status);
        if input_rows > 0 {
            self.editor
                .draw(frame, input, "Type yes to accept full access");
        }
    }

    fn draw_error(&self, frame: &mut Frame, area: Rect) {
        if let Some(error) = &self.error {
            frame.render_widget(
                Paragraph::new(error.as_str())
                    .style(Style::new().fg(Color::LightRed))
                    .wrap(Wrap { trim: true }),
                area,
            );
        }
    }
}

fn suggest_preview(app: &str) -> Option<String> {
    hostname(&format!("preview.{app}"), "preview").ok()
}

fn parse_port(value: &str, role: &str) -> Result<u16> {
    let port = value
        .parse()
        .with_context(|| format!("Enter a {role} port from 1 to 65535."))?;
    ensure!(port != 0, "Enter a {role} port from 1 to 65535.");
    Ok(port)
}

struct Editor {
    input: String,
    cursor: usize,
    select_all: bool,
}

impl Editor {
    fn new(input: String) -> Self {
        Self {
            cursor: input.len(),
            select_all: !input.is_empty(),
            input,
        }
    }

    fn insert(&mut self, text: &str) {
        if self.select_all {
            self.input.clear();
            self.cursor = 0;
            self.select_all = false;
        }
        let available = 4096_usize.saturating_sub(self.input.len());
        let mut clean = String::new();
        for ch in text.chars().filter(|ch| !ch.is_control()) {
            if clean.len() + ch.len_utf8() > available {
                break;
            }
            clean.push(ch);
        }
        self.input.insert_str(self.cursor, &clean);
        self.cursor += clean.len();
    }

    fn edit(&mut self, key: KeyEvent) {
        use KeyCode::*;
        let previous = self.input[..self.cursor]
            .char_indices()
            .next_back()
            .map_or(0, |(index, _)| index);
        let next = self.input[self.cursor..]
            .chars()
            .next()
            .map_or(self.cursor, |ch| self.cursor + ch.len_utf8());
        match key.code {
            Char('u') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                self.input.clear();
                self.cursor = 0;
                self.select_all = false;
            }
            Char(ch)
                if !key
                    .modifiers
                    .intersects(KeyModifiers::CONTROL | KeyModifiers::ALT) =>
            {
                self.insert(ch.encode_utf8(&mut [0; 4]))
            }
            Backspace | Delete if self.select_all => {
                self.input.clear();
                self.cursor = 0;
                self.select_all = false;
            }
            Backspace => {
                self.input.drain(previous..self.cursor);
                self.cursor = previous;
            }
            Delete => {
                self.input.drain(self.cursor..next);
            }
            Left | Right | Home | End => {
                self.select_all = false;
                self.cursor = match key.code {
                    Left => previous,
                    Right => next,
                    Home => 0,
                    _ => self.input.len(),
                };
            }
            _ => {}
        }
    }

    fn draw(&self, frame: &mut Frame, area: Rect, title: &str) {
        let block = Block::default().borders(Borders::ALL).title(title);
        let inner = block.inner(area);
        let style = if self.select_all {
            Style::new().add_modifier(Modifier::REVERSED)
        } else {
            Style::new()
        };
        let visible_width = inner.width.saturating_sub(1) as usize;
        let mut start = self.cursor;
        let mut width = 0;
        for (index, ch) in self.input[..self.cursor].char_indices().rev() {
            let char_width = Span::raw(ch.encode_utf8(&mut [0; 4]) as &str).width();
            if width + char_width > visible_width {
                break;
            }
            width += char_width;
            start = index;
        }
        frame.render_widget(
            Paragraph::new(Span::styled(&self.input[start..], style)).block(block),
            area,
        );
        if inner.height > 0 && inner.width > 0 {
            frame.set_cursor_position((inner.x + width as u16, inner.y));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn rendered(width: u16, height: u16, draw: impl FnOnce(&mut Frame)) -> String {
        let mut terminal =
            Terminal::new(ratatui::backend::TestBackend::new(width, height)).unwrap();
        terminal.draw(draw).unwrap();
        terminal
            .backend()
            .buffer()
            .content()
            .iter()
            .map(|cell| cell.symbol())
            .collect()
    }

    #[test]
    fn publication_requires_full_origin_and_organization() {
        let details = [
            "https://reviews.example.org",
            "Organization",
            "11111111-2222-3333-4444-555555555555",
        ];
        for width in [MIN_WIDTH, 80] {
            let area = Rect::new(0, 0, width, MIN_HEIGHT);
            assert!(details_fit(area, &details));
            let displayed = rendered(width, MIN_HEIGHT, |frame| {
                draw_prompt(
                    frame,
                    "Publish to this server?",
                    &details,
                    &[
                        (
                            "Sign in and publish",
                            "This sends the HTML to the server and stores it there.",
                        ),
                        ("Cancel", "Leave the server unchanged."),
                    ],
                    0,
                )
            });
            for text in details.into_iter().chain(["Sign in and publish", "Cancel"]) {
                assert!(displayed.contains(text), "{displayed}");
            }
            let long_origin = format!("https://{}.example.org", "a".repeat(width as usize));
            assert!(!details_fit(area, &[&long_origin]));
        }
        assert!(!details_fit(Rect::new(0, 0, 37, 16), &details));
        assert!(!details_fit(Rect::new(0, 0, 80, 15), &details));
    }

    #[derive(Parser)]
    struct Cli {
        #[command(flatten)]
        setup: Setup,
    }

    fn setup(args: &[&str]) -> Setup {
        Cli::try_parse_from(std::iter::once("setup").chain(args.iter().copied()))
            .unwrap()
            .setup
    }

    fn wizard(args: &[&str]) -> Wizard {
        Wizard::new(setup(args), || Ok(Vec::new())).unwrap()
    }

    fn key(code: KeyCode) -> KeyEvent {
        KeyEvent::new(code, KeyModifiers::NONE)
    }

    fn accept(wizard: &mut Wizard, steps: &[Step]) {
        for step in steps {
            assert!(
                wizard.step == *step,
                "expected {}, got {}",
                step.title(),
                wizard.step.title()
            );
            assert!(wizard.key(key(KeyCode::Enter)).is_none());
            assert!(wizard.error.is_none(), "{:?}", wizard.error);
        }
    }

    #[test]
    fn changing_the_private_interface_requires_fresh_confirmation() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("stack");
        let args = setup(&["--dry-run", "--output", output.to_str().unwrap()]);
        let mut wizard = Wizard::new(args, || {
            Ok(vec![
                private::Interface {
                    name: "lan".into(),
                    ip: [10, 0, 0, 8].into(),
                },
                private::Interface {
                    name: "lo".into(),
                    ip: [127, 0, 0, 1].into(),
                },
            ])
        })
        .unwrap();
        accept(&mut wizard, &[Step::Mode, Step::PrivateIp]);
        assert_eq!(
            wizard.plan.as_ref().unwrap().plan.app_url,
            "http://10.0.0.8:8787"
        );
        wizard.paste("yes");
        wizard.key(key(KeyCode::BackTab));
        wizard.paste("0.0.0.0");
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::PrivateIp && wizard.error.is_some());
        assert!(wizard.plan.is_none());

        wizard.key(key(KeyCode::Down));
        assert_eq!(wizard.editor.input, "10.0.0.8");
        wizard.key(key(KeyCode::Up));
        accept(&mut wizard, &[Step::PrivateIp]);
        assert!(wizard.key(key(KeyCode::Enter)).is_none());
        let displayed = rendered(80, 30, |frame| wizard.draw(frame));
        for text in [
            "Anyone who connects has full access",
            "http://127.0.0.1:8787",
            "http://127.0.0.1:8788",
            "Type yes",
        ] {
            assert!(displayed.contains(text), "{displayed}");
        }
        wizard.paste("yes");
        let mut repeat = key(KeyCode::Enter);
        repeat.kind = KeyEventKind::Repeat;
        assert!(wizard.key(repeat).is_none());
        let bundle = wizard.key(key(KeyCode::Enter)).unwrap();
        assert_eq!(bundle.plan.app_url, "http://127.0.0.1:8787");
        assert!(wizard.key(key(KeyCode::Enter)).is_none());
        assert!(!output.exists());
    }

    #[test]
    fn editing_the_app_updates_only_an_automatically_suggested_preview() {
        for (flag, typed, expected) in [
            (None, None, "preview.new.example.org"),
            (None, Some("custom.example.org"), "custom.example.org"),
            (
                Some("preview.old.example.org"),
                None,
                "preview.old.example.org",
            ),
        ] {
            let mut args = vec!["--external-proxy", "--app", "old.example.org"];
            if let Some(host) = flag {
                args.extend(["--preview", host]);
            }
            let mut wizard = wizard(&args);
            accept(&mut wizard, &[Step::App]);
            if let Some(host) = typed {
                wizard.paste(host);
            }
            accept(&mut wizard, &[Step::Preview]);
            wizard.key(key(KeyCode::BackTab));
            wizard.key(key(KeyCode::BackTab));
            wizard.paste("New.example.org");
            accept(&mut wizard, &[Step::App]);
            assert_eq!(wizard.editor.input, expected);
        }
    }

    #[test]
    fn correcting_an_invalid_issuer_shows_the_same_callback_during_setup_and_review() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("stack");
        let mut wizard = wizard(&[
            "--app",
            "reviews.example.org",
            "--client-id",
            "scena",
            "--proxy-network",
            "proxy",
            "--output",
            output.to_str().unwrap(),
        ]);
        accept(&mut wizard, &[Step::App, Step::Preview]);
        wizard.paste("http://issuer.example.org");
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Issuer);
        let error = rendered(80, 24, |frame| wizard.draw(frame));
        assert!(error.contains("HTTPS URL"), "{error}");
        wizard.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::CONTROL));
        wizard.paste("https://issuer.example.org");
        accept(&mut wizard, &[Step::Issuer]);
        let callback = "https://reviews.example.org/auth/callback/local";
        let prompt = rendered(80, 24, |frame| wizard.draw(frame));
        assert!(prompt.contains(callback), "{prompt}");
        accept(
            &mut wizard,
            &[Step::ClientId, Step::ProxyNetwork, Step::Output],
        );
        let review = rendered(80, 24, |frame| wizard.draw(frame));
        assert!(review.contains(callback), "{review}");
        let bundle = wizard.key(key(KeyCode::Enter)).unwrap();
        assert_eq!(bundle.plan.callback_url, callback);
        assert_eq!(bundle.plan.target, "portainer");
    }

    #[test]
    fn switching_to_generate_files_discards_the_deployment_secret() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("stack");
        let secret = temp.path().join("secret");
        std::fs::write(&secret, "fixture").unwrap();
        let mut wizard = wizard(&[
            "--app",
            "reviews.example.org",
            "--client-id",
            "scena",
            "--external-proxy",
            "--output",
            output.to_str().unwrap(),
        ]);
        accept(
            &mut wizard,
            &[
                Step::App,
                Step::Preview,
                Step::Issuer,
                Step::ClientId,
                Step::Output,
            ],
        );
        wizard.key(key(KeyCode::Up));
        accept(&mut wizard, &[Step::Action]);
        wizard.paste(temp.path().to_str().unwrap());
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::SecretFile && wizard.error.is_some());
        wizard.key(KeyEvent::new(KeyCode::Char('u'), KeyModifiers::CONTROL));
        wizard.paste(secret.to_str().unwrap());
        accept(&mut wizard, &[Step::SecretFile]);
        assert!(wizard.plan.as_ref().unwrap().plan.deploy);

        wizard.key(key(KeyCode::BackTab));
        wizard.key(key(KeyCode::BackTab));
        wizard.key(key(KeyCode::Down));
        accept(&mut wizard, &[Step::Action]);
        let bundle = wizard.key(key(KeyCode::Enter)).unwrap();
        assert!(!bundle.plan.deploy);
        assert!(!bundle.plan.files.contains(&"secrets/google-client-secret"));
        assert_eq!(bundle.plan.proxy, "external");
        assert!(!output.exists());
    }

    #[test]
    fn private_review_requires_an_explicit_confirmation() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("scena");
        let mut wizard = wizard(&[
            "--private-ip",
            "127.0.0.1",
            "--output",
            output.to_str().unwrap(),
            "--dry-run",
        ]);
        assert!(wizard.step == Step::PrivateIp);
        assert!(wizard.key(key(KeyCode::Enter)).is_none());
        assert!(wizard.step == Step::Review);
        assert!(wizard.error.is_none());
        assert!(wizard.args.deploy);
        assert!(wizard.key(key(KeyCode::Enter)).is_none());
        wizard.paste("no");
        assert!(wizard.key(key(KeyCode::Enter)).is_none());
        wizard.key(key(KeyCode::Backspace));
        wizard.key(key(KeyCode::Backspace));
        wizard.paste("yes");
        let bundle = wizard.key(key(KeyCode::Enter)).unwrap();
        assert_eq!(bundle.plan.app_url, "http://127.0.0.1:8787");
        assert_eq!(bundle.plan.preview_origin, "http://127.0.0.1:8788");
        assert!(!output.exists());
    }

    #[test]
    fn edit_recovers_from_an_existing_output() {
        let temp = tempfile::tempdir().unwrap();
        let output = temp.path().join("edited");
        let mut wizard = wizard(&[
            "--private-ip",
            "127.0.0.1",
            "--output",
            temp.path().to_str().unwrap(),
            "--dry-run",
        ]);

        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Review);
        assert!(wizard.plan.is_none());
        wizard.key(key(KeyCode::Char('e')));
        assert!(wizard.step == Step::AppPort);
        wizard.key(key(KeyCode::Enter));
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Output);
        wizard.paste(output.to_str().unwrap());
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Action);
        wizard.key(key(KeyCode::Down));
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Review);
        let plan = &wizard.plan.as_ref().unwrap().plan;
        assert!(!plan.deploy);
        assert_eq!(plan.output, output);
    }

    #[test]
    fn authenticated_flags_keep_setup_in_authenticated_mode() {
        let mut wizard = wizard(&["--app", "reviews.example.com"]);
        assert!(wizard.step == Step::Target);
        assert!(!wizard.steps().contains(&Step::Mode));
        assert!(!wizard.steps().contains(&Step::PrivateIp));
        wizard.key(key(KeyCode::Enter));
        assert_eq!(wizard.editor.input, "reviews.example.com");
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Preview);
        assert_eq!(wizard.editor.input, "preview.reviews.example.com");
        wizard.paste("reviews.example.com");
        wizard.key(key(KeyCode::Enter));
        assert!(wizard.step == Step::Preview);
        assert!(wizard.error.is_some());
        assert!(wizard.args.preview.is_none());
    }

    #[test]
    fn validation_keeps_the_last_valid_port_and_edits_utf8_on_character_boundaries() {
        let mut wizard = wizard(&["--private-ip", "127.0.0.1", "--dry-run"]);
        wizard.key(key(KeyCode::Enter));
        wizard.key(key(KeyCode::Char('e')));
        wizard.paste("0");
        wizard.key(key(KeyCode::Enter));
        assert_eq!(wizard.args.app_port, Some(APP_PORT));
        assert!(wizard.step == Step::AppPort);

        let mut editor = Editor::new("default".to_owned());
        editor.insert("aé");
        editor.edit(key(KeyCode::Left));
        editor.insert("ç");
        editor.edit(key(KeyCode::Delete));
        assert_eq!(editor.input, "aç");
    }
}
