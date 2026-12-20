//! A picture of one window, for apps whose controls Windows can't list. Only that window is drawn,
//! never what is behind or in front of it. computer.rs decides when one may be taken.

use std::ffi::c_void;

use crate::win::*;

/// Longest side of the picture. Enough to read text, small enough for free models.
const MAX_SIDE: usize = 1280;

/// The window as a PNG, or None if Windows can't draw it (some games and protected video).
pub fn of_window(hwnd: HWND) -> Option<Vec<u8>> {
    let mut rect = RECT::default();
    // SAFETY: every handle made here is freed below, and `bits` is read only while the bitmap lives.
    unsafe {
        GetWindowRect(hwnd, &mut rect).ok()?;
        let (w, h) = (rect.right - rect.left, rect.bottom - rect.top);
        if !(8..=16_000).contains(&w) || !(8..=16_000).contains(&h) {
            return None;
        }
        let header = BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            // Negative: rows from top to bottom.
            biHeight: -h,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
        let dc = CreateCompatibleDC(None);
        let mut bits: *mut c_void = std::ptr::null_mut();
        let Ok(bitmap) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return None;
        };
        let before = SelectObject(dc, HGDIOBJ(bitmap.0));
        let drawn = PrintWindow(hwnd, dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        let png = if drawn && !bits.is_null() {
            let pixels = std::slice::from_raw_parts(bits.cast::<u8>(), w as usize * h as usize * 4);
            let (small, sw, sh) = shrink(pixels, w as usize, h as usize);
            // One flat colour means Windows drew nothing.
            if small.chunks_exact(3).all(|p| p == &small[..3]) { None } else { encode(&small, sw, sh) }
        } else {
            None
        };
        SelectObject(dc, before);
        let _ = DeleteObject(HGDIOBJ(bitmap.0));
        let _ = DeleteDC(dc);
        png
    }
}

/// BGRA to RGB, averaged down so the longest side fits.
fn shrink(src: &[u8], w: usize, h: usize) -> (Vec<u8>, usize, usize) {
    let scale = (w.max(h) as f64 / MAX_SIDE as f64).max(1.0);
    let (sw, sh) = (((w as f64 / scale) as usize).max(1), ((h as f64 / scale) as usize).max(1));
    let mut out = Vec::with_capacity(sw * sh * 3);
    for y in 0..sh {
        let (y0, y1) = (y * h / sh, ((y + 1) * h / sh).max(y * h / sh + 1));
        for x in 0..sw {
            let (x0, x1) = (x * w / sw, ((x + 1) * w / sw).max(x * w / sw + 1));
            let mut sum = [0usize; 3];
            for row in y0..y1 {
                for p in src[(row * w + x0) * 4..(row * w + x1) * 4].chunks_exact(4) {
                    sum[0] += p[2] as usize;
                    sum[1] += p[1] as usize;
                    sum[2] += p[0] as usize;
                }
            }
            let n = (y1 - y0) * (x1 - x0);
            out.extend(sum.map(|s| (s / n) as u8));
        }
    }
    (out, sw, sh)
}

fn encode(rgb: &[u8], w: usize, h: usize) -> Option<Vec<u8>> {
    let mut out = vec![];
    let mut encoder = png::Encoder::new(&mut out, w as u32, h as u32);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header().ok()?.write_image_data(rgb).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrinks_and_swaps_colours() {
        // Left half blue, right half red, in Windows' blue-green-red order.
        let (w, h) = (MAX_SIDE * 2, 4);
        let src: Vec<u8> = (0..w * h).flat_map(|i| if i % w < w / 2 { [255, 0, 0, 0] } else { [0, 0, 255, 0] }).collect();
        let (out, sw, sh) = shrink(&src, w, h);
        assert_eq!((sw, sh, out.len()), (MAX_SIDE, 2, MAX_SIDE * 2 * 3));
        assert_eq!(&out[..3], &[0, 0, 255]);
        assert_eq!(&out[(sw - 1) * 3..sw * 3], &[255, 0, 0]);
        assert!(encode(&out, sw, sh).unwrap().starts_with(b"\x89PNG"));
        assert_eq!(shrink(&[1, 2, 3, 0], 1, 1), (vec![3, 2, 1], 1, 1));
    }
}
