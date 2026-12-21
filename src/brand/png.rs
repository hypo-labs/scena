//! Decode bounded PNG marks and emit a metadata-free RGBA PNG.
use anyhow::{Context, Result, bail, ensure};
use flate2::{Compression, Decompress, FlushDecompress, Status, write::ZlibEncoder};
use std::io::{Read, Write};

const SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
const MAX_DIMENSION: usize = 512;

struct Header {
    width: usize,
    height: usize,
    depth: usize,
    color: u8,
    channels: usize,
    interlaced: bool,
}

fn number(bytes: &[u8]) -> usize {
    u32::from_be_bytes(bytes.try_into().unwrap()) as usize
}

impl Header {
    fn parse(data: &[u8]) -> Result<Self> {
        ensure!(data.len() == 13, "invalid PNG header");
        let (width, height) = (number(&data[..4]), number(&data[4..8]));
        ensure!(
            (1..=MAX_DIMENSION).contains(&width) && (1..=MAX_DIMENSION).contains(&height),
            "PNG dimensions must be 1–512 pixels"
        );
        let depth = data[8] as usize;
        let color = data[9];
        let channels = match color {
            0 if matches!(depth, 1 | 2 | 4 | 8 | 16) => 1,
            2 if matches!(depth, 8 | 16) => 3,
            3 if matches!(depth, 1 | 2 | 4 | 8) => 1,
            4 if matches!(depth, 8 | 16) => 2,
            6 if matches!(depth, 8 | 16) => 4,
            _ => bail!("invalid PNG color type or bit depth"),
        };
        ensure!(
            data[10] == 0 && data[11] == 0 && data[12] <= 1,
            "invalid PNG methods"
        );
        Ok(Self {
            width,
            height,
            depth,
            color,
            channels,
            interlaced: data[12] == 1,
        })
    }

    fn passes(&self) -> Vec<(usize, usize, usize, usize)> {
        if self.interlaced {
            vec![
                (0, 0, 8, 8),
                (4, 0, 8, 8),
                (0, 4, 4, 8),
                (2, 0, 4, 4),
                (0, 2, 2, 4),
                (1, 0, 2, 2),
                (0, 1, 1, 2),
            ]
        } else {
            vec![(0, 0, 1, 1)]
        }
    }
}

pub(super) fn normalize(bytes: &[u8]) -> Result<Vec<u8>> {
    let mut rest = bytes
        .strip_prefix(SIGNATURE)
        .context("invalid PNG signature")?;
    let mut header = None;
    let mut palette = None;
    let mut transparency = None;
    let mut compressed = Vec::new();
    let mut ended = false;
    let mut after_data = false;
    let mut seen_data = false;
    while !rest.is_empty() {
        ensure!(rest.len() >= 12, "truncated PNG chunk");
        let len = number(&rest[..4]);
        ensure!(len <= rest.len() - 12, "truncated PNG chunk");
        let kind = &rest[4..8];
        let data = &rest[8..8 + len];
        ensure!(
            kind.iter().all(u8::is_ascii_alphabetic) && kind[2].is_ascii_uppercase(),
            "invalid PNG chunk name"
        );
        ensure!(
            crc32fast::hash(&rest[4..8 + len]) as usize == number(&rest[8 + len..12 + len]),
            "invalid PNG checksum"
        );
        rest = &rest[12 + len..];
        ensure!(
            header.is_some() || kind == b"IHDR",
            "PNG header must come first"
        );
        if seen_data && kind != b"IDAT" {
            after_data = true;
        }
        match kind {
            b"IHDR" => {
                ensure!(header.is_none(), "duplicate PNG header");
                header = Some(Header::parse(data)?);
            }
            b"PLTE" => {
                ensure!(
                    palette.is_none()
                        && transparency.is_none()
                        && !seen_data
                        && !matches!(header.as_ref().unwrap().color, 0 | 4)
                        && len > 0
                        && len <= 768
                        && len % 3 == 0,
                    "invalid PNG palette"
                );
                palette = Some(data);
            }
            b"tRNS" => {
                ensure!(
                    transparency.is_none()
                        && !seen_data
                        && (header.as_ref().unwrap().color != 3 || palette.is_some()),
                    "invalid PNG transparency"
                );
                transparency = Some(data);
            }
            b"IDAT" => {
                ensure!(!after_data, "nonconsecutive PNG image data");
                seen_data = true;
                compressed.extend_from_slice(data);
            }
            b"IEND" => {
                ensure!(len == 0 && rest.is_empty(), "invalid PNG ending");
                ended = true;
                break;
            }
            _ => ensure!(
                kind[0].is_ascii_lowercase(),
                "unsupported PNG critical chunk"
            ),
        }
    }
    ensure!(
        ended && !compressed.is_empty(),
        "missing PNG image data or ending"
    );
    let header = header.context("missing PNG header")?;
    let palette = palette.unwrap_or_default();
    let transparency = transparency.unwrap_or_default();
    if header.color == 3 {
        ensure!(
            !palette.is_empty() && palette.len() / 3 <= 1 << header.depth,
            "invalid indexed PNG palette"
        );
    }
    ensure!(
        match header.color {
            0 => transparency.is_empty() || transparency.len() == 2,
            2 => transparency.is_empty() || transparency.len() == 6,
            3 => transparency.len() <= palette.len() / 3,
            _ => transparency.is_empty(),
        },
        "invalid PNG transparency"
    );
    let rgba = decode(&header, &compressed, palette, transparency)?;
    encode(&header, &rgba)
}

