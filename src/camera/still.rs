//! One still picture from a camera feed, for whoever can't watch a stream
//! (an agent looking at the bed before it starts a print).
//!
//! Only a frame that arrives after the request counts, never the backlog: an
//! old picture could show an empty bed that isn't. H.264 cameras wait for the
//! next key frame (about one a second on X1/H2-class printers), decoded here
//! and stored as JPEG at the camera's own size; JPEG cameras' frames are
//! passed on as they came, once they decode. A picture of one flat shade says
//! nothing about the bed, so it's an error too.

use std::sync::Arc;
use std::time::Duration;

use bytes::Bytes;
use chrono::{DateTime, Utc};
use h264_reader::avcc::AvcDecoderConfigurationRecord;
use image::RgbImage;
use image::codecs::jpeg::JpegEncoder;
use openh264::decoder::Decoder;
use openh264::formats::YUVSource;
use tokio::sync::broadcast::error::RecvError;

use super::{Frame, Subscription};

/// From the request to the picture: connecting alone takes seconds.
const TIMEOUT: Duration = Duration::from_secs(20);
/// Some cameras start with a blank picture: keep trying this long after the
/// first unusable one.
const RETRY_FOR: Duration = Duration::from_secs(3);
const JPEG_QUALITY: u8 = 92;
/// A picture whose luma stays within this many levels (of 256), its
/// brightest and darkest 0.5 % aside, is blank.
const FLAT: usize = 6;

#[derive(Debug)]
pub struct Still {
    pub jpeg: Bytes,
    /// When the frame reached us (printers' own clocks are off).
    pub taken_at: DateTime<Utc>,
}

/// The next picture from the feed, or why there is none.
pub async fn take(sub: Subscription) -> Result<Still, String> {
    take_within(sub, TIMEOUT, RETRY_FOR).await
}

async fn take_within(mut sub: Subscription, timeout: Duration, retry_for: Duration) -> Result<Still, String> {
    let mut init = sub.backlog.iter().rev().find(|f| matches!(***f, Frame::H264Init { .. })).cloned();
    let mut unusable: Option<(tokio::time::Instant, String)> = None;
    let next_picture = async {
        loop {
            let frame = match sub.frames.recv().await {
                Ok(frame) => frame,
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return Err("the camera stopped".to_string()),
            };
            let taken_at = Utc::now();
            match &*frame {
                Frame::H264Init { .. } => {
                    init = Some(frame);
                    continue;
                }
                Frame::H264 { key: false, .. } => continue,
                Frame::Error(why) => return Err(why.clone()),
                Frame::H264 { key: true, .. } | Frame::Jpeg(_) => {}
            }
            let init = init.clone();
            let picture = tokio::task::spawn_blocking(move || picture(init.as_deref(), &frame))
                .await
                .map_err(|e| format!("reading the camera's picture: {e}"))?;
            match picture {
                Ok(jpeg) => return Ok(Still { jpeg, taken_at }),
                Err(why) => {
                    let since = unusable.as_ref().map_or_else(tokio::time::Instant::now, |(since, _)| *since);
                    if since.elapsed() >= retry_for {
                        return Err(why);
                    }
                    unusable = Some((since, why));
                }
            }
        }
    };
    let result = tokio::time::timeout(timeout, next_picture).await;
    result.unwrap_or_else(|_| {
        Err(match unusable {
            Some((_, why)) => why,
            None => format!("the camera sent no picture within {} seconds", timeout.as_secs()),
        })
    })
}

/// A frame as a JPEG worth looking at.
fn picture(init: Option<&Frame>, frame: &Frame) -> Result<Bytes, String> {
    let (rgb, jpeg) = match (frame, init) {
        (Frame::Jpeg(jpeg), _) => {
            let img = image::load_from_memory_with_format(jpeg, image::ImageFormat::Jpeg)
                .map_err(|e| format!("the camera sent a broken JPEG: {e}"))?;
            (img.into_rgb8(), Some(jpeg.clone()))
        }
        (Frame::H264 { data, .. }, Some(Frame::H264Init { description, .. })) => (decode_key_frame(description, data)?, None),
        _ => return Err("the camera sent a picture before its setup".into()),
    };
    if is_blank(&rgb) {
        return Err("the camera's picture is blank (is the printer's light off, or the camera covered?)".into());
    }
    if let Some(jpeg) = jpeg {
        return Ok(jpeg);
    }
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .encode_image(&rgb)
        .map_err(|e| format!("storing the camera's picture: {e}"))?;
    Ok(out.into())
}

