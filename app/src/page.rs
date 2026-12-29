//! Scena's page inside the window: a `WKWebView` that GPUI composites, so menus and the
//! conversation can lie over it. This is the only file with unsafe code.
#![allow(unsafe_code)]

use std::cell::{Cell, RefCell};
use std::path::PathBuf;
use std::ptr::NonNull;
use std::rc::Rc;

use anyhow::{Context as _, Result};
use block2::{DynBlock, RcBlock};
use futures::channel::mpsc::{UnboundedReceiver, UnboundedSender, unbounded};
use gpui::{App, NativeView, Window};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{
    DefinedClass as _, MainThreadMarker, MainThreadOnly, Message as _, define_class, msg_send,
};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization as _, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSBitmapImageFileType, NSBitmapImageRep, NSImage, NSImageCompressionFactor, NSModalResponseOK,
    NSOpenPanel, NSView, NSWindowButton, NSWorkspace,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSError, NSHTTPCookie, NSNumber, NSObject,
    NSObjectNSKeyValueCoding as _, NSObjectProtocol, NSRect, NSString, NSURL, NSURLRequest,
    NSURLResponse,
};
use objc2_web_kit::{
    WKContentWorld, WKDownload, WKDownloadDelegate, WKFrameInfo, WKNavigation, WKNavigationAction,
    WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationType, WKOpenPanelParameters,
    WKScriptMessage, WKScriptMessageHandler, WKSnapshotConfiguration, WKUIDelegate,
    WKUserContentController, WKUserScript, WKUserScriptInjectionTime, WKWebView,
    WKWebViewConfiguration, WKWebsiteDataStore, WKWindowFeatures,
};
use raw_window_handle::RawWindowHandle;
use url::Url;

use crate::agent::Sight;
use crate::settings::home;

/// What the page asks of the app.
#[derive(Clone, Debug, PartialEq)]
pub enum PageEvent {
    /// The page goes somewhere: what it shows until it is ready is not worth seeing.
    Loading,
    /// The page has stopped changing its looks.
    Ready,
    Failed(String),
    /// What is selected on the canvas now.
    Selected(Vec<Selected>),
    /// A link that leaves the page, or asks for a window of its own.
    Open(Url),
    /// Where the page is now, without what follows the path.
    Went(Url),
    /// What Home lists changed: something was made, renamed or deleted there.
    Listed,
    Downloaded(PathBuf),
}

#[derive(Clone, Debug, PartialEq, serde::Deserialize)]
pub struct Selected {
    pub id: String,
    pub kind: String,
    pub label: String,
}

/// Takes a picture of a page as it is seen.
pub type Eye = Rc<dyn Fn() -> Sight>;

struct Hands {
    tell: UnboundedSender<PageEvent>,
    /// Where each download is going.
    saving: RefCell<Vec<(Retained<WKDownload>, PathBuf)>>,
    /// The page signs someone in: its links may lead to other sites, as a provider's do.
    roams: Cell<bool>,
}

