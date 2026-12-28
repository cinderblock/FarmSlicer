//! Printer cameras, on demand.
//!
//! Three kinds of source (see [`CameraKind`]): Bambu's two (`bambu.rs`) and
//! MJPEG over HTTP (`mjpeg.rs`, Klipper/OctoPrint webcams, Elegoo). H.264
//! goes to browsers as access units they decode with WebCodecs (no
//! transcoding here, but for single pictures); everything else as JPEG frames.
//!
//! A feed starts when the first viewer subscribes and stops a little after
//! the last one leaves, so each printer's camera has one upstream
//! connection however many people watch. Late viewers get the stream setup
//! and the frames since the last key frame (or the last JPEG), so they see
//! a picture at once. A single picture (`still.rs`) is a short-lived viewer
//! that waits for the next frame instead.

mod bambu;
mod mjpeg;
pub mod still;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use bytes::Bytes;
use tokio::sync::broadcast;

pub use bambu::bambu_kind;

/// Keep a feed this long after its last viewer left (page reloads).
const LINGER: Duration = Duration::from_secs(20);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// A JPEG frame larger than this means we lost sync with the stream.
const MAX_JPEG: usize = 8 << 20;

/// Adaptive preview rate bounds (frames per second).
const PREVIEW_MIN_FPS: f64 = 0.1;
const PREVIEW_MAX_ACTIVE_FPS: f64 = 2.0;
const PREVIEW_MAX_IDLE_FPS: f64 = 1.0;
/// Shared preview frame budget across the server before individual cards throttle down.
const PREVIEW_TARGET_BUDGET_FPS: f64 = 6.0;
/// Full-rate live viewers consume substantially more bandwidth than low-fps previews.
const LIVE_VIEWER_WEIGHT: f64 = 4.0;
/// Idle printer cards take a smaller share than actively printing / attention cards.
const IDLE_PREVIEW_WEIGHT: f64 = 0.5;
/// Keep preview frame transmission below ~12.5% of a slow client's link time.
const BACKPRESSURE_MULTIPLIER: f64 = 8.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreviewPriority {
    Active,
    Idle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ViewerMode {
    Live,
    Preview(PreviewPriority),
}

/// Current viewer counts across the camera hub, used to scale preview rates.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LoadSnapshot {
    pub live_viewers: usize,
    pub active_previews: usize,
    pub idle_previews: usize,
}

/// Target preview frame rate (fps) given current server viewer load, card
/// priority, and this client's smoothed WebSocket send time (`send_ema_ms`).
/// Scales smoothly from 2.0 fps (active) / 1.0 fps (idle) down to 0.1 fps.
pub fn preview_fps(load: LoadSnapshot, priority: PreviewPriority, send_ema_ms: f64) -> f64 {
    let effective_load = (load.live_viewers as f64) * LIVE_VIEWER_WEIGHT
        + (load.active_previews as f64)
        + (load.idle_previews as f64) * IDLE_PREVIEW_WEIGHT;
    let denom = effective_load.max(1.0);
    let base_fps = PREVIEW_TARGET_BUDGET_FPS / denom;
    let (scaled, max_fps) = match priority {
        PreviewPriority::Active => (base_fps, PREVIEW_MAX_ACTIVE_FPS),
        PreviewPriority::Idle => (base_fps * IDLE_PREVIEW_WEIGHT, PREVIEW_MAX_IDLE_FPS),
    };
    let mut fps = scaled.clamp(PREVIEW_MIN_FPS, max_fps);
    if send_ema_ms.is_finite() && send_ema_ms > 0.0 {
        let cap_fps = 1000.0 / (send_ema_ms * BACKPRESSURE_MULTIPLIER);
        fps = fps.min(cap_fps).max(PREVIEW_MIN_FPS);
    }
    // Round to two decimals so clients don't jitter over noise.
    (fps * 100.0).round() / 100.0
}

/// Minimum interval between preview frames for the given load and priority.
pub fn preview_interval(load: LoadSnapshot, priority: PreviewPriority, send_ema_ms: f64) -> Duration {
    let fps = preview_fps(load, priority, send_ema_ms);
    let ms = (1000.0 / fps).round().clamp(500.0, 10_000.0) as u64;
    Duration::from_millis(ms)
}

