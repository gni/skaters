pub(crate) const MAX_TILE_BYTES: usize = 512 * 1024;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";

pub(crate) fn validate_coordinates(z: u32, x: u32, y: u32) -> Result<(), &'static str> {
    if z > 19 || x >= (1u32 << z) || y >= (1u32 << z) {
        return Err("Invalid tile coordinates");
    }
    Ok(())
}

pub(crate) fn tms_row(z: u32, x: u32, y: u32) -> Result<u32, &'static str> {
    validate_coordinates(z, x, y)?;
    Ok((1u32 << z) - 1 - y)
}

/// Bounded PNG header validation; the renderer remains responsible for decoding.
pub(crate) fn validate_png(bytes: &[u8]) -> Result<(), &'static str> {
    if !(33..=MAX_TILE_BYTES).contains(&bytes.len()) || !bytes.starts_with(PNG_SIGNATURE)
        || &bytes[8..16] != b"\x00\x00\x00\x0dIHDR" {
        return Err("Invalid map tile");
    }
    let width = u32::from_be_bytes(bytes[16..20].try_into().map_err(|_| "Invalid map tile")?);
    let height = u32::from_be_bytes(bytes[20..24].try_into().map_err(|_| "Invalid map tile")?);
    if !(1..=512).contains(&width) || !(1..=512).contains(&height) {
        return Err("Invalid map tile dimensions");
    }
    Ok(())
}
