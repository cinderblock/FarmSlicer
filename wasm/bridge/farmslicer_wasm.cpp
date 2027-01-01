// FarmSlicer WebAssembly engine: a small C ABI around the shared slicing
// pipeline (cxx/slice_core.cpp), driven from web/src/engine/worker.ts.
//
//   fs_version()      → JSON {engine, orca, threads, placement, plate, live, ...}
//   fs_slice(...)     → slice synchronously (single-threaded build, or the
//                       pthreads build when the caller wants to block)
//   fs_slice_start()  → pthreads build only: slice on a dedicated pthread,
//                       completion signalled through `state` (see below)
//   fs_set_options()  → how the next slice runs besides the config: where the
//                       parts go on the bed, a Bambu sliced project
//                       (.gcode.3mf), the thumbnail overlay
//   fs_stage_model()  → a plate's further models (index 1, 2, ...; the model
//                       passed to fs_slice is model 0), for the next slice
//   fs_cancel()       → abort the running slice at its next checkpoint
//   fs_free(p)        → free a buffer returned through an out-parameter
//
// Progress: Module.fsProgress(percent, message) if the host installed it.
// The live view: Module.fsLive(bytes), each frame of the slice's geometry
// as it's made (cxx/live_geometry.hpp), if the host installed it.
// The report out-parameter is JSON: {ok, cancelled, error, warnings[],
// stats{printTimeSec, filamentG, filamentMm, layers}, package}; `package` is
// the MEMFS path of the sliced project (the host reads and unlinks it) or
// null.

#include "slice_core.hpp"

#include <nlohmann/json.hpp>

#include <emscripten.h>
#ifdef __EMSCRIPTEN_PTHREADS__
#include <emscripten/eventloop.h>
#include <emscripten/proxying.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <climits>
#include <tbb/global_control.h>
#include <tbb/task_arena.h>
#endif

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>
#include <sys/stat.h>
#include <unistd.h>