/// One flat shade, whatever the noise.
fn is_blank(rgb: &RgbImage) -> bool {
    let mut histogram = [0usize; 256];
    for p in rgb.pixels() {
        let [r, g, b] = p.0.map(u32::from);
        histogram[((299 * r + 587 * g + 114 * b) / 1000) as usize] += 1;
    }
    let ignored = (rgb.width() as usize * rgb.height() as usize) / 200;
    // The level at which more than the ignored share has been passed.
    let end = |levels: Vec<usize>| {
        let mut seen = 0;
        levels.into_iter().find(|&level| {
            seen += histogram[level];
            seen > ignored
        })
    };
    match (end((0..256).collect()), end((0..256).rev().collect())) {
        (Some(darkest), Some(brightest)) => brightest.saturating_sub(darkest) < FLAT,
        _ => true, // no pixels
    }
}

/// Decode one key frame: `avcc` is the stream's decoder configuration
/// record, `data` the access unit in its length-prefixed format.
fn decode_key_frame(avcc: &[u8], data: &[u8]) -> Result<RgbImage, String> {
    let bad_setup = |e: &dyn std::fmt::Debug| format!("the camera's H.264 setup can't be read: {e:?}");
    let config = AvcDecoderConfigurationRecord::try_from(avcc).map_err(|e| bad_setup(&e))?;
    let full_range = config
        .create_context()
        .map_err(|e| bad_setup(&e))?
        .sps()
        .filter_map(|sps| sps.vui_parameters.as_ref()?.video_signal_type.as_ref())
        .any(|v| v.video_full_range_flag);

    // OpenH264 takes Annex B: start codes, parameter sets first.
    const START: [u8; 4] = [0, 0, 0, 1];
    let mut stream = Vec::with_capacity(avcc.len() + data.len() + 64);
    for set in config.sequence_parameter_sets().chain(config.picture_parameter_sets()) {
        stream.extend_from_slice(&START);
        stream.extend_from_slice(set.map_err(|e| bad_setup(&e))?);
    }
    let length_size = usize::from(config.length_size_minus_one()) + 1;
    let mut rest = data;
    while !rest.is_empty() {
        let cut_short = || "the camera's H.264 frame is cut short".to_string();
        let (length, after) = rest.split_at_checked(length_size).ok_or_else(cut_short)?;
        let length = length.iter().fold(0usize, |n, &b| (n << 8) | usize::from(b));
        let (nal, after) = after.split_at_checked(length).ok_or_else(cut_short)?;
        stream.extend_from_slice(&START);
        stream.extend_from_slice(nal);
        rest = after;
    }

    let mut decoder = Decoder::new().map_err(|e| format!("starting the H.264 decoder: {e}"))?;
    let yuv = decoder
        .decode(&stream)
        .map_err(|e| format!("the camera's H.264 frame can't be decoded: {e}"))?
        .ok_or("the camera's H.264 key frame has no picture")?;
    Ok(to_rgb(&yuv, full_range))
}

/// YCbCr 4:2:0 to RGB (BT.601, what cameras that don't say mean). Not
/// openh264's own conversion: it takes every stream for limited range, and
/// on these printers' full-range pictures that turns dark plates black.
fn to_rgb(yuv: &impl YUVSource, full_range: bool) -> RgbImage {
    let (width, height) = yuv.dimensions();
    let (y_stride, u_stride, v_stride) = yuv.strides();
    let (y_plane, u_plane, v_plane) = (yuv.y(), yuv.u(), yuv.v());
    let (black, y_gain, c_gain) = if full_range { (0.0, 1.0, 1.0) } else { (16.0, 255.0 / 219.0, 255.0 / 224.0) };
    RgbImage::from_fn(width as u32, height as u32, |px, py| {
        let (px, py) = (px as usize, py as usize);
        let y = (f32::from(y_plane[py * y_stride + px]) - black) * y_gain;
        let cb = (f32::from(u_plane[py / 2 * u_stride + px / 2]) - 128.0) * c_gain;
        let cr = (f32::from(v_plane[py / 2 * v_stride + px / 2]) - 128.0) * c_gain;
        // `as u8` clamps.
        image::Rgb([
            (y + 1.402 * cr).round() as u8,
            (y - 0.344_136 * cb - 0.714_136 * cr).round() as u8,
            (y + 1.772 * cb).round() as u8,
        ])
    })
}

