// One player for a print: the printer's camera live while it prints, and
// what the printer recorded of it, on one time bar that ends now. Going back
// plays the recording and keeps the live view in a corner; a click there (or
// on Live) returns to it. Once the print has ended it's the recording, and
// the timelapse if there is one.
//
// The printer is asked what it has when the player opens. It sends video only
// once someone goes back, and then only the parts they watch (src/videos.rs).
//
// Layers that printed over air (preview/unsupported.ts) are marked on the
// bar, and the recording of an ended print opens at the first.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { errorText, formatDuration, formatSize } from "../api";
import { useUpdateHold } from "../appUpdate";
import {
  clockAt,
  coverage,
  landing,
  placesAround,
  playTime,
  recordingTimeline,
  riskyPlaces,
  secondsAt,
  step,
  time,
  videoLabel,
  type Place,
  type PrintVideo,
  type PrintVideoList,
  type Timeline,
} from "../printVideos";
import type { PrinterCamera } from "../printerCameras";
import type { PrintRecord } from "../printers";
import { CAMERA_INLINE_WIDE_KEY, readBoolPref, writeBoolPref } from "../camera";
import { usePicture } from "../cameraPicture";
import { noModel, type Swipe } from "../compare";
import CameraView from "./CameraView";
import Icon from "./Icon";
import { useUnsupported } from "./preview/useUnsupported";
import type { PrintLayers } from "./preview/usePrintLayers";
import PlayerCompare, { type Moment } from "./PlayerCompare";
import TimeBar from "./TimeBar";

const SPEEDS = [1, 2, 4];
/** While the print runs the printer saves another piece every 5 minutes. */
const REFRESH_MS = 2 * 60 * 1000;
/** Before this there may be no finished piece yet. */
const FIRST_PIECE_SECONDS = 8 * 60;

interface Opened {
  video: PrintVideo;
  /** Where to start, as a time on the bar; null: at the beginning. */
  at: number | null;
  /** Makes a new player of the same video (Try again). */
  n: number;
}

type Answer = { list: PrintVideoList; error: "" } | { list: null; error: string };

async function askForVideos(printId: string): Promise<Answer> {
  try {
    const res = await fetch(`/api/prints/${printId}/videos`, { cache: "no-store" });
    const body = (await res.json().catch(() => null)) as (PrintVideoList & { error?: string }) | null;
    if (!res.ok || !body) return { list: null, error: body?.error ?? `HTTP ${res.status}` };
    return { list: body, error: "" };
  } catch (e) {
    return { list: null, error: errorText(e) };
  }
}