namespace {

std::atomic<bool> g_cancel{false};
/// The host takes live frames (Module.fsLive), as found on the main runtime
/// thread when the slice was asked for.
std::atomic<bool> g_live{false};

/// How the next slice runs (fs_set_options); consumed by it.
struct NextSlice {
    farmslicer::core::Options options;
    /// Name of model 0 (a single-object file's object name).
    std::string model_name;
    /// Model 0's placement, without a plate.
    farmslicer::core::Placement placement;
    /// With a plate (or several): every model's name and the placements of
    /// its copies, each on its plate.
    bool has_plate = false;
    std::vector<std::string> names;
    std::vector<std::vector<farmslicer::core::Placement>> parts;
};
NextSlice g_next;
/// Models 1, 2, ... staged in MEMFS for the next slice (fs_stage_model).
std::vector<std::string> g_staged;
std::mutex g_options_mutex;
const char* const PACKAGE_PATH = "/tmp/out.gcode.3mf";

void ensure_runtime()
{
    static std::once_flag once;
    std::call_once(once, [] {
        ::mkdir("/tmp", 0777);
        ::mkdir("/data", 0777);
        // resources/info + resources/flush are preloaded into MEMFS.
        farmslicer::core::init_runtime("/resources", "/tmp");
    });
}

// ---- progress ----------------------------------------------------------------

EM_JS(void, fs_js_progress, (int percent, const char* msg), {
    try {
        if (typeof Module["fsProgress"] === "function")
            Module["fsProgress"](percent, msg ? UTF8ToString(msg) : "");
    } catch (e) {}
});

#ifdef __EMSCRIPTEN_PTHREADS__
// Module.fsProgress only exists on the main runtime thread (a pthread worker
// has its own, empty Module). Progress from any other thread is queued to the
// main runtime thread, fire-and-forget.
struct ProgressMsg { int percent; char text[1]; };
void progress_on_main(void* p)
{
    auto* m = static_cast<ProgressMsg*>(p);
    fs_js_progress(m->percent, m->text);
    std::free(m);
}
#endif

void progress(int percent, const std::string& msg)
{
    if (percent < 0) percent = 0;
    if (percent > 100) percent = 100;
#ifdef __EMSCRIPTEN_PTHREADS__
    if (!emscripten_is_main_runtime_thread()) {
        auto* m = static_cast<ProgressMsg*>(std::malloc(sizeof(ProgressMsg) + msg.size()));
        if (!m) return;
        m->percent = percent;
        std::memcpy(m->text, msg.c_str(), msg.size() + 1);
        if (!emscripten_proxy_async(emscripten_proxy_get_system_queue(), emscripten_main_runtime_thread_id(),
                                    progress_on_main, m))
            std::free(m);
        return;
    }
#endif
    fs_js_progress(percent, msg.c_str());
}

// ---- live view ---------------------------------------------------------------

// Module.fsLive(bytes) gets each frame of the live view
// (cxx/live_geometry.hpp) as a Uint8Array of its own (copied out of the
// heap, so the host can transfer it).
EM_JS(void, fs_js_live, (const uint8_t* data, size_t len), {
    try {
        if (typeof Module["fsLive"] === "function")
            Module["fsLive"](HEAPU8.slice(data, data + len));
    } catch (e) {}
});

bool live_wanted()
{
    return EM_ASM_INT({ return typeof Module["fsLive"] === "function" ? 1 : 0; }) != 0;
}

#ifdef __EMSCRIPTEN_PTHREADS__
struct LiveMsg { size_t len; uint8_t data[1]; };
void live_on_main(void* p)
{
    auto* m = static_cast<LiveMsg*>(p);
    fs_js_live(m->data, m->len);
    std::free(m);
}
#endif

void live_frame(const std::string& frame)
{
#ifdef __EMSCRIPTEN_PTHREADS__
    // Like progress: Module.fsLive lives on the main runtime thread.
    if (!emscripten_is_main_runtime_thread()) {
        auto* m = static_cast<LiveMsg*>(std::malloc(sizeof(LiveMsg) + frame.size()));
        if (!m) return;
        m->len = frame.size();
        std::memcpy(m->data, frame.data(), frame.size());
        if (!emscripten_proxy_async(emscripten_proxy_get_system_queue(), emscripten_main_runtime_thread_id(),
                                    live_on_main, m))
            std::free(m);
        return;
    }
#endif
    fs_js_live(reinterpret_cast<const uint8_t*>(frame.data()), frame.size());
}

// ---- report JSON -------------------------------------------------------------

std::string json_escape(const std::string& s)
{
    std::string out;
    out.reserve(s.size() + 8);
    for (unsigned char c : s) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof buf, "\\u%04x", c);
                out += buf;
            } else {
                out += char(c);
            }
        }
    }
    return out;
}

std::string build_report(const farmslicer::core::Outcome& o)
{
    std::string r = "{";
    r += std::string("\"ok\":") + (o.ok ? "true" : "false");
    r += std::string(",\"cancelled\":") + (o.cancelled ? "true" : "false");
    r += ",\"error\":" + (o.error.empty() ? std::string("null") : "\"" + json_escape(o.error) + "\"");
    r += ",\"warnings\":[";
    for (size_t i = 0; i < o.warnings.size(); ++i) {
        if (i) r += ",";
        r += "\"" + json_escape(o.warnings[i]) + "\"";
    }
    r += "]";
    char stats[256];
    std::snprintf(stats, sizeof stats,
                  ",\"stats\":{\"printTimeSec\":%.3f,\"filamentG\":%.4f,\"filamentMm\":%.3f,\"layers\":%u}",
                  o.print_time_sec, o.filament_used_g, o.filament_used_mm, o.layer_count);
    r += stats;
    r += ",\"plates\":" + std::to_string(o.plates);
    r += ",\"package\":" + (o.package_path.empty() ? std::string("null") : "\"" + json_escape(o.package_path) + "\"");
    r += "}";
    return r;
}

char* dup_cstr(const std::string& s)
{
    char* p = static_cast<char*>(std::malloc(s.size() + 1));
    if (p) std::memcpy(p, s.c_str(), s.size() + 1);
    return p;
}

