//! Printers of every make: the vendor-neutral commands the rest of the
//! server uses. The protocols, what each can do and the status they report
//! are `farmslicer_core::printer`. Each protocol's driver lives in its own module (`crate::bambu`, ...)
//! and plugs into [`PrinterHub`].

pub mod http;
pub mod hub;
pub mod tls;

pub use hub::{CommandError, DriverHandle, PrinterHub};
pub use farmslicer_core::printer::*;

/// A speed change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Speed {
    Level(u8),
    Percent(u16),
}

/// What can be asked of a printer, whatever its make.
#[derive(Debug, Clone, PartialEq)]
pub enum Command {
    Pause,
    Resume,
    Stop,
    Speed(Speed),
    /// Target temperatures in °C; 0 switches a heater off.
    Heat { nozzle: i64, bed: i64 },
}