/** What the printer has of the print, kept current while it runs. */
function useVideoList(printId: string | null, running: boolean) {
  const [state, setState] = useState<{ list: PrintVideoList | null; error: string }>({ list: null, error: "" });
  // A list that can't be had again for now is still good to go back with.
  const take = useCallback((answer: Answer) => setState((s) => ({ ...answer, list: answer.list ?? s.list })), []);
  const load = async () => {
    if (!printId) return null;
    const answer = await askForVideos(printId);
    take(answer);
    return answer.list;
  };
  useEffect(() => {
    if (!printId) return;
    let gone = false;
    const ask = () =>
      askForVideos(printId).then((answer) => {
        if (!gone) take(answer);
      });
    void ask();
    const t = running
      ? setInterval(() => {
          if (!document.hidden) void ask();
        }, REFRESH_MS)
      : undefined;
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [printId, running, take]);
  return { ...state, load };
}

/** Unix seconds, each second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [active]);
  return now;
}

const recordingOf = (list: PrintVideoList | null) =>
  list?.videos.find((v) => v.kind === "recording" && v.playable && v.starts_at && v.ends_at) ?? null;

/** The part of the bar a video covers; seconds from 0 if it has no times. */
const spanOf = (video: PrintVideo, duration: number): Timeline =>
  recordingTimeline(video, null) ?? { from: 0, saved: Math.max(1, duration), to: Math.max(1, duration) };

function clockText(at: number, t: Timeline): string {
  return new Date(at * 1000).toLocaleString([], {
    weekday: t.to - t.from > 20 * 3600 ? "short" : undefined,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function PrintPlayer({
  print,
  camera,
  recordings,
  file,
  lens,
  swipe,
  onSwipe,
  beside,
}: {
  print: PrintRecord;
  /** There's a live view: the printer has a camera and is on this print. */
  camera: boolean;
  /** The printer keeps videos of its prints. */
  recordings: boolean;
  /** The print's G-code; null: none to show. */
  file: PrintLayers | null;
  /** The printer's own camera, where its place is known: then the model can
   *  be swiped over its picture. */
  lens: PrinterCamera | null;
  swipe: Swipe;
  onSwipe: (swipe: Swipe) => void;
  /** The layers are next to it: it takes the room it's given. */
  beside: boolean;
}) {
  const { list, error, load } = useVideoList(recordings ? print.id : null, camera);
  const now = useNow(camera);
  const [openedLive] = useState(camera);
  const [opened, setOpened] = useState<Opened | null>(null);

  const player = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  /** The open video's own shape, once known. */
  const [videoPicture, setVideoPicture] = useState<number | null>(null);
  const livePicture = usePicture(print.printer_id);
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState("");
  const [speed, setSpeed] = useState(1);
  /** Where the bar stands until the video is there. */
  const [wanted, setWanted] = useState<number | null>(null);
  /** Only the last place asked for counts. */
  const asked = useRef(0);

  const playable = list?.videos.filter((v) => v.playable) ?? [];
  const downloads = list?.videos.filter((v) => !v.playable) ?? [];
  // A print that has ended opens with its recording. One that ends while
  // it's watched live doesn't jump back to its start by itself.
  const recording = recordingOf(list);
  const recorded = recording && recordingTimeline(recording, null);
  const sections = useUnsupported(recording ? file : null);
  const places = recorded ? riskyPlaces(sections, list?.layers ?? [], recorded) : [];
  /** Where a video starts by itself. */
  const startOf = (video: PrintVideo) => (video.key === recording?.key ? (places[0]?.at ?? null) : null);
  const shown: Opened | null =
    opened ?? (!openedLive && playable[0] ? { video: playable[0], at: startOf(playable[0]), n: 0 } : null);
  const live = camera && !shown;
  const ended = !camera && openedLive && !shown;
  // Live, but the file is still on its way: nothing to compare yet.
  const waiting = live && (print.status === "uploading" || print.status === "starting");
  // A new build doesn't reload the page under someone watching.
  useUpdateHold(playing && !live, "a video is playing");

  // The bar shows clock times, unless it's a video that has none.
  const clocked = !!recording && (!shown || recordingTimeline(shown.video, null) !== null);
  const timeline = clocked
    ? recordingTimeline(recording, camera ? now : null)
    : shown
      ? spanOf(shown.video, duration)
      : null;
  const position = shown
    ? (wanted ?? (duration === 0 ? shown.at : null) ?? clockAt(seconds, duration, spanOf(shown.video, duration)))
    : now;

  const around = placesAround(places, clocked ? position : -Infinity);

  const label = (at: number) => {
    if (!timeline) return "";
    if (!clocked) return `${playTime(at)} of ${playTime(duration)}`;
    const clock = clockText(at, timeline);
    if (!camera) return `${clock} · ${playTime(at - timeline.from)} in`;
    const ago = timeline.to - at;
    return ago < 60 ? clock : `${clock} · ${formatDuration(ago)} ago`;
  };

  const open = (video: PrintVideo, at: number | null) => {
    setOpened((o) => ({ video, at, n: (o?.n ?? 0) + 1 }));
    setWanted(at);
    setDuration(0);
    setSeconds(0);
    setPlaying(false);
    setBusy(true);
    setProblem("");
  };
  const goLive = () => {
    asked.current++;
    setOpened(null);
    setVideoPicture(null);
    setWanted(null);
    setPlaying(false);
    setProblem("");
  };

  /** Play `video` from `at`, in the open player if that has it. */
  const watch = (video: PrintVideo, at: number) => {
    const el = element.current;
    if (el && shown && duration > 0 && !problem) {
      const span = spanOf(shown.video, duration);
      if (shown.video.url === video.url || (at >= span.from && at <= span.saved)) {
        setWanted(at);
        setBusy(true);
        el.currentTime = secondsAt(at, duration, span);
        return;
      }
    }
    open(video, at);
  };

  const watchPlace = (at: number) => {
    asked.current++;
    if (recording) watch(recording, at);
  };
  // The first place can be found after the video opened by itself: go there
  // then, unless someone has gone somewhere already.
  const startsAt = opened ? null : (shown?.at ?? null);
  useEffect(() => {
    const el = element.current;
    if (startsAt === null || asked.current > 0 || !recorded || !el || el.readyState < HTMLMediaElement.HAVE_METADATA) return;
    el.currentTime = secondsAt(startsAt, el.duration, recorded);
    // Once, when it's found.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [startsAt]);

  /** Go where `find` says. `refresh`: ask the printer first, as more may
   *  have been saved since. */
  const go = async (find: (t: Timeline) => Place, refresh: boolean) => {
    if (!timeline) return;
    const turn = ++asked.current;
    let video = clocked ? recording : shown?.video;
    let place = find(timeline);
    if (refresh && place !== "live") {
      setWanted(place);
      const latest = recordingOf(await load());
      if (turn !== asked.current) return;
      const span = latest && recordingTimeline(latest, Date.now() / 1000);
      if (span) {
        video = latest;
        place = find(span);
      }
    }
    if (place === "live") goLive();
    else if (video) watch(video, place);
  };
  const pick = (at: number) =>
    void go((t) => landing(at, t, camera), camera && (live || (timeline !== null && at > timeline.saved)));
  const stepBy = (by: number) => void go((t) => step(live ? "live" : position, by, t, camera), live);

  /** The recording played to its end: go on with what has been saved since,
   *  or with the live view. */
  const reachedEnd = async () => {
    setPlaying(false);
    if (!camera || !shown) return;
    const end = spanOf(shown.video, duration).saved;
    const turn = ++asked.current;
    const latest = recordingOf(await load());
    if (turn !== asked.current) return;
    if (latest?.ends_at && time(latest.ends_at) > end + 5) open(latest, end);
    else goLive();
  };

  // The element doesn't say what the server answered, so ask for one byte.
  const failed = async () => {
    if (!shown) return;
    const turn = asked.current;
    setPlaying(false);
    let why = "Couldn't play the video.";
    try {
      const res = await fetch(shown.video.url, { headers: { Range: "bytes=0-0" } });
      const body = res.ok ? null : ((await res.json()) as { error?: string });
      why = body?.error ?? why;
    } catch {
      why = "Can't reach FarmSlicer.";
    }
    if (turn === asked.current) setProblem(why);
  };
  const tryAgain = async () => {
    if (!shown) return;
    const at = duration > 0 ? position : shown.at;
    const turn = ++asked.current;
    setBusy(true);
    setProblem("");
    const latest = await load();
    if (turn === asked.current) open(latest?.videos.find((v) => v.key === shown.video.key) ?? shown.video, at);
  };

  const togglePlay = () => {
    const el = element.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  };
  const nextSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (element.current) element.current.playbackRate = next;
  };

  const [wide, setWide] = useState(() => readBoolPref(CAMERA_INLINE_WIDE_KEY, false));
  const toggleWide = () => {
    writeBoolPref(CAMERA_INLINE_WIDE_KEY, !wide);
    setWide(!wide);
  };
  const [full, setFull] = useState(false);
  useEffect(() => {
    const changed = () => setFull(player.current !== null && document.fullscreenElement === player.current);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  // iPhones only let a <video> fill the screen, so not the live view.
  const canFill = document.fullscreenEnabled || (!live && "webkitEnterFullscreen" in HTMLVideoElement.prototype);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (document.fullscreenEnabled) void player.current?.requestFullscreen().catch(() => {});
    else (element.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
  };

  // The model over the picture: of the moment the bar is at.
  const span = shown && spanOf(shown.video, duration);
  const moment: Moment = !shown || !span ? "live" : clocked ? { at: position } : { part: (position - span.from) / (span.to - span.from) };
  const course = useMemo(
    () => ({
      started: print.started_at ? time(print.started_at) : null,
      ended: print.finished_at ? { at: time(print.finished_at), part: print.status === "finished" ? 1 : print.progress / 100 } : null,
      layers: list?.layers ?? [],
    }),
    [print.started_at, print.finished_at, print.status, print.progress, list],
  );

  const swiped = !!lens && !!file && swipe.split < 1;
  const name = print.printer_name;
  const chosen = shown?.video ?? recording;
  const young = !!print.started_at && now - time(print.started_at) < FIRST_PIECE_SECONDS;

  return (
    <section className={`print-videos${wide && !beside ? " print-videos-wide" : ""}`} aria-label="Video" style={{ "--picture": videoPicture ?? livePicture } as CSSProperties}>
      {!camera && playable.length > 1 && (
        <div className="segmented" role="radiogroup" aria-label="Which video">
          {playable.map((v) => (
            <button
              key={v.key}
              role="radio"
              aria-checked={v.key === shown?.video.key}
              className={v.key === shown?.video.key ? "active" : ""}
              onClick={() => {
                asked.current++;
                open(v, startOf(v));
              }}
            >
              {videoLabel(v, playable)}
            </button>
          ))}
        </div>
      )}

      {(camera || ended || shown) && (
        <div ref={player} className={`print-player${full ? " print-player-full" : ""}`}>
          <div className="print-player-stage">
            {camera && print.printer_id && (
              <div className={live ? "print-player-live" : "print-player-live print-player-pip"}>
                <CameraView printerId={print.printer_id} controls={live && !swiped} ownFullscreen={false} title={print.printer_name} />
                {!live && (
                  <button className="print-player-return" onClick={goLive} aria-label="Back to live">
                    <span className="live-mark">Live</span>
                  </button>
                )}
              </div>
            )}
            {shown && !problem && (
              <video
                key={`${shown.video.url}#${shown.n}`}
                ref={element}
                src={shown.video.url}
                muted
                playsInline
                preload="metadata"
                aria-label={shown.video.kind === "timelapse" ? "Timelapse" : "Recording"}
                onClick={togglePlay}
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  setDuration(el.duration);
                  if (el.videoWidth > 0 && el.videoHeight > 0) setVideoPicture(el.videoWidth / el.videoHeight);
                  el.playbackRate = speed;
                  // The bar may have moved on while it was opening.
                  const at = wanted ?? shown.at;
                  if (at !== null) el.currentTime = secondsAt(at, el.duration, spanOf(shown.video, el.duration));
                  void el.play().catch(() => {});
                }}
                onTimeUpdate={(e) => {
                  if (!e.currentTarget.seeking) setSeconds(e.currentTarget.currentTime);
                }}
                onSeeked={(e) => {
                  setSeconds(e.currentTarget.currentTime);
                  setWanted(null);
                }}
                onWaiting={() => setBusy(true)}
                onCanPlay={() => setBusy(false)}
                onPlaying={() => setBusy(false)}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => void reachedEnd()}
                onError={() => void failed()}
              />
            )}
            {lens && !waiting && !ended && !problem && (
              <PlayerCompare
                view={lens}
                what={file}
                missing={noModel(print)}
                swipe={swipe}
                onSwipe={onSwipe}
                moment={moment}
                course={course}
              />
            )}
            {shown && busy && !problem && (
              <p className="print-player-note" role="status">
                {duration > 0
                  ? "Loading…"
                  : shown.video.files > 20
                    ? `Opening the recording. The printer keeps it in ${shown.video.files} pieces, so this can take about 30 seconds.`
                    : "Opening the video…"}
              </p>
            )}
            {shown && problem && (
              <div className="print-player-note" role="alert">
                <p>{problem}</p>
                <button className="btn-sm" onClick={() => void tryAgain()}>
                  Try again
                </button>
              </div>
            )}
            {ended && (
              <div className="print-player-note" role="status">
                <p>The print has ended.</p>
                {playable[0] && (
                  <button className="btn-sm" onClick={() => open(playable[0], startOf(playable[0]))}>
                    Watch the recording
                  </button>
                )}
              </div>
            )}
          </div>
          {!ended && (
            <div className="print-player-controls">
              {timeline && (
                <TimeBar
                  timeline={timeline}
                  value={live ? (wanted ?? timeline.to) : position}
                  marks={clocked ? places.map((p) => p.at) : undefined}
                  label={label}
                  onPick={pick}
                  onStep={stepBy}
                />
              )}
              <div className="print-player-buttons">
                {shown && (
                  <button className="btn-sm btn-ghost btn-icon" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
                    <Icon name={playing ? "pause" : "play"} />
                  </button>
                )}
                {camera && (
                  <button className={`btn-sm btn-ghost live-mark${live ? "" : " live-mark-off"}`} onClick={goLive} aria-pressed={live}>
                    Live
                  </button>
                )}
                {shown && <span className="print-player-time">{label(position)}</span>}
                <span className="print-player-gap" />
                {shown && (
                  <button className="btn-sm btn-ghost" onClick={nextSpeed} aria-label={`Speed: ${speed} times`}>
                    {speed}×
                  </button>
                )}
                {!full && !beside && (
                  <button className="btn-sm btn-ghost btn-icon print-player-wider" onClick={toggleWide} aria-label="Larger" aria-pressed={wide}>
                    <Icon name={wide ? "shrink" : "expand"} />
                  </button>
                )}
                {canFill && (
                  <button className="btn-sm btn-ghost btn-icon" onClick={toggleFull} aria-label={full ? "Leave full screen" : "Full screen"}>
                    <Icon name={full ? "minimize" : "maximize"} />
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {places.length > 0 && !ended && (
        <div className="print-video-facts">
          {places.length === 1 ? (
            <button className="btn-sm" onClick={() => watchPlace(places[0].at)}>
              Go to {places[0].name}
            </button>
          ) : (
            <>
              <button className="btn-sm" disabled={!around.previous} onClick={() => around.previous && watchPlace(around.previous.at)}>
                Previous
              </button>
              <button className="btn-sm" disabled={!around.next} onClick={() => around.next && watchPlace(around.next.at)}>
                Next
              </button>
            </>
          )}
          <span className="hint">
            <span className="time-bar-mark-key" aria-hidden />
            {around.current
              ? `Printed over air: ${around.current.label}`
              : places.length === 1
                ? "Printed over air, marked on the bar"
                : `Printed over air in ${places.length} places, marked on the bar`}
          </span>
        </div>
      )}

      {recordings && !list && !error && (
        <p className="hint" role="status">
          Checking {name} for a recording…
        </p>
      )}
      {recordings && !list && error && (
        <div className="print-video-facts">
          <button className="btn-sm" onClick={() => void load()}>
            Try again
          </button>
          <span className="login-error">{error}</span>
        </div>
      )}
      {camera && recording && (
        <p className="hint">
          Drag the bar to go back in time. {name} saves its recording every 5 minutes or so, so the last few minutes can't be
          replayed yet.
        </p>
      )}
      {list && list.videos.length === 0 && (
        <p className="hint">
          {list.note === "cant_tell"
            ? `${name} no longer has this print's file, so FarmSlicer can't match a video to this print.`
            : camera && young
              ? `You can go back in time once ${name} has saved the first piece of its recording, about 5 minutes into the print.`
              : `${name} has no video of this print. Check that "Auto-record monitoring" is on in the printer's camera settings. When its storage is full, the printer replaces its oldest recordings. For a timelapse, turn on Timelapse when you print.`}
        </p>
      )}
      {chosen && (
        <div className="print-video-facts">
          <a className="btn-sm" href={`${chosen.url}&download=1`} download>
            <Icon name="download" /> Download ({formatSize(chosen.bytes)})
          </a>
          <span className="hint">{coverage(chosen, print)}</span>
        </div>
      )}
      {downloads.length > 0 && (
        <div className="print-video-facts">
          {downloads.map((v) => (
            <a key={v.key} className="btn-sm" href={`${v.url}&download=1`} download>
              <Icon name="download" /> {videoLabel(v, downloads)} ({formatSize(v.bytes)})
            </a>
          ))}
          <span className="hint">This printer records AVI files, which browsers can't play. Download them to watch them.</span>
        </div>
      )}
    </section>
  );
}
