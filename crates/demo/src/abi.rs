//! How JavaScript calls [`crate::call`]: it asks for room, writes the JSON
//! there, calls, and reads the answer from where the result says. Every
//! buffer is one Rust allocation of exactly its length, freed with
//! [`demo_free`].

/// Room for `len` bytes.
#[unsafe(no_mangle)]
pub extern "C" fn demo_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` are a buffer from [`demo_alloc`] or [`demo_call`] that
/// hasn't been freed.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn demo_free(ptr: *mut u8, len: usize) {
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

/// Answer the JSON in a buffer of [`demo_alloc`] (freed here). The result
/// is the answer's address (low 32 bits) and length (high 32 bits).
///
/// # Safety
/// As [`demo_free`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn demo_call(ptr: *mut u8, len: usize) -> u64 {
    let ask = unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) };
    let answer = crate::call(&ask).into_boxed_slice();
    let len = answer.len() as u64;
    let ptr = Box::into_raw(answer).cast::<u8>() as usize as u64;
    (len << 32) | (ptr & 0xffff_ffff)
}