#[derive(Default)]
struct ViewerLoad {
    live: AtomicUsize,
    active_previews: AtomicUsize,
    idle_previews: AtomicUsize,
}

impl ViewerLoad {
    fn snapshot(&self) -> LoadSnapshot {
        LoadSnapshot {
            live_viewers: self.live.load(Ordering::Relaxed),
            active_previews: self.active_previews.load(Ordering::Relaxed),
            idle_previews: self.idle_previews.load(Ordering::Relaxed),
        }
    }

    fn add(&self, mode: ViewerMode) {
        match mode {
            ViewerMode::Live => self.live.fetch_add(1, Ordering::Relaxed),
            ViewerMode::Preview(PreviewPriority::Active) => self.active_previews.fetch_add(1, Ordering::Relaxed),
            ViewerMode::Preview(PreviewPriority::Idle) => self.idle_previews.fetch_add(1, Ordering::Relaxed),
        };
    }

    fn remove(&self, mode: ViewerMode) {
        let counter = match mode {
            ViewerMode::Live => &self.live,
            ViewerMode::Preview(PreviewPriority::Active) => &self.active_previews,
            ViewerMode::Preview(PreviewPriority::Idle) => &self.idle_previews,
        };
        let _ = counter.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| Some(v.saturating_sub(1)));
    }
}

/// Demand handle passed to upstream pull-based feeds (like HTTP snapshot polling)
/// so they can slow down when only preview viewers are watching.
#[derive(Clone)]
pub(crate) struct FeedDemand {
    load: Arc<ViewerLoad>,
    feed_live: Arc<AtomicUsize>,
}

impl FeedDemand {
    /// Desired interval between upstream HTTP snapshots.
    pub(crate) fn snapshot_interval(&self, base: Duration) -> Duration {
        if self.feed_live.load(Ordering::Relaxed) > 0 {
            return base;
        }
        preview_interval(self.load.snapshot(), PreviewPriority::Active, 0.0).max(base)
    }
}

#[derive(Debug)]
pub enum Frame {
    /// H.264 stream setup: WebCodecs `codec` string, the avcC record as the
    /// decoder `description`, and the picture size.
    H264Init { codec: String, description: Bytes, width: u32, height: u32 },
    /// One access unit, AVC (length-prefixed) format. Timestamp in µs.
    H264 { key: bool, timestamp_us: i64, data: Bytes },
    Jpeg(Bytes),
    /// The feed stopped; why.
    Error(String),
}

/// Where a printer's pictures come from.
#[derive(Clone, Debug)]
pub enum CameraKind {
    /// X1/H2-class Bambu printers: H.264 over RTSPS on 322.
    BambuRtsp { address: String, access_code: String },
    /// A1/P1 Bambu printers: JPEG frames over TLS on 6000.
    BambuJpeg { address: String, access_code: String },
    /// An MJPEG stream over HTTP (mjpg-streamer, ustreamer, crowsnest), or a
    /// snapshot URL polled when there is no stream.
    Mjpeg { stream: Option<url::Url>, snapshot: Option<url::Url> },
}

impl CameraKind {
    /// For logs, without credentials.
    fn describe(&self) -> String {
        match self {
            CameraKind::BambuRtsp { address, .. } => format!("RTSPS at {address}"),
            CameraKind::BambuJpeg { address, .. } => format!("JPEG at {address}"),
            CameraKind::Mjpeg { stream: Some(u), .. } => format!("MJPEG at {u}"),
            CameraKind::Mjpeg { snapshot: Some(u), .. } => format!("snapshots at {u}"),
            CameraKind::Mjpeg { .. } => "nothing".to_string(),
        }
    }

    /// What the browser gets: "h264" or "jpeg".
    pub fn browser_kind(&self) -> &'static str {
        match self {
            CameraKind::BambuRtsp { .. } => "h264",
            CameraKind::BambuJpeg { .. } | CameraKind::Mjpeg { .. } => "jpeg",
        }
    }
}

#[derive(Clone)]
pub struct CameraSource {
    pub printer_id: String,
    pub name: String,
    pub kind: CameraKind,
}