fn decode(
    header: &Header,
    compressed: &[u8],
    palette: &[u8],
    transparency: &[u8],
) -> Result<Vec<u8>> {
    let passes = header.passes();
    let expected: usize = passes
        .iter()
        .map(|&(x, y, dx, dy)| {
            let width = header.width.saturating_sub(x).div_ceil(dx);
            let height = header.height.saturating_sub(y).div_ceil(dy);
            if width == 0 {
                0
            } else {
                ((width * header.channels * header.depth).div_ceil(8) + 1) * height
            }
        })
        .sum();
    let mut pixels = vec![0; expected + 1];
    let mut decoder = Decompress::new(true);
    ensure!(
        decoder.decompress(compressed, &mut pixels, FlushDecompress::Finish)? == Status::StreamEnd
            && decoder.total_in() as usize == compressed.len()
            && decoder.total_out() as usize == expected,
        "invalid PNG compressed image data"
    );
    let mut pixels = &pixels[..expected];
    let mut rgba = vec![0; header.width * header.height * 4];
    let bytes_per_pixel = (header.channels * header.depth).div_ceil(8);
    for (x, y, dx, dy) in passes {
        let width = header.width.saturating_sub(x).div_ceil(dx);
        let height = header.height.saturating_sub(y).div_ceil(dy);
        if width == 0 || height == 0 {
            continue;
        }
        let len = (width * header.channels * header.depth).div_ceil(8);
        let mut prev = vec![0; len];
        let mut row = vec![0; len];
        for py in 0..height {
            let mut filter = [0];
            pixels
                .read_exact(&mut filter)
                .context("truncated PNG pixels")?;
            pixels
                .read_exact(&mut row)
                .context("truncated PNG pixels")?;
            unfilter(&mut row, &prev, bytes_per_pixel, filter[0])?;
            for px in 0..width {
                let (x, y) = (x + px * dx, y + py * dy);
                let offset = (y * header.width + x) * 4;
                rgba[offset..offset + 4].copy_from_slice(&pixel(
                    header,
                    &row,
                    px,
                    palette,
                    transparency,
                )?);
            }
            std::mem::swap(&mut prev, &mut row);
        }
    }
    Ok(rgba)
}

fn unfilter(row: &mut [u8], prev: &[u8], stride: usize, filter: u8) -> Result<()> {
    ensure!(filter <= 4, "invalid PNG row filter");
    for i in 0..row.len() {
        let left = if i >= stride { row[i - stride] } else { 0 };
        let up = prev[i];
        let corner = if i >= stride { prev[i - stride] } else { 0 };
        let correction = match filter {
            0 => 0,
            1 => left,
            2 => up,
            3 => ((u16::from(left) + u16::from(up)) / 2) as u8,
            4 => paeth(left, up, corner),
            _ => unreachable!(),
        };
        row[i] = row[i].wrapping_add(correction);
    }
    Ok(())
}

fn paeth(a: u8, b: u8, c: u8) -> u8 {
    let (a, b, c) = (i32::from(a), i32::from(b), i32::from(c));
    let p = a + b - c;
    let (pa, pb, pc) = ((p - a).abs(), (p - b).abs(), (p - c).abs());
    if pa <= pb && pa <= pc {
        a as u8
    } else if pb <= pc {
        b as u8
    } else {
        c as u8
    }
}

