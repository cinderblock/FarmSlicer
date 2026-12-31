//! What gets sent to a printer: a sliced project (`.gcode.3mf`, one or more
//! plates) or plain G-code, and what each plate in it needs (printer model,
//! nozzle, filaments, time) and looks like (thumbnail). Bambu printers take
//! the project; other firmware takes one plate's G-code, which a project
//! sliced for it gives up (`plate_gcode`).
//!
//! Jobs sliced here and sliced files uploaded from any slicer both end up as
//! a [`Package`] stored on the job (`jobs.package_path` + `package_json`).

pub mod bambu;
pub mod gcode;
pub mod zipcheck;

use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// The file format of a package.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum PackageFormat {
    /// A sliced project (`.gcode.3mf`): Bambu's format, which OrcaSlicer
    /// writes for any printer (FarmSlicer does for jobs with several
    /// plates). Packages recorded before plain G-code existed carry no
    /// format: they are all this.
    #[default]
    Bambu3mf,
    /// Plain G-code: one plate.
    Gcode,
}

impl PackageFormat {
    /// File name extension, with its dot.
    pub fn extension(self) -> &'static str {
        match self {
            PackageFormat::Bambu3mf => ".gcode.3mf",
            PackageFormat::Gcode => ".gcode",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            PackageFormat::Bambu3mf => "a sliced Bambu project (.gcode.3mf)",
            PackageFormat::Gcode => "plain G-code",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FilamentUse {
    /// 1-based filament number in the project (`ams_mapping` index + 1).
    pub id: u32,
    pub material: String,
    /// `#RRGGBB`
    pub color: String,
    /// Bambu filament id (`GFA00`), empty for custom filaments.
    pub filament_id: String,
    pub used_g: f64,
    pub used_m: f64,
    /// The nozzle it prints from on dual-nozzle printers (H2D), as the
    /// slicer assigned it (slice_info `filament_maps`): 1 left, 2 right.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nozzle: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Plate {
    /// 1-based, as in `Metadata/plate_N.gcode`; always 1 for plain G-code.
    pub index: u32,
    /// Bambu model id the plate was sliced for (`BL-P001`, `C12`, `N1`, ...).
    pub printer_model_id: Option<String>,
    /// The printer model the plate was sliced for, as the slicer's profile
    /// names it (`printer_model`: "Voron 2.4 350", "MK4S", ...).
    #[serde(default)]
    pub printer_model: Option<String>,
    pub nozzle_diameters: Option<String>,
    pub print_time_sec: Option<f64>,
    pub weight_g: Option<f64>,
    pub filaments: Vec<FilamentUse>,
    pub has_thumbnail: bool,
    /// Upper-case hex MD5 of the plate's G-code.
    pub gcode_md5: String,
    /// The build plate it was sliced for (`curr_bed_type`), when known.
    #[serde(default)]
    pub bed_type: Option<String>,
    /// What the G-code check found (crates/core/src/gcode/), once it has run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<crate::gcode::PlateCheck>,
    /// The objects on the plate, one name per copy, when the package says
    /// (slice_info.config); empty for plain G-code.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub objects: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Package {
    #[serde(default)]
    pub format: PackageFormat,
    /// Only plates that carry G-code, in index order.
    pub plates: Vec<Plate>,
}

impl Package {
    pub fn plate(&self, index: u32) -> Option<&Plate> {
        self.plates.iter().find(|p| p.index == index)
    }

    /// A job's own G-code: where its comments are silent, what the slicer
    /// reported stands (the check raises it if the G-code takes more, never
    /// lowers it).
    pub fn fill_in(&mut self, print_time_sec: Option<f64>, filament_used_g: Option<f64>) {
        let [plate] = self.plates.as_mut_slice() else { return };
        plate.print_time_sec = plate.print_time_sec.or(print_time_sec.filter(|t| *t > 0.0));
        plate.weight_g = plate.weight_g.or(filament_used_g.filter(|g| *g > 0.0));
    }

    /// Print time over every plate (the G-code check's where it ran).
    pub fn total_time_sec(&self) -> f64 {
        self.plates.iter().filter_map(crate::gcode::effective_time).sum()
    }

    /// Filament over every plate (the G-code check's where it ran).
    pub fn total_grams(&self) -> f64 {
        self.plates
            .iter()
            .map(|p| p.check.as_ref().map(|c| c.grams).or(p.weight_g).unwrap_or(0.0))
            .sum()
    }
}

impl Plate {
    /// Sliced for another make's firmware (a project's plate that names a
    /// printer model that isn't Bambu's and no Bambu model id). Plates that
    /// say neither count as Bambu's, as they always have.
    pub fn for_other_firmware(&self) -> bool {
        self.printer_model_id.as_deref().is_none_or(str::is_empty)
            && self.printer_model.as_deref().is_some_and(|m| !m.is_empty() && !m.starts_with("Bambu Lab"))
    }
}

/// The largest plate G-code we read: a day-long print is ~50 MB.
pub const MAX_GCODE_BYTES: u64 = 2 << 30;

/// A picture and its MIME type.
pub struct Image {
    pub bytes: Vec<u8>,
    pub content_type: &'static str,
}

/// Which format the file at `path` is, from its first bytes.
pub fn sniff(path: &Path) -> Result<PackageFormat, String> {
    let mut magic = [0u8; 4];
    let mut file = std::fs::File::open(path).map_err(|e| format!("can't open the file: {e}"))?;
    let n = file.read(&mut magic).map_err(|e| format!("can't read the file: {e}"))?;
    Ok(if n == 4 && magic == *b"PK\x03\x04" { PackageFormat::Bambu3mf } else { PackageFormat::Gcode })
}

/// Read a package from disk, whichever format it is. Errors are messages
/// for the uploader.
pub fn inspect(path: &Path) -> Result<Package, String> {
    match sniff(path)? {
        PackageFormat::Bambu3mf => bambu::inspect(path),
        PackageFormat::Gcode => gcode::inspect(path),
    }
}

/// Plate `index`'s G-code on its own: the file itself for plain G-code,
/// the plate's entry of a project (re-verified: the file is read again).
pub fn plate_gcode(path: &Path, format: PackageFormat, index: u32) -> Result<Vec<u8>, String> {
    match format {
        PackageFormat::Gcode => std::fs::read(path).map_err(|e| format!("can't read the package: {e}")),
        PackageFormat::Bambu3mf => bambu::plate_gcode(path, index),
    }
}

/// The plate's preview image, if the package has one.
pub fn thumbnail(path: &Path, format: PackageFormat, index: u32) -> Option<Image> {
    match format {
        PackageFormat::Bambu3mf => {
            bambu::thumbnail(path, index).map(|bytes| Image { bytes, content_type: "image/png" })
        }
        PackageFormat::Gcode => gcode::thumbnail(path),
    }
}
