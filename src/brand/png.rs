//! Decode bounded PNG marks and emit a metadata-free RGBA PNG.
use anyhow::{Context, Result, ensure};
use flate2::{Decompress, FlushDecompress, Status};
use png::{BitDepth, ColorType, DecodeOptions, Decoder, Encoder, Limits, Transformations};
use std::io::Cursor;

const MAX_DIMENSION: u32 = 512;
const DECODE_LIMIT: usize = 4 * 1024 * 1024;

pub(super) fn normalize(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut input = Cursor::new(bytes);
    let mut options = DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    options.set_ignore_text_chunk(true);
    options.set_ignore_iccp_chunk(true);
    let mut decoder = Decoder::new_with_options(&mut input, options);
    decoder.set_limits(Limits {
        bytes: DECODE_LIMIT,
    });
    let header = decoder.read_header_info()?;
    let (width, height) = (header.width, header.height);
    ensure!(
        (1..=MAX_DIMENSION).contains(&width) && (1..=MAX_DIMENSION).contains(&height),
        "PNG dimensions must be 1–512 pixels"
    );
    validate_image_data(bytes, header)?;
    // Keep indexed samples until we can check them against their palette.
    // The decoder's expansion otherwise substitutes black for invalid indices.
    if header.color_type != ColorType::Indexed {
        decoder.set_transformations(Transformations::STRIP_16 | Transformations::ALPHA);
    }
    let mut reader = decoder.read_info()?;
    let size = reader
        .output_buffer_size()
        .context("invalid PNG image size")?;
    ensure!(
        size <= (MAX_DIMENSION * MAX_DIMENSION * 4) as usize,
        "invalid PNG image size"
    );
    let mut pixels = vec![0; size];
    let frame = reader.next_frame(&mut pixels)?;
    ensure!(
        frame.width == width && frame.height == height,
        "invalid PNG image dimensions"
    );
    let pixels = &pixels[..frame.buffer_size()];
    let rgba = match frame.color_type {
        ColorType::Indexed => indexed_rgba(&frame, pixels, reader.info())?,
        ColorType::GrayscaleAlpha => pixels
            .chunks_exact(2)
            .flat_map(|p| [p[0], p[0], p[0], p[1]])
            .collect(),
        ColorType::Rgba => pixels.to_vec(),
        _ => anyhow::bail!("invalid PNG color type"),
    };
    reader.finish()?;
    drop(reader);
    ensure!(input.position() == bytes.len() as u64, "invalid PNG ending");

    let mut output = Vec::new();
    let mut encoder = Encoder::new(&mut output, width, height);
    encoder.set_color(ColorType::Rgba);
    encoder.set_depth(BitDepth::Eight);
    let mut writer = encoder.write_header()?;
    writer.write_image_data(&rgba)?;
    writer.finish()?;
    Ok(output)
}

// The PNG decoder tolerates some malformed ancillary chunks and incomplete or
// trailing zlib data. Keep the mark's strict validation before decoding pixels.
// The decoder verifies chunk checksums and handles filters and interlacing.
fn validate_image_data(bytes: &[u8], header: &png::Info<'_>) -> Result<()> {
    let mut rest = &bytes[8..]; // The decoder has verified the signature and header.
    let mut palette = None;
    let mut transparency = false;
    let mut image_data = false;
    let mut compressed = Vec::new();
    while !rest.is_empty() {
        ensure!(rest.len() >= 12, "truncated PNG chunk");
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        ensure!(len <= rest.len() - 12, "truncated PNG chunk");
        let kind = &rest[4..8];
        ensure!(
            kind.iter().all(u8::is_ascii_alphabetic) && kind[2].is_ascii_uppercase(),
            "invalid PNG chunk name"
        );
        match kind {
            b"PLTE" => {
                ensure!(
                    palette.is_none()
                        && !transparency
                        && !image_data
                        && len > 0
                        && len <= 768
                        && len % 3 == 0
                        && !matches!(
                            header.color_type,
                            ColorType::Grayscale | ColorType::GrayscaleAlpha
                        ),
                    "invalid PNG palette"
                );
                palette = Some(len / 3);
            }
            b"tRNS" => {
                ensure!(!transparency && !image_data, "invalid PNG transparency");
                ensure!(
                    match header.color_type {
                        ColorType::Grayscale => matches!(len, 0 | 2),
                        ColorType::Rgb => matches!(len, 0 | 6),
                        ColorType::Indexed => palette.is_some_and(|entries| len <= entries),
                        _ => len == 0,
                    },
                    "invalid PNG transparency"
                );
                transparency = true;
            }
            b"IDAT" => {
                image_data = true;
                compressed.extend_from_slice(&rest[8..8 + len]);
            }
            _ => {}
        }
        rest = &rest[len + 12..];
    }
    if header.color_type == ColorType::Indexed {
        ensure!(
            palette.is_some_and(|entries| entries <= 1 << header.bit_depth as usize),
            "invalid indexed PNG palette"
        );
    }
    let expected = if header.interlaced {
        [
            (0, 0, 8, 8),
            (4, 0, 8, 8),
            (0, 4, 4, 8),
            (2, 0, 4, 4),
            (0, 2, 2, 4),
            (1, 0, 2, 2),
            (0, 1, 1, 2),
        ]
        .into_iter()
        .map(|(x, y, dx, dy)| {
            let width = header.width.saturating_sub(x).div_ceil(dx);
            let height = header.height.saturating_sub(y).div_ceil(dy);
            if width == 0 {
                0
            } else {
                header.raw_row_length_from_width(width) * height as usize
            }
        })
        .sum()
    } else {
        header.raw_bytes()
    };
    let mut decoded = vec![0; expected + 1];
    let mut zlib = Decompress::new(true);
    ensure!(
        zlib.decompress(&compressed, &mut decoded, FlushDecompress::Finish)? == Status::StreamEnd
            && zlib.total_in() == compressed.len() as u64
            && zlib.total_out() == expected as u64,
        "invalid PNG compressed image data"
    );
    Ok(())
}