fn pixel(h: &Header, row: &[u8], x: usize, palette: &[u8], transparency: &[u8]) -> Result<[u8; 4]> {
    let sample = |channel| {
        let bit = (x * h.channels + channel) * h.depth;
        if h.depth == 16 {
            u16::from_be_bytes([row[bit / 8], row[bit / 8 + 1]])
        } else {
            u16::from(row[bit / 8] >> (8 - h.depth - bit % 8)) & ((1 << h.depth) - 1)
        }
    };
    let scale = |v: u16| (u32::from(v) * 255 / ((1u32 << h.depth) - 1)) as u8;
    let transparent = |channel: usize| {
        transparency
            .get(channel * 2..channel * 2 + 2)
            .map(|bytes| u16::from_be_bytes(bytes.try_into().unwrap()))
    };
    Ok(match h.color {
        0 => {
            let gray = scale(sample(0));
            [
                gray,
                gray,
                gray,
                if transparent(0) == Some(sample(0)) {
                    0
                } else {
                    255
                },
            ]
        }
        2 => [
            scale(sample(0)),
            scale(sample(1)),
            scale(sample(2)),
            if (0..3).all(|i| transparent(i) == Some(sample(i))) {
                0
            } else {
                255
            },
        ],
        3 => {
            let index = sample(0) as usize;
            let color = palette
                .get(index * 3..index * 3 + 3)
                .context("PNG palette index out of range")?;
            [
                color[0],
                color[1],
                color[2],
                transparency.get(index).copied().unwrap_or(255),
            ]
        }
        4 => {
            let gray = scale(sample(0));
            [gray, gray, gray, scale(sample(1))]
        }
        6 => [
            scale(sample(0)),
            scale(sample(1)),
            scale(sample(2)),
            scale(sample(3)),
        ],
        _ => unreachable!(),
    })
}

fn chunk(output: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    output.extend_from_slice(&(data.len() as u32).to_be_bytes());
    let start = output.len();
    output.extend_from_slice(kind);
    output.extend_from_slice(data);
    output.extend_from_slice(&crc32fast::hash(&output[start..]).to_be_bytes());
}

fn encode(header: &Header, rgba: &[u8]) -> Result<Vec<u8>> {
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    for row in rgba.chunks_exact(header.width * 4) {
        encoder.write_all(&[0])?;
        encoder.write_all(row)?;
    }
    let mut output = SIGNATURE.to_vec();
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&(header.width as u32).to_be_bytes());
    ihdr.extend_from_slice(&(header.height as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(&mut output, b"IHDR", &ihdr);
    chunk(&mut output, b"IDAT", &encoder.finish()?);
    chunk(&mut output, b"IEND", &[]);
    Ok(output)
}

#[cfg(test)]
pub(super) fn test_image() -> Vec<u8> {
    let header = Header {
        width: 2,
        height: 1,
        depth: 8,
        color: 6,
        channels: 4,
        interlaced: false,
    };
    let bytes = encode(&header, &[255, 0, 0, 255, 0, 0, 255, 128]).unwrap();
    let mut image = bytes[..33].to_vec();
    chunk(&mut image, b"tEXt", b"Comment\0discard me");
    image.extend_from_slice(&bytes[33..]);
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
        assert!(normalize(&image[..image.len() - 1]).is_err());
        let mut large = SIGNATURE.to_vec();
        let mut header = image[16..29].to_vec();
        header[..4].copy_from_slice(&513u32.to_be_bytes());
        chunk(&mut large, b"IHDR", &header);
        assert!(
            normalize(&large)
                .unwrap_err()
                .to_string()
                .contains("dimensions")
        );
    }

    #[test]
    fn packed_palette_and_filters_decode_to_rgba() {
        let mut image = SIGNATURE.to_vec();
        chunk(
            &mut image,
            b"IHDR",
            &[0, 0, 0, 4, 0, 0, 0, 2, 2, 3, 0, 0, 0],
        );
        chunk(
            &mut image,
            b"PLTE",
            &[255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255],
        );
        chunk(&mut image, b"tRNS", &[255, 128, 0]);
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&[0, 0b00011011, 2, 0]).unwrap();
        let compressed = encoder.finish().unwrap();
        chunk(&mut image, b"IDAT", &compressed);
        chunk(&mut image, b"IEND", &[]);
        let expected = [
            255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255,
        ];
        let header = Header::parse(&image[16..29]).unwrap();
        assert_eq!(
            decode(
                &header,
                &compressed,
                &[255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255],
                &[255, 128, 0]
            )
            .unwrap(),
            expected.repeat(2)
        );
        assert!(normalize(&image).is_ok());
    }
}