std::string model_extension(const char* model_name)
{
    const std::string name = model_name ? model_name : "";
    const size_t dot = name.find_last_of('.');
    std::string ext = dot == std::string::npos ? "stl" : name.substr(dot + 1);
    for (char& c : ext) c = char(std::tolower(static_cast<unsigned char>(c)));
    if (ext.empty() || ext.size() > 8) ext = "stl";
    return ext;
}

// Returns 0 on success, 1 on error, 2 when cancelled.
int do_slice(const char* model_name, const uint8_t* model, int model_len,
             const char* config_json, int config_len,
             uint8_t** out_gcode, int* out_gcode_len, char** out_report)
{
    ensure_runtime();
    g_cancel.store(false);
    if (out_gcode) *out_gcode = nullptr;
    if (out_gcode_len) *out_gcode_len = 0;
    if (out_report) *out_report = nullptr;

    farmslicer::core::Outcome outcome;

    const std::string model_path = "/tmp/model_0." + model_extension(model_name);
    const std::string gcode_path = "/tmp/out.gcode";
    ::unlink(model_path.c_str());
    ::unlink(gcode_path.c_str());

    if (FILE* f = std::fopen(model_path.c_str(), "wb")) {
        const size_t wrote = model_len > 0 ? std::fwrite(model, 1, size_t(model_len), f) : 0;
        std::fclose(f);
        if (wrote != size_t(model_len)) outcome.error = "could not stage the model in memory";
    } else {
        outcome.error = "could not stage the model in memory";
    }

    NextSlice next;
    std::vector<std::string> staged;
    {
        std::lock_guard<std::mutex> lock(g_options_mutex);
        next = std::move(g_next);
        g_next = {};
        staged = std::move(g_staged);
        g_staged.clear();
    }
    ::unlink(PACKAGE_PATH);

    // The plate: model 0 from this call, the others as staged.
    std::vector<farmslicer::core::ModelInput> models;
    if (!next.has_plate) {
        farmslicer::core::ModelInput m{model_path, next.model_name, {}};
        if (next.placement.set) m.parts.push_back(next.placement);
        models.push_back(std::move(m));
    } else {
        for (size_t i = 0; i < next.parts.size(); ++i) {
            const std::string path = i == 0 ? model_path : (i < staged.size() ? staged[i] : std::string());
            if (path.empty()) {
                if (outcome.error.empty()) outcome.error = "model " + std::to_string(i) + " of the plate was not staged";
                break;
            }
            models.push_back({path, i < next.names.size() ? next.names[i] : std::string(), next.parts[i]});
        }
    }

    if (outcome.error.empty()) {
        farmslicer::core::Callbacks cb;
        cb.progress = [](int percent, const std::string& message) { progress(percent, message); };
        cb.cancelled = []() { return g_cancel.load(); };
        if (g_live) cb.geometry = live_frame;
        outcome = farmslicer::core::slice_models(
            models, std::string(config_json ? config_json : "", config_len > 0 ? size_t(config_len) : 0),
            gcode_path, cb, next.options);
    }
    ::unlink(model_path.c_str());
    for (const std::string& p : staged)
        if (!p.empty()) ::unlink(p.c_str());

    if (outcome.ok) {
        // Read the G-code straight into the output buffer, then drop the
        // MEMFS file so peak memory stays ~2x the G-code size.
        FILE* f = std::fopen(outcome.gcode_path.c_str(), "rb");
        if (!f) {
            outcome.ok = false;
            outcome.error = "G-code export produced no file";
        } else {
            std::fseek(f, 0, SEEK_END);
            const long sz = std::ftell(f);
            std::fseek(f, 0, SEEK_SET);
            uint8_t* buf = sz > 0 ? static_cast<uint8_t*>(std::malloc(size_t(sz))) : nullptr;
            const size_t got = buf ? std::fread(buf, 1, size_t(sz), f) : 0;
            std::fclose(f);
            if (!buf || got != size_t(sz)) {
                std::free(buf);
                outcome.ok = false;
                outcome.error = "could not read the exported G-code";
            } else if (out_gcode) {
                *out_gcode = buf;
                *out_gcode_len = int(sz);
            } else {
                std::free(buf);
            }
        }
        ::unlink(outcome.gcode_path.c_str());
    }
    // Later plates' G-code went into the package.
    for (unsigned p = 2; p <= outcome.plates; ++p)
        ::unlink(farmslicer::core::plate_gcode_path(gcode_path, p).c_str());

    if (out_report) *out_report = dup_cstr(build_report(outcome));
    return outcome.ok ? 0 : (outcome.cancelled ? 2 : 1);
}

