//! Scena for macOS: a conversation with a coding agent beside the artifacts and canvases it
//! makes. Scena keeps the work and draws it; Yokai carries the conversation; the app joins them.

mod agent;
mod library;
mod motion;
mod page;
mod scena;
mod settings;
mod talk;
mod theme;
mod ui;

use std::path::PathBuf;

use anyhow::Context as _;
use futures::StreamExt as _;
use gpui::{
    AppContext as _, Bounds, KeyBinding, MenuItem, TitlebarOptions, WindowBounds, WindowOptions,
    actions, point, px, size,
};
use gpui_component::Root;

actions!(scena_app, [Quit]);

fn main() -> anyhow::Result<()> {
    let folder = settings::data_dir().context("opening the app's folder")?;
    let shelf = talk::Shelf::open(&folder).context("opening the conversations")?;
    agent::start_runtime()?;
    let app = gpui_platform::application().with_assets(ui::Assets);
    // Files opened with Scena from the Finder can come before there is a window.
    let (tell, mut asked) = futures::channel::mpsc::unbounded::<Vec<PathBuf>>();
    app.on_open_urls(move |urls| {
        let files = urls
            .iter()
            .filter_map(|url| url::Url::parse(url).ok()?.to_file_path().ok());
        let _ = tell.unbounded_send(files.collect());
    });
    app.run(move |cx| {
        gpui_component::init(cx);
        if let Err(error) = theme::load_fonts(cx) {
            eprintln!("scena: the fonts were not loaded: {error:#}");
        }
        theme::dress(false, false, false, cx);
        ui::bind(cx);
        cx.bind_keys([KeyBinding::new("cmd-q", Quit, None)]);
        cx.on_action(|_: &Quit, cx| cx.quit());
        cx.set_menus(ui::menus(MenuItem::action("Quit Scena", Quit)));
        cx.on_window_closed(|cx, _| cx.quit()).detach();
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(Bounds::centered(
                None,
                size(px(1360.), px(860.)),
                cx,
            ))),
            window_min_size: Some(size(px(900.), px(560.))),
            app_owns_titlebar_drag: true,
            titlebar: Some(TitlebarOptions {
                title: Some("Scena".into()),
                appears_transparent: true,
                traffic_light_position: Some(point(px(18.), px(19.))),
            }),
            ..WindowOptions::default()
        };
        let opened = cx.open_window(options, |window, cx| {
            let shell = cx.new(|cx| ui::Shell::new(folder, shelf, window, cx));
            let opening = shell.downgrade();
            window
                .spawn(cx, async move |cx| {
                    while let Some(files) = asked.next().await {
                        let _ = opening
                            .update_in(cx, |shell, window, cx| shell.open_files(files, window, cx));
                    }
                })
                .detach();
            let closing = shell.downgrade();
            cx.on_app_quit(move |cx| {
                let _ = closing.update(cx, |shell, cx| shell.close(cx));
                // The processes that listen to Scena end with their tasks.
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(120))
            })
            .detach();
            cx.new(|cx| Root::new(shell, window, cx))
        });
        cx.spawn(async move |cx| {
            if let Err(error) = opened.await {
                eprintln!("scena: the window did not open: {error:#}");
                cx.update(|cx| cx.quit());
            }
        })
        .detach();
        cx.activate(true);
    });
    Ok(())
}