define_class!(
    // SAFETY: `NSObject` has no subclassing requirements and the class has no `Drop`.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Hands]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl WKNavigationDelegate for Delegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn decide(
            &self,
            page: &WKWebView,
            action: &WKNavigationAction,
            decide: &DynBlock<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            // SAFETY: plain getters, on the main thread WebKit calls this on.
            let (download, main, link, to, here) = unsafe {
                (
                    action.shouldPerformDownload(),
                    action.targetFrame().is_none_or(|frame| frame.isMainFrame()),
                    action.navigationType() == WKNavigationType::LinkActivated,
                    address(action.request().URL()),
                    address(page.URL()),
                )
            };
            decide.call((match to {
                _ if download => WKNavigationActionPolicy::Download,
                Some(to)
                    if main && leaves(here.as_ref(), &to, link && !self.ivars().roams.get()) =>
                {
                    if link {
                        self.say(PageEvent::Open(to));
                    }
                    WKNavigationActionPolicy::Cancel
                }
                _ => WKNavigationActionPolicy::Allow,
            },));
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn leaving(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            self.say(PageEvent::Loading);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn failed(&self, _: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            match error.code() {
                // Another load took its place, and will say how it went.
                -999 => {}
                // It became a download: the page that was there stays.
                102 => self.say(PageEvent::Ready),
                _ => self.say(PageEvent::Failed(error.localizedDescription().to_string())),
            }
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn ended(&self, _: &WKWebView) {
            self.say(PageEvent::Failed("The page stopped working".into()));
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn becomes(&self, _: &WKWebView, _: &WKNavigationAction, download: &WKDownload) {
            // SAFETY: the delegate outlives the page, which is what starts downloads.
            unsafe { download.setDelegate(Some(ProtocolObject::from_ref(self))) };
        }
    }

    unsafe impl WKScriptMessageHandler for Delegate {
        /// Only the app's own script can call this: see `page.js`.
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn told(&self, _: &WKUserContentController, message: &WKScriptMessage) {
            // SAFETY: a plain getter, on the main thread WebKit calls this on.
            let body = unsafe { message.body() };
            let Ok(body) = body.downcast::<NSString>() else {
                return;
            };
            let body = body.to_string();
            if let Some(at) = body.strip_prefix("went ") {
                if let Ok(at) = Url::parse(at) {
                    self.say(PageEvent::Went(at));
                }
                return;
            }
            if body == "listed" {
                return self.say(PageEvent::Listed);
            }
            match body.strip_prefix("selected ").map(serde_json::from_str) {
                None => self.say(PageEvent::Ready),
                Some(Ok(selected)) => self.say(PageEvent::Selected(selected)),
                Some(Err(_)) => {}
            }
        }
    }

    unsafe impl WKDownloadDelegate for Delegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn destination(
            &self,
            download: &WKDownload,
            _: &NSURLResponse,
            name: &NSString,
            decide: &DynBlock<dyn Fn(*mut NSURL)>,
        ) {
            let file = free_name(&home().join("Downloads"), &name.to_string());
            let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
            self.ivars()
                .saving
                .borrow_mut()
                .push((download.retain(), file));
            decide.call((Retained::as_ptr(&url).cast_mut(),));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn downloaded(&self, download: &WKDownload) {
            if let Some(file) = self.saved(download) {
                self.say(PageEvent::Downloaded(file));
            }
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn lost(&self, download: &WKDownload, error: &NSError, _: Option<&NSObject>) {
            self.saved(download);
            self.say(PageEvent::Failed(error.localizedDescription().to_string()));
        }
    }

    unsafe impl WKUIDelegate for Delegate {
        /// A link with a window of its own: the app decides where it opens, never a new page.
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        fn window(
            &self,
            _: &WKWebView,
            _: &WKWebViewConfiguration,
            action: &WKNavigationAction,
            _: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            // SAFETY: plain getters, on the main thread WebKit calls this on.
            if let Some(url) = unsafe { address(action.request().URL()) } {
                self.say(PageEvent::Open(url));
            }
            None
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        fn choose(
            &self,
            _: &WKWebView,
            asked: &WKOpenPanelParameters,
            _: &WKFrameInfo,
            done: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            let panel = NSOpenPanel::openPanel(self.mtm());
            panel.setCanChooseFiles(true);
            // SAFETY: a plain getter, on the main thread.
            panel.setAllowsMultipleSelection(unsafe { asked.allowsMultipleSelection() });
            let done = done.copy();
            let chosen = panel.clone();
            panel.beginWithCompletionHandler(&RcBlock::new(move |answer| {
                let urls = (answer == NSModalResponseOK).then(|| chosen.URLs());
                done.call((urls.as_ref().map_or(std::ptr::null_mut(), |urls| {
                    Retained::as_ptr(urls).cast_mut()
                }),));
            }));
        }
    }
);

impl Delegate {
    fn new(tell: UnboundedSender<PageEvent>, mtm: MainThreadMarker) -> Retained<Self> {
        let this = Self::alloc(mtm).set_ivars(Hands {
            tell,
            saving: RefCell::default(),
            roams: Cell::new(false),
        });
        // SAFETY: `init` of `NSObject`, on an object just allocated.
        unsafe { msg_send![super(this), init] }
    }

    fn say(&self, event: PageEvent) {
        let _ = self.ivars().tell.unbounded_send(event);
    }

    fn saved(&self, download: &WKDownload) -> Option<PathBuf> {
        let mut saving = self.ivars().saving.borrow_mut();
        let at = saving
            .iter()
            .position(|(known, _)| std::ptr::eq(&**known, download))?;
        Some(saving.swap_remove(at).1)
    }
}

fn jpeg(image: &NSImage) -> Option<Vec<u8>> {
    let whole = NSBitmapImageRep::imageRepWithData(&*image.TIFFRepresentation()?)?;
    // SAFETY: the one property is a number, as this one asks for.
    let jpeg = unsafe {
        let quality = NSNumber::new_f64(0.7);
        let how = NSDictionary::from_slices(&[NSImageCompressionFactor], &[quality.as_ref()]);
        whole.representationUsingType_properties(NSBitmapImageFileType::JPEG, &how)?
    };
    Some(jpeg.to_vec())
}

fn address(url: Option<Retained<NSURL>>) -> Option<Url> {
    Url::parse(&url?.absoluteString()?.to_string()).ok()
}

/// Whether the main page may not go to `to`. A link to another site opens in the browser. A
/// redirect may leave, because a hosted instance signs in at its identity provider.
fn leaves(here: Option<&Url>, to: &Url, link: bool) -> bool {
    match to.scheme() {
        "http" | "https" => link && here.is_some_and(|here| here.origin() != to.origin()),
        // The app loads the launcher itself. No page may open files.
        "file" => here.is_some_and(|here| here != to),
        "about" | "blob" => false,
        _ => true,
    }
}

/// Forgets the session the pages of this app have on `host`: the cookies that host set for
/// itself. Those of the provider that signed the person in stay, so the next sign-in is short.
pub fn forget(host: &str) -> Result<()> {
    let mtm = MainThreadMarker::new().context("pages are forgotten on the main thread")?;
    let host = host.to_string();
    // SAFETY: plain calls on the main thread, where WebKit also runs the block.
    unsafe {
        let store = WKWebsiteDataStore::defaultDataStore(mtm).httpCookieStore();
        let held = store.clone();
        let each = RcBlock::new(move |cookies: NonNull<NSArray<NSHTTPCookie>>| {
            for cookie in cookies.as_ref().iter() {
                if cookie.domain().to_string().trim_start_matches('.') == host {
                    held.deleteCookie_completionHandler(&cookie, None);
                }
            }
        });
        store.getAllCookies(&each);
    }
    Ok(())
}

/// A name nothing in `folder` has, without any path in it.
fn free_name(folder: &std::path::Path, name: &str) -> PathBuf {
    let name = name.replace(['/', ':', '\0'], "-");
    let name = match name.trim_start_matches('.').trim() {
        "" => "download",
        name => name,
    };
    let (stem, end) = match name.rsplit_once('.') {
        Some((stem, end)) if !stem.is_empty() => (stem, format!(".{end}")),
        _ => (name, String::new()),
    };
    (1..)
        .map(|n| match n {
            1 => folder.join(name),
            n => folder.join(format!("{stem} {n}{end}")),
        })
        .find(|file| !file.exists())
        .unwrap_or_else(|| folder.join(name))
}

pub struct Page {
    pub view: NativeView,
    page: Retained<WKWebView>,
    // The page holds its delegate weakly.
    _delegate: Retained<Delegate>,
    dark: Cell<Option<bool>>,
}

impl Page {
    /// Opens `url` in a page attached to `window`.
    pub fn open(
        url: &Url,
        dark: bool,
        paper: gpui::Hsla,
        window: &mut Window,
        cx: &mut App,
    ) -> Result<(Self, UnboundedReceiver<PageEvent>)> {
        let mtm = MainThreadMarker::new().context("pages are made on the main thread")?;
        let (tell, told) = unbounded();
        let delegate = Delegate::new(tell, mtm);
        // SAFETY: AppKit and WebKit objects are made and used on the main thread, as `mtm`
        // shows. The view is new, so it is in no other hierarchy, as `NativeView::new` asks.
        // The delegate is kept beside the page for as long as it lives.
        let (page, view) = unsafe {
            let world = WKContentWorld::defaultClientWorld(mtm);
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                WKUserScript::alloc(mtm),
                &NSString::from_str(include_str!("page.js")),
                WKUserScriptInjectionTime::AtDocumentStart,
                true,
                &world,
            );
            let setup = WKWebViewConfiguration::new(mtm);
            let scripts = setup.userContentController();
            scripts.addUserScript(&script);
            scripts.addScriptMessageHandler_contentWorld_name(
                ProtocolObject::from_ref(&*delegate),
                &world,
                &NSString::from_str("scena"),
            );
            let page =
                WKWebView::initWithFrame_configuration(WKWebView::alloc(mtm), NSRect::ZERO, &setup);
            page.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            page.setUIDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            // The window's own paper shows until the page draws, not a white sheet.
            let no = NSNumber::new_bool(false);
            page.setValue_forKey(Some(&no), &NSString::from_str("drawsBackground"));
            let view = NativeView::new(NonNull::from(&*page).cast(), window, cx)?;
            (page, view)
        };
        let this = Self {
            view,
            page,
            _delegate: delegate,
            dark: Cell::new(None),
        };
        this.wear(dark, paper, cx);
        this.load(url)?;
        Ok((this, told))
    }

    pub fn load(&self, url: &Url) -> Result<()> {
        let to = NSURL::URLWithString(&NSString::from_str(url.as_str()))
            .context("that address cannot be opened")?;
        // SAFETY: plain calls on the main thread, where this handle lives.
        unsafe {
            if url.scheme() == "file" {
                // The launcher may read itself and no other file.
                self.page.loadFileURL_allowingReadAccessToURL(&to, &to);
            } else {
                self.page.loadRequest(&NSURLRequest::requestWithURL(&to));
            }
        }
        Ok(())
    }

    /// Where the page is now, without the part after `#`, which can hold a credential.
    /// Lets the page follow links to other sites, for a sign-in that passes through them.
    pub fn roam(&self) {
        self._delegate.ivars().roams.set(true);
    }

    pub fn address(&self) -> Option<Url> {
        // SAFETY: a plain getter on the main thread, where this handle lives.
        let mut url = unsafe { address(self.page.URL()) }?;
        url.set_fragment(None);
        Some(url)
    }

    /// Brings all there is on the canvas into view, as its own button does.
    pub fn fit(&self) {
        let press = NSString::from_str("document.querySelector('[data-command=\"fit\"]')?.click()");
        // SAFETY: a plain call on the main thread, in the world of the app's own script.
        unsafe {
            let world = WKContentWorld::defaultClientWorld(self.page.mtm());
            self.page
                .evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                    &press, None, &world, None,
                );
        }
    }

    /// A handle that can picture the page for as long as someone holds it.
    pub fn eye(&self) -> Eye {
        const WIDE: f64 = 1100.;
        let page = self.page.clone();
        Rc::new(move || {
            let (tell, told) = futures::channel::oneshot::channel();
            let tell = RefCell::new(Some(tell));
            // SAFETY: made and called on the main thread, where WebKit calls the block too.
            unsafe {
                let how = WKSnapshotConfiguration::new(page.mtm());
                how.setSnapshotWidth(Some(&NSNumber::new_f64(WIDE)));
                let done = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
                    let jpeg = image.as_ref().and_then(jpeg);
                    if let Some(tell) = tell.borrow_mut().take() {
                        let _ = tell.send(jpeg);
                    }
                });
                page.takeSnapshotWithConfiguration_completionHandler(Some(&how), &done);
            }
            told
        })
    }

    /// Gives the page the window's appearance, which Scena follows.
    pub fn wear(&self, dark: bool, paper: gpui::Hsla, cx: &mut App) {
        self.view.set_background(paper, cx);
        if self.dark.replace(Some(dark)) == Some(dark) {
            return;
        }
        // SAFETY: the names are constants of AppKit, and the view is live.
        let appearance = NSAppearance::appearanceNamed(unsafe {
            if dark {
                NSAppearanceNameDarkAqua
            } else {
                NSAppearanceNameAqua
            }
        });
        self.page.setAppearance(appearance.as_deref());
    }

    /// Sets the page's text as large as the app's, the way a browser zooms.
    pub fn zoom(&self, by: f32) {
        // SAFETY: the view is live, and this is the main thread.
        unsafe { self.page.setPageZoom(f64::from(by)) };
    }
}