#ifdef __EMSCRIPTEN_PTHREADS__
EM_JS(int, fs_js_thread_count, (), { return fsThreadCount(); });

int engine_threads()
{
    static int n = 0;
    if (n == 0) {
        // With pthreads, Emscripten's keepRuntimeAlive() is a counter even with
        // EXIT_RUNTIME=0: once a proxied call / mailbox callback finishes on the
        // main runtime thread with the counter at 0, the runtime "exits" and
        // terminates every pthread — the slice silently hangs. The engine lives
        // as long as its host keeps the instance; hold one keepalive forever.
        emscripten_runtime_keepalive_push();
        n = fs_js_thread_count();
        if (n < 2) n = 2;
        // The slicing pthread + (n-1) TBB workers, all from the pre-created pool.
        static tbb::global_control* control =
            new tbb::global_control(tbb::global_control::max_allowed_parallelism, size_t(n));
        (void)control;
    }
    return n;
}

struct StartArgs {
    std::string model_name;
    const uint8_t* model;
    int model_len;
    std::string config_json;
    uint8_t** out_gcode;
    int* out_gcode_len;
    char** out_report;
    int32_t* state;
};

void* slice_thread_main(void* p)
{
    auto* a = static_cast<StartArgs*>(p);
    // An arena of our own size. libslic3r first waits until as many threads
    // have checked in as the arena holds (name_tbb_thread_pool_threads_set_locale),
    // and the default arena holds the computer's: with more than our cap of 16,
    // the rest never came and the slice hung.
    tbb::task_arena arena(engine_threads());
    const int rc = arena.execute([&] {
        return do_slice(a->model_name.c_str(), a->model, a->model_len,
                        a->config_json.data(), int(a->config_json.size()),
                        a->out_gcode, a->out_gcode_len, a->out_report);
    });
    __atomic_store_n(&a->state[1], rc, __ATOMIC_SEQ_CST);
    __atomic_store_n(&a->state[0], 1, __ATOMIC_SEQ_CST);
    emscripten_futex_wake(&a->state[0], INT_MAX);
    delete a;
    return nullptr;
}
#endif

// A placement from JSON {rotation: [9], offset: [2]}; throws when malformed.
farmslicer::core::Placement parse_placement(const nlohmann::json& p)
{
    farmslicer::core::Placement out;
    const auto& rotation = p.at("rotation");
    const auto& offset = p.at("offset");
    if (rotation.size() != 9 || offset.size() != 2) throw std::runtime_error("malformed placement");
    for (int i = 0; i < 9; ++i) out.rotation[i] = rotation.at(i).get<double>();
    for (int i = 0; i < 2; ++i) out.offset[i] = offset.at(i).get<double>();
    out.set = true;
    return out;
}

} // namespace