#[cfg(test)]
mod tests {
    use super::super::{ViewerMode, publish};
    use super::*;
    use std::sync::Mutex;
    use tokio::sync::broadcast;

    const FULL: &[u8] = include_bytes!("../../tests/fixtures/camera/key-full-range.h264");
    const LIMITED: &[u8] = include_bytes!("../../tests/fixtures/camera/key-limited-range.h264");
    const JPEG: &[u8] = include_bytes!("../../tests/fixtures/camera/bed.jpg");

    /// An Annex B key frame as the feed carries it: the avcC setup and the
    /// length-prefixed access unit.
    fn frames(annex_b: &[u8]) -> (Frame, Frame) {
        let mut starts: Vec<(usize, usize)> = Vec::new(); // start code, NAL
        let mut i = 0;
        while i + 3 <= annex_b.len() {
            if annex_b[i..].starts_with(&[0, 0, 1]) {
                let code = if i > 0 && annex_b[i - 1] == 0 { i - 1 } else { i };
                starts.push((code, i + 3));
                i += 3;
            } else {
                i += 1;
            }
        }
        let nals: Vec<&[u8]> = starts
            .iter()
            .enumerate()
            .map(|(n, &(_, nal))| &annex_b[nal..starts.get(n + 1).map_or(annex_b.len(), |s| s.0)])
            .collect();
        let of = |kind: u8| nals.iter().find(|n| n[0] & 0x1F == kind).copied().expect("the NAL unit");
        let (sps, pps, idr) = (of(7), of(8), of(5));
        let sized = |set: &[u8]| [&(set.len() as u16).to_be_bytes()[..], set].concat();
        let avcc = [&[1, sps[1], sps[2], sps[3], 0xFF, 0xE1][..], &sized(sps), &[1], &sized(pps)].concat();
        let data = [&(idr.len() as u32).to_be_bytes()[..], idr].concat();
        (
            Frame::H264Init { codec: "avc1".into(), description: avcc.into(), width: 320, height: 180 },
            Frame::H264 { key: true, timestamp_us: 0, data: data.into() },
        )
    }

    fn check_blocks(rgb: &RgbImage) {
        assert_eq!(rgb.dimensions(), (320, 180), "the camera's own size, cropping applied");
        for ((x, y), want) in
            [((80, 45), [24, 24, 24]), ((240, 45), [230, 230, 230]), ((80, 135), [200, 60, 40]), ((240, 135), [40, 80, 180])]
        {
            let got = rgb.get_pixel(x, y).0;
            let off = got.iter().zip(want).map(|(&g, w): (&u8, i32)| (i32::from(g) - w).abs()).max().unwrap();
            assert!(off <= 5, "at {x},{y}: {got:?}, not {want:?}");
        }
    }

    #[test]
    fn a_key_frame_becomes_a_jpeg_with_its_colours() {
        for stream in [FULL, LIMITED] {
            let (init, key) = frames(stream);
            let jpeg = picture(Some(&init), &key).unwrap();
            check_blocks(&image::load_from_memory(&jpeg).unwrap().into_rgb8());
        }
    }

    #[test]
    fn a_jpeg_passes_through_unchanged() {
        assert_eq!(picture(None, &Frame::Jpeg(JPEG.into())).unwrap(), JPEG);
    }

    #[test]
    fn broken_frames_are_errors() {
        let (init, key) = frames(FULL);
        assert!(picture(None, &key).unwrap_err().contains("before its setup"));
        let Frame::H264 { data, .. } = &key else { unreachable!() };
        let cut = Frame::H264 { key: true, timestamp_us: 0, data: data.slice(..data.len() - 5) };
        assert!(picture(Some(&init), &cut).unwrap_err().contains("cut short"));
        let stub = Frame::Jpeg(Bytes::from_static(&[0xFF, 0xD8, 0xFF, 0xD9]));
        assert!(picture(None, &stub).unwrap_err().contains("broken JPEG"));
    }

    fn jpeg_of(pixel: impl Fn(u32, u32) -> u8) -> Frame {
        let img = RgbImage::from_fn(320, 180, |x, y| image::Rgb([pixel(x, y); 3]));
        let mut out = Vec::new();
        JpegEncoder::new_with_quality(&mut out, 95).encode_image(&img).unwrap();
        Frame::Jpeg(out.into())
    }