struct Feed {
    tx: broadcast::Sender<Arc<Frame>>,
    /// What a new viewer needs before live frames: the H.264 setup and the
    /// current group of pictures.
    backlog: Arc<Mutex<Vec<Arc<Frame>>>>,
    browser_kind: &'static str,
    live_viewers: Arc<AtomicUsize>,
}

#[derive(Clone, Default)]
pub struct CameraHub {
    feeds: Arc<Mutex<HashMap<String, Feed>>>,
    load: Arc<ViewerLoad>,
}

pub struct Subscription {
    pub browser_kind: &'static str,
    pub backlog: Vec<Arc<Frame>>,
    pub frames: broadcast::Receiver<Arc<Frame>>,
    load: Arc<ViewerLoad>,
    feed_live: Arc<AtomicUsize>,
    mode: ViewerMode,
}

impl Subscription {
    fn new(
        browser_kind: &'static str,
        backlog: Vec<Arc<Frame>>,
        frames: broadcast::Receiver<Arc<Frame>>,
        load: Arc<ViewerLoad>,
        feed_live: Arc<AtomicUsize>,
        mode: ViewerMode,
    ) -> Self {
        load.add(mode);
        if matches!(mode, ViewerMode::Live) {
            feed_live.fetch_add(1, Ordering::Relaxed);
        }
        Self { browser_kind, backlog, frames, load, feed_live, mode }
    }

    /// Update a preview viewer's priority (active vs idle) without reconnecting.
    pub fn set_priority(&mut self, priority: PreviewPriority) {
        if let ViewerMode::Preview(old) = self.mode {
            if old != priority {
                self.load.remove(ViewerMode::Preview(old));
                self.load.add(ViewerMode::Preview(priority));
                self.mode = ViewerMode::Preview(priority);
            }
        }
    }

    /// Current adaptive preview rate for this subscription.
    pub fn preview_fps(&self, send_ema_ms: f64) -> f64 {
        let priority = match self.mode {
            ViewerMode::Preview(p) => p,
            ViewerMode::Live => PreviewPriority::Active,
        };
        preview_fps(self.load.snapshot(), priority, send_ema_ms)
    }

    /// Current adaptive preview interval for this subscription.
    pub fn preview_interval(&self, send_ema_ms: f64) -> Duration {
        let priority = match self.mode {
            ViewerMode::Preview(p) => p,
            ViewerMode::Live => PreviewPriority::Active,
        };
        preview_interval(self.load.snapshot(), priority, send_ema_ms)
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        self.load.remove(self.mode);
        if matches!(self.mode, ViewerMode::Live) {
            let _ = self
                .feed_live
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| Some(v.saturating_sub(1)));
        }
    }
}

impl CameraHub {
    /// Join an already-running feed for `printer_id` without re-querying the
    /// printer for its camera config (avoids redundant HTTP/SDCP calls when
    /// several cards or a modal share one upstream).
    pub fn subscribe_existing(&self, printer_id: &str, mode: ViewerMode) -> Option<Subscription> {
        let feeds = self.feeds.lock().unwrap();
        let feed = feeds.get(printer_id)?;
        Some(Subscription::new(
            feed.browser_kind,
            feed.backlog.lock().unwrap().clone(),
            feed.tx.subscribe(),
            self.load.clone(),
            feed.live_viewers.clone(),
            mode,
        ))
    }

    /// Drop any cached feed entry for `printer_id` (e.g. after address/credentials change).
    pub fn invalidate(&self, printer_id: &str) {
        self.feeds.lock().unwrap().remove(printer_id);
    }

