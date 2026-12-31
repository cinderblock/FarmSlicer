//! What FarmSlicer knows without a server around it: profiles, sliced
//! packages, the G-code check, which printer and which trays suit a plate.
//! No network, no database, no clock. The server uses it, and so does the
//! demo, compiled to WebAssembly (crates/demo).

pub mod gcode;
pub mod job;
pub mod matching;
pub mod nozzles;
pub mod package;
pub mod placement;
pub mod printer;
pub mod profiles;
pub mod specialty;