/// Whether macOS is set to "Increase contrast".
pub fn wants_contrast() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldIncreaseContrast()
}

/// Shows or hides the window's close, minimize and zoom buttons.
pub fn show_window_buttons(shown: bool, window: &Window) {
    let Ok(handle) = raw_window_handle::HasWindowHandle::window_handle(window) else {
        return;
    };
    let RawWindowHandle::AppKit(handle) = handle.as_raw() else {
        return;
    };
    // SAFETY: GPUI's handle points to the live content view of this window, and this runs on
    // the main thread, where GPUI draws.
    let view: &NSView = unsafe { handle.ns_view.cast().as_ref() };
    let Some(window) = view.window() else { return };
    for button in [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ] {
        if let Some(button) = window.standardWindowButton(button) {
            button.setHidden(!shown);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_stay_where_they_belong() {
        let url = |text: &str| Url::parse(text).unwrap();
        let here = url("http://127.0.0.1:4100/boards/x");
        assert!(!leaves(
            Some(&here),
            &url("http://127.0.0.1:4100/reviews/y"),
            true
        ));
        assert!(leaves(Some(&here), &url("https://example.org/"), true));
        assert!(!leaves(
            Some(&here),
            &url("https://accounts.example.org/"),
            false
        ));
        assert!(leaves(Some(&here), &url("file:///etc/passwd"), false));
        assert!(!leaves(None, &url("file:///profile/home.html"), false));
        assert!(leaves(
            Some(&here),
            &url("x-apple.systempreferences:"),
            true
        ));
    }

    #[test]
    fn downloads_never_replace_or_escape() {
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("deck.pdf"), "").unwrap();
        assert_eq!(
            free_name(folder.path(), "deck.pdf"),
            folder.path().join("deck 2.pdf")
        );
        assert_eq!(
            free_name(folder.path(), "../../x.pdf"),
            folder.path().join("-..-x.pdf")
        );
        assert_eq!(
            free_name(folder.path(), ".."),
            folder.path().join("download")
        );
    }
}