fn indexed_rgba(frame: &png::OutputInfo, pixels: &[u8], info: &png::Info<'_>) -> Result<Vec<u8>> {
    let palette = info.palette.as_deref().context("missing PNG palette")?;
    let alpha = info.trns.as_deref().unwrap_or_default();
    let depth = frame.bit_depth as usize;
    let mask = (1u16 << depth) - 1;
    let mut rgba = Vec::with_capacity((frame.width * frame.height * 4) as usize);
    for row in pixels.chunks_exact(frame.line_size) {
        for x in 0..frame.width as usize {
            let bit = x * depth;
            let index = (u16::from(row[bit / 8] >> (8 - depth - bit % 8)) & mask) as usize;
            let rgb = palette
                .get(index * 3..index * 3 + 3)
                .context("PNG palette index out of range")?;
            rgba.extend_from_slice(rgb);
            rgba.push(alpha.get(index).copied().unwrap_or(255));
        }
    }
    Ok(rgba)
}

#[cfg(test)]
pub(super) fn test_image() -> Vec<u8> {
    let mut image = Vec::new();
    let mut encoder = Encoder::new(&mut image, 2, 1);
    encoder.set_color(ColorType::Rgba);
    encoder
        .add_text_chunk("Comment".into(), "discard me".into())
        .unwrap();
    let mut writer = encoder.write_header().unwrap();
    writer
        .write_image_data(&[255, 0, 0, 255, 0, 0, 255, 128])
        .unwrap();
    writer.finish().unwrap();
    image
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn png_checks_dimensions_checksums_and_image_data() {
        let image = test_image();
        let normal = normalize(&image).unwrap();
        assert_eq!(normal, normalize(&normal).unwrap());
        let mut corrupt = image.clone();
        corrupt[20] ^= 1;
        assert!(normalize(&corrupt).is_err());
        let mut corrupt = image.clone();
        let text = image.windows(4).position(|part| part == b"tEXt").unwrap();
        corrupt[text + 4] ^= 1;
        assert!(normalize(&corrupt).is_err());
        let mut corrupt = image.clone();
        let data = image.windows(4).position(|part| part == b"IDAT").unwrap();
        corrupt[data + 4] ^= 1;
        assert!(normalize(&corrupt).is_err());
        assert!(normalize(&image[..image.len() - 1]).is_err());
        let mut trailing = image.clone();
        trailing.push(0);
        assert!(normalize(&trailing).is_err());
        let mut large = Vec::new();
        let mut writer = Encoder::new(&mut large, 513, 1).write_header().unwrap();
        writer.write_image_data(&[0; 513]).unwrap();
        writer.finish().unwrap();
        assert!(
            normalize(&large)
                .unwrap_err()
                .to_string()
                .contains("dimensions")
        );
    }

    #[test]
    fn rejects_missing_checksums_and_trailing_compressed_bytes() {
        let image = test_image();
        let idat = image.windows(4).position(|part| part == b"IDAT").unwrap();
        let length = u32::from_be_bytes(image[idat - 4..idat].try_into().unwrap()) as usize;
        let compressed = &image[idat + 4..idat + 4 + length];
        let mut trailing = compressed.to_vec();
        trailing.push(0);
        for invalid in [&compressed[..compressed.len() - 1], trailing.as_slice()] {
            let mut image = Vec::new();
            let mut encoder = Encoder::new(&mut image, 2, 1);
            encoder.set_color(ColorType::Rgba);
            let mut writer = encoder.write_header().unwrap();
            writer.write_chunk(png::chunk::IDAT, invalid).unwrap();
            writer.finish().unwrap();
            assert!(normalize(&image).is_err());
        }
    }

    #[test]
    fn packed_palette_and_filters_decode_to_rgba() {
        let mut image = Vec::new();
        let mut encoder = Encoder::new(&mut image, 4, 2);
        encoder.set_depth(BitDepth::Two);
        encoder.set_color(ColorType::Indexed);
        encoder.set_palette(vec![255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]);
        encoder.set_trns(vec![255, 128, 0]);
        encoder.set_filter(png::Filter::Up);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[0b00011011; 2]).unwrap();
        writer.finish().unwrap();
        let normal = normalize(&image).unwrap();
        let mut reader = Decoder::new(Cursor::new(normal)).read_info().unwrap();
        let mut pixels = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut pixels).unwrap();
        assert_eq!(frame.color_type, ColorType::Rgba);
        assert_eq!(frame.bit_depth, BitDepth::Eight);
        let expected = [
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255,
        ];
        assert_eq!(pixels, expected.repeat(2));
    }

    #[test]
    fn rejects_missing_palette_entries() {
        let mut image = Vec::new();
        let mut encoder = Encoder::new(&mut image, 1, 1);
        encoder.set_color(ColorType::Indexed);
        encoder.set_palette(vec![255, 0, 0]);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(&[1]).unwrap();
        writer.finish().unwrap();
        assert!(normalize(&image).is_err());
    }
}