extern "C" {

EMSCRIPTEN_KEEPALIVE const char* fs_version()
{
    static const std::string v = std::string("{\"engine\":\"farmslicer\",\"orca\":\"") + FS_ORCA_VERSION +
#ifdef FS_ENGINE_THREADS
        "\",\"threads\":true"
#else
        "\",\"threads\":false"
#endif
        // fs_set_options takes a placement (hosts refuse to slice a placed
        // model with an engine that would ignore it), and a plate of several
        // parts with fs_stage_model for the further models, and several
        // plates (`plates`; their G-code goes into the package).
        ",\"placement\":true,\"plate\":true,\"plates\":true,\"height_changes\":true,\"height_change_plates\":true,\"live\":true}";
    return v.c_str();
}

EMSCRIPTEN_KEEPALIVE int fs_slice(const char* model_name, const uint8_t* model, int model_len,
                                  const char* config_json, int config_len,
                                  uint8_t** out_gcode, int* out_gcode_len, char** out_report)
{
    g_live.store(live_wanted());
#ifdef __EMSCRIPTEN_PTHREADS__
    // Called ON the main runtime thread of the pthreads build: that thread is
    // blocked for the whole call, and a pthread whose creation is requested by
    // another pthread only starts once the main runtime thread returns to its
    // event loop, so TBB work that waits for its workers could deadlock. Run
    // serially; parallel slicing goes through fs_slice_start().
    if (emscripten_is_main_runtime_thread()) {
        engine_threads();
        tbb::task_arena serial(1);
        return serial.execute([&] {
            return do_slice(model_name, model, model_len, config_json, config_len,
                            out_gcode, out_gcode_len, out_report);
        });
    }
#endif
    return do_slice(model_name, model, model_len, config_json, config_len,
                    out_gcode, out_gcode_len, out_report);
}

// Options for the next fs_slice / fs_slice_start, as JSON:
// {package: bool, printer_model_id, model_name, label, logo_width,
// logo_height, placement: {rotation: [9], offset: [2]} | null,
// plate: {objects: [{model, placement?}]} | null,
// plates: [{objects: [...]}, ...] | null, models: [{name}]}, plus the logo
// as RGBA (rows top-down; may be null). With a plate, `model` indexes the
// job's models (0 = the one passed to fs_slice, the others staged with
// fs_stage_model) and `placement` is ignored; `plates` (several plates,
// which need `package`) wins over `plate`. Returns 0, or 1 when the JSON
// doesn't parse, a placement or a plate is malformed or the logo size
// doesn't match.
EMSCRIPTEN_KEEPALIVE int fs_set_options(const char* json, int json_len, const uint8_t* logo, int logo_len)
{
    NextSlice n;
    farmslicer::core::Options& o = n.options;
    try {
        const auto j = nlohmann::json::parse(std::string(json ? json : "", json_len > 0 ? size_t(json_len) : 0));
        if (j.value("package", false)) o.package_path = PACKAGE_PATH;
        o.printer_model_id = j.value("printer_model_id", std::string());
        if (const auto hc = j.find("height_changes"); hc != j.end() && hc->is_array())
            for (const auto& c : *hc) {
                farmslicer::core::HeightChange h;
                h.z = c.at("z").get<double>();
                const std::string kind = c.value("kind", std::string("filament"));
                h.kind = kind == "pause" ? farmslicer::core::HeightChange::Pause
                       : kind == "swap"  ? farmslicer::core::HeightChange::Swap
                                         : farmslicer::core::HeightChange::Filament;
                h.filament = c.value("filament", 1);
                h.plate = c.value("plate", 0);
                o.height_changes.push_back(h);
            }
        n.model_name = j.value("model_name", std::string());
        o.overlay.label = j.value("label", std::string());
        o.overlay.logo_width = j.value("logo_width", 0u);
        o.overlay.logo_height = j.value("logo_height", 0u);
        if (const auto p = j.find("placement"); p != j.end() && !p->is_null()) n.placement = parse_placement(*p);
        std::vector<nlohmann::json> plates;
        if (const auto list = j.find("plates"); list != j.end() && list->is_array() && !list->empty())
            for (const auto& plate : *list) plates.push_back(plate);
        else if (const auto plate = j.find("plate"); plate != j.end() && !plate->is_null())
            plates.push_back(*plate);
        if (plates.size() > 1 && o.package_path.empty()) return 1;
        if (!plates.empty()) {
            if (const auto models = j.find("models"); models != j.end() && models->is_array())
                for (const auto& m : *models) n.names.push_back(m.value("name", std::string()));
            for (size_t index = 0; index < plates.size(); ++index) {
                const auto& objects = plates[index].at("objects");
                if (objects.empty()) return 1;
                for (const auto& obj : objects) {
                    const size_t model = obj.at("model").get<size_t>();
                    if (model >= 1000) return 1;
                    if (n.parts.size() <= model) n.parts.resize(model + 1);
                    farmslicer::core::Placement p;
                    if (const auto pl = obj.find("placement"); pl != obj.end() && !pl->is_null()) p = parse_placement(*pl);
                    p.plate = unsigned(index);
                    n.parts[model].push_back(p);
                }
            }
            // A lone unplaced part on a lone plate is centred (an empty
            // list); every model must be on a plate.
            for (auto& parts : n.parts) {
                if (parts.empty()) return 1;
                if (parts.size() == 1 && !parts[0].set && plates.size() == 1) parts.clear();
            }
            if (n.names.empty() && !n.model_name.empty()) n.names.push_back(n.model_name);
            n.has_plate = true;
        }
    } catch (...) {
        return 1;
    }
    if (logo && logo_len > 0) {
        if (size_t(logo_len) != size_t(o.overlay.logo_width) * o.overlay.logo_height * 4) return 1;
        o.overlay.logo_rgba.assign(logo, logo + logo_len);
    }
    std::lock_guard<std::mutex> lock(g_options_mutex);
    g_next = std::move(n);
    return 0;
}

// Stage model `index` (1, 2, ...) of the next slice's plate in MEMFS: the
// bytes are copied, so the caller may free them. Returns 0, or 1 when the
// index is out of range or the file can't be written.
EMSCRIPTEN_KEEPALIVE int fs_stage_model(int index, const char* name, const uint8_t* data, int len)
{
    ensure_runtime();
    if (index < 1 || index >= 1000 || len < 0) return 1;
    const std::string path = "/tmp/model_" + std::to_string(index) + "." + model_extension(name);
    FILE* f = std::fopen(path.c_str(), "wb");
    if (!f) return 1;
    const size_t wrote = len > 0 ? std::fwrite(data, 1, size_t(len), f) : 0;
    std::fclose(f);
    if (wrote != size_t(len)) {
        ::unlink(path.c_str());
        return 1;
    }
    std::lock_guard<std::mutex> lock(g_options_mutex);
    if (g_staged.size() <= size_t(index)) g_staged.resize(size_t(index) + 1);
    g_staged[size_t(index)] = path;
    return 0;
}

EMSCRIPTEN_KEEPALIVE void fs_cancel() { g_cancel.store(true); }

EMSCRIPTEN_KEEPALIVE void fs_free(void* p) { std::free(p); }

#ifdef __EMSCRIPTEN_PTHREADS__
// Same arguments as fs_slice plus `state` (2 x int32, 4-byte aligned, in the
// shared heap). Returns 0 once the slicing pthread is running. When it
// finishes, the out-params are written, state[1] holds fs_slice's return code
// and state[0] flips 0 -> 1 with a futex wake, so the host can
// Atomics.waitAsync on it. The model buffer and the out-param slots must stay
// valid until then. One slice at a time.
EMSCRIPTEN_KEEPALIVE int fs_slice_start(const char* model_name, const uint8_t* model, int model_len,
                                        const char* config_json, int config_len,
                                        uint8_t** out_gcode, int* out_gcode_len, char** out_report,
                                        int32_t* state)
{
    ensure_runtime();
    engine_threads();
    g_live.store(live_wanted());
    state[0] = 0;
    state[1] = -1;
    auto* a = new StartArgs{model_name ? model_name : "", model, model_len,
                            std::string(config_json ? config_json : "", config_len > 0 ? size_t(config_len) : 0),
                            out_gcode, out_gcode_len, out_report, state};
    pthread_attr_t attr;
    pthread_attr_init(&attr);
    pthread_attr_setstacksize(&attr, 64u * 1024u * 1024u);
    pthread_attr_setdetachstate(&attr, PTHREAD_CREATE_DETACHED);
    pthread_t t;
    const int err = pthread_create(&t, &attr, slice_thread_main, a);
    pthread_attr_destroy(&attr);
    if (err != 0) {
        delete a;
        return err;
    }
    return 0;
}

EMSCRIPTEN_KEEPALIVE int fs_thread_count(void) { return engine_threads(); }
#endif

} // extern "C"