    #[test]
    fn a_flat_picture_is_blank_but_a_dark_one_is_not() {
        assert!(picture(None, &jpeg_of(|_, _| 0)).unwrap_err().contains("blank"));
        let noise = jpeg_of(|x, y| 128 + ((x * 7 + y * 13) % 3) as u8);
        assert!(picture(None, &noise).unwrap_err().contains("blank"));
        // A dark chamber in which something can still be made out.
        assert!(picture(None, &jpeg_of(|x, _| if x < 40 { 30 } else { 5 })).is_ok());
    }

    struct Feed {
        tx: broadcast::Sender<Arc<Frame>>,
        backlog: Mutex<Vec<Arc<Frame>>>,
    }

    impl Feed {
        fn new() -> Self {
            Self { tx: broadcast::channel(16).0, backlog: Mutex::default() }
        }

        fn publish(&self, frame: Frame) {
            publish(&self.tx, &self.backlog, frame);
        }

        fn subscribe(&self) -> Subscription {
            let backlog = self.backlog.lock().unwrap().clone();
            Subscription::new("", backlog, self.tx.subscribe(), Arc::default(), Arc::default(), ViewerMode::Live)
        }
    }

    const SHORT: Duration = Duration::from_millis(500);
    const LONG: Duration = Duration::from_secs(20);

    #[tokio::test]
    async fn only_a_frame_that_came_after_the_request_counts() {
        let feed = Feed::new();
        let (init, key) = frames(FULL);
        feed.publish(init);
        feed.publish(key);
        let why = take_within(feed.subscribe(), SHORT, SHORT).await.unwrap_err();
        assert!(why.contains("no picture within"), "the backlog's key frame is old: {why}");

        // The setup came long ago; the next key frame is the picture.
        let sub = feed.subscribe();
        let asked = Utc::now();
        feed.publish(Frame::H264 { key: false, timestamp_us: 1, data: Bytes::new() });
        feed.publish(frames(LIMITED).1);
        let still = take_within(sub, LONG, SHORT).await.unwrap();
        assert!(still.taken_at >= asked);
        assert!(still.jpeg.starts_with(&[0xFF, 0xD8]));
    }

    #[tokio::test]
    async fn waits_out_a_blank_start_but_not_a_blank_camera() {
        let feed = Feed::new();
        let sub = feed.subscribe();
        feed.publish(jpeg_of(|_, _| 0));
        feed.publish(Frame::Jpeg(JPEG.into()));
        assert_eq!(take_within(sub, LONG, LONG).await.unwrap().jpeg, JPEG);

        let sub = feed.subscribe();
        feed.publish(jpeg_of(|_, _| 0));
        assert!(take_within(sub, LONG, Duration::ZERO).await.unwrap_err().contains("blank"));

        // Nothing more after a blank one: say that, not just "no picture".
        let sub = feed.subscribe();
        feed.publish(jpeg_of(|_, _| 0));
        assert!(take_within(sub, SHORT, LONG).await.unwrap_err().contains("blank"));
    }

    #[tokio::test]
    async fn a_camera_that_fails_says_why() {
        let feed = Feed::new();
        let sub = feed.subscribe();
        feed.publish(Frame::Error("TLS timed out".into()));
        assert_eq!(take_within(sub, LONG, SHORT).await.unwrap_err(), "TLS timed out");
        let sub = feed.subscribe();
        drop(feed);
        assert_eq!(take_within(sub, LONG, SHORT).await.unwrap_err(), "the camera stopped");
    }

    /// `FARMSLICER_STILL_TEST=<dir>`: a real camera's `avcc.bin` and
    /// `key1.avc` (what the live WebSocket sends) to `still.jpg` there.
    #[test]
    #[ignore]
    fn real_key_frame() {
        let dir = std::path::PathBuf::from(std::env::var("FARMSLICER_STILL_TEST").unwrap());
        let read = |name: &str| Bytes::from(std::fs::read(dir.join(name)).unwrap());
        let init = Frame::H264Init { codec: String::new(), description: read("avcc.bin"), width: 0, height: 0 };
        let key = Frame::H264 { key: true, timestamp_us: 0, data: read("key1.avc") };
        let started = std::time::Instant::now();
        let jpeg = picture(Some(&init), &key).unwrap();
        println!("{} bytes in {:?}", jpeg.len(), started.elapsed());
        std::fs::write(dir.join("still.jpg"), jpeg).unwrap();
    }
}