    /// Watch a printer's camera, starting its feed if needed.
    pub fn watch(&self, source: CameraSource, mode: ViewerMode) -> Subscription {
        let mut feeds = self.feeds.lock().unwrap();
        if let Some(feed) = feeds.get(&source.printer_id) {
            return Subscription::new(
                feed.browser_kind,
                feed.backlog.lock().unwrap().clone(),
                feed.tx.subscribe(),
                self.load.clone(),
                feed.live_viewers.clone(),
                mode,
            );
        }
        let browser_kind = source.kind.browser_kind();
        let (tx, rx) = broadcast::channel(256);
        let backlog = Arc::new(Mutex::new(Vec::new()));
        let live_viewers = Arc::new(AtomicUsize::new(0));
        feeds.insert(
            source.printer_id.clone(),
            Feed { tx: tx.clone(), backlog: backlog.clone(), browser_kind, live_viewers: live_viewers.clone() },
        );
        let hub = self.clone();
        let demand = FeedDemand { load: self.load.clone(), feed_live: live_viewers.clone() };
        tokio::spawn(async move {
            let id = source.printer_id.clone();
            println!("Camera {}: starting ({})", source.name, source.kind.describe());
            let result = run_feed(&source, &tx, &backlog, demand).await;
            let why = match result {
                Ok(()) => "no viewers left".to_string(),
                Err(e) => {
                    eprintln!("Camera {}: {e}", source.name);
                    let _ = tx.send(Arc::new(Frame::Error(e.clone())));
                    e
                }
            };
            println!("Camera {}: stopped ({why})", source.name);
            let mut feeds = hub.feeds.lock().unwrap();
            if feeds.get(&id).is_some_and(|f| Arc::ptr_eq(&f.backlog, &backlog)) {
                feeds.remove(&id);
            }
        });
        Subscription::new(browser_kind, Vec::new(), rx, self.load.clone(), live_viewers, mode)
    }
}

/// Publish a frame and keep the backlog new viewers start from.
pub(crate) fn publish(tx: &broadcast::Sender<Arc<Frame>>, backlog: &Mutex<Vec<Arc<Frame>>>, frame: Frame) {
    let frame = Arc::new(frame);
    {
        let mut b = backlog.lock().unwrap();
        match &*frame {
            Frame::H264Init { .. } => {
                b.clear();
                b.push(frame.clone());
            }
            Frame::H264 { key: true, .. } => {
                b.retain(|f| matches!(**f, Frame::H264Init { .. }));
                b.push(frame.clone());
            }
            Frame::H264 { .. } => {
                // Bound memory if key frames are rare.
                if b.len() < 600 {
                    b.push(frame.clone());
                }
            }
            Frame::Jpeg(_) => {
                b.clear();
                b.push(frame.clone());
            }
            Frame::Error(_) => {}
        }
    }
    let _ = tx.send(frame);
}

/// Does anyone still watch? (Lingers before saying no.)
pub(crate) struct Idle {
    since: Option<tokio::time::Instant>,
}

impl Default for Idle {
    fn default() -> Self {
        Self { since: None }
    }
}

impl Idle {
    pub(crate) fn should_stop(&mut self, tx: &broadcast::Sender<Arc<Frame>>) -> bool {
        if tx.receiver_count() > 0 {
            self.since = None;
            return false;
        }
        let since = *self.since.get_or_insert_with(tokio::time::Instant::now);
        since.elapsed() > LINGER
    }
}

async fn run_feed(
    source: &CameraSource,
    tx: &broadcast::Sender<Arc<Frame>>,
    backlog: &Mutex<Vec<Arc<Frame>>>,
    demand: FeedDemand,
) -> Result<(), String> {
    match &source.kind {
        CameraKind::BambuJpeg { address, access_code } => bambu::run_jpeg(address, access_code, tx, backlog).await,
        CameraKind::BambuRtsp { address, access_code } => bambu::run_rtsp(address, access_code, tx, backlog).await,
        CameraKind::Mjpeg { stream, snapshot } => mjpeg::run(stream.as_ref(), snapshot.as_ref(), tx, backlog, demand).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backlog_restarts_at_key_frames() {
        let (tx, _rx) = broadcast::channel(16);
        let backlog = Mutex::new(Vec::new());
        let h = |key| Frame::H264 { key, timestamp_us: 0, data: Bytes::new() };
        publish(&tx, &backlog, Frame::H264Init { codec: "avc1".into(), description: Bytes::new(), width: 1, height: 1 });
        publish(&tx, &backlog, h(true));
        publish(&tx, &backlog, h(false));
        publish(&tx, &backlog, h(true));
        publish(&tx, &backlog, h(false));
        let b = backlog.lock().unwrap();
        assert_eq!(b.len(), 3, "setup + the latest key frame + one delta");
        assert!(matches!(*b[0], Frame::H264Init { .. }));
        assert!(matches!(*b[1], Frame::H264 { key: true, .. }));
    }

    #[test]
    fn preview_fps_scales_with_load_and_priority() {
        // Light load: active hits max 2 fps, idle hits max 1 fps.
        let light = LoadSnapshot { live_viewers: 0, active_previews: 1, idle_previews: 1 };
        assert_eq!(preview_fps(light, PreviewPriority::Active, 0.0), PREVIEW_MAX_ACTIVE_FPS);
        assert_eq!(preview_fps(light, PreviewPriority::Idle, 0.0), PREVIEW_MAX_IDLE_FPS);

        // Medium load (12 printers: 6 active, 6 idle -> effective load 9).
        let medium = LoadSnapshot { live_viewers: 0, active_previews: 6, idle_previews: 6 };
        let active_med = preview_fps(medium, PreviewPriority::Active, 0.0);
        let idle_med = preview_fps(medium, PreviewPriority::Idle, 0.0);
        assert!(active_med < PREVIEW_MAX_ACTIVE_FPS && active_med > PREVIEW_MIN_FPS, "active_med={active_med}");
        assert!(idle_med < active_med && idle_med > PREVIEW_MIN_FPS, "idle_med={idle_med}");

        // Live viewers reduce preview rate so full streams get priority.
        let with_live = LoadSnapshot { live_viewers: 2, active_previews: 6, idle_previews: 6 };
        assert!(preview_fps(with_live, PreviewPriority::Active, 0.0) < active_med);

        // Heavy load clamps cleanly at 0.1 fps (10s interval).
        let heavy = LoadSnapshot { live_viewers: 5, active_previews: 40, idle_previews: 40 };
        assert_eq!(preview_fps(heavy, PreviewPriority::Active, 0.0), PREVIEW_MIN_FPS);
        assert_eq!(preview_fps(heavy, PreviewPriority::Idle, 0.0), PREVIEW_MIN_FPS);
        assert_eq!(preview_interval(heavy, PreviewPriority::Active, 0.0), Duration::from_secs(10));
    }

    #[test]
    fn preview_fps_respects_client_backpressure() {
        let light = LoadSnapshot { live_viewers: 0, active_previews: 1, idle_previews: 0 };
        // Slow link taking 250ms to transmit a single frame -> cap to ~0.5 fps.
        let slow = preview_fps(light, PreviewPriority::Active, 250.0);
        assert!((slow - 0.5).abs() < 0.01, "slow={slow}");
        // Very slow link still clamps at 0.1 fps floor.
        assert_eq!(preview_fps(light, PreviewPriority::Active, 5000.0), PREVIEW_MIN_FPS);
    }

    #[test]
    fn subscription_tracks_load_and_priority_changes() {
        let load = Arc::new(ViewerLoad::default());
        let feed_live = Arc::new(AtomicUsize::new(0));
        let (tx, _rx) = broadcast::channel(8);

        let mut p1 = Subscription::new("jpeg", vec![], tx.subscribe(), load.clone(), feed_live.clone(), ViewerMode::Preview(PreviewPriority::Idle));
        let l1 = Subscription::new("jpeg", vec![], tx.subscribe(), load.clone(), feed_live.clone(), ViewerMode::Live);
        assert_eq!(load.snapshot(), LoadSnapshot { live_viewers: 1, active_previews: 0, idle_previews: 1 });
        assert_eq!(feed_live.load(Ordering::Relaxed), 1);

        p1.set_priority(PreviewPriority::Active);
        assert_eq!(load.snapshot(), LoadSnapshot { live_viewers: 1, active_previews: 1, idle_previews: 0 });

        drop(l1);
        assert_eq!(load.snapshot(), LoadSnapshot { live_viewers: 0, active_previews: 1, idle_previews: 0 });
        assert_eq!(feed_live.load(Ordering::Relaxed), 0);

        drop(p1);
        assert_eq!(load.snapshot(), LoadSnapshot::default());
    }
}
