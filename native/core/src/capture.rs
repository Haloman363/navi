//! Pictures of the screen, and of Moonlight's window in second-screen mode, as JPEG.

/// Four bytes for each pixel: blue, green, red, nothing.
pub struct Image {
    pub width: usize,
    pub height: usize,
    pub pixels: Vec<u8>,
}

impl Image {
    /// No wider than max, each pixel the average of those it stands for.
    fn shrink(self, max: usize) -> Image {
        if self.width <= max {
            return self;
        }
        let (width, height) = (max, (self.height * max / self.width).max(1));
        let mut pixels = Vec::with_capacity(width * height * 4);
        let columns: Vec<(usize, usize)> = (0..width).map(|x| (x * self.width / width, (x + 1) * self.width / width)).collect();
        for y in 0..height {
            let (top, bottom) = (y * self.height / height, ((y + 1) * self.height / height).max(y * self.height / height + 1));
            for &(left, right) in &columns {
                let mut sum = [0u32; 3];
                for row in top..bottom {
                    for pixel in self.pixels[(row * self.width + left) * 4..(row * self.width + right) * 4].chunks_exact(4) {
                        (0..3).for_each(|i| sum[i] += pixel[i] as u32);
                    }
                }
                let count = ((bottom - top) * (right - left)) as u32;
                pixels.extend(sum.map(|s| (s / count) as u8));
                pixels.push(0);
            }
        }
        Image { width, height, pixels }
    }

    fn jpeg(self, max: usize, quality: u8) -> Option<Vec<u8>> {
        let small = self.shrink(max);
        let mut out = Vec::with_capacity(256 * 1024);
        let encoder = jpeg_encoder::Encoder::new(&mut out, quality);
        encoder.encode(&small.pixels, small.width.try_into().ok()?, small.height.try_into().ok()?, jpeg_encoder::ColorType::Bgra).ok()?;
        Some(out)
    }
}

/// None when the system does not allow it.
pub async fn screen(max: usize, quality: u8) -> Option<Vec<u8>> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("WAYLAND_DISPLAY").is_some() || std::env::var_os("XDG_SESSION_TYPE").is_some_and(|t| t == "wayland") {
        let image = match linux::portal().await {
            Ok(image) => image,
            Err(err) => {
                eprintln!("Screen capture unavailable: {err}");
                return None;
            }
        };
        return tokio::task::spawn_blocking(move || image.jpeg(max, quality)).await.ok()?;
    }
    tokio::task::spawn_blocking(move || system::screen()?.jpeg(max, quality)).await.ok()?
}

/// Moonlight's window: its size, and the picture.
pub async fn moonlight(max: usize, quality: u8) -> Option<((usize, usize), Vec<u8>)> {
    let take = move || {
        let image = system::moonlight()?;
        Some(((image.width, image.height), image.jpeg(max, quality)?))
    };
    tokio::task::spawn_blocking(take).await.ok()?
}

#[cfg(target_os = "linux")]
use linux as system;
#[cfg(windows)]
use windows as system;

#[cfg(target_os = "linux")]
mod linux {
    use super::Image;
    use std::collections::HashMap;
    use x11rb::connection::Connection;
    use x11rb::protocol::xproto::{ConnectionExt, ImageFormat, Window};
    use zbus::zvariant::{OwnedValue, Value};

    // ponytail: the whole picture goes through the socket, some 20 ms at 4K. Shared memory, if that is ever too slow.
    fn window(x: &impl Connection, window: Window) -> Option<Image> {
        let size = x.get_geometry(window).ok()?.reply().ok()?;
        let image = x.get_image(ImageFormat::Z_PIXMAP, window, 0, 0, size.width, size.height, !0).ok()?.reply().ok()?;
        let (width, height) = (size.width as usize, size.height as usize);
        (image.data.len() == width * height * 4).then_some(Image { width, height, pixels: image.data })
    }

    pub fn screen() -> Option<Image> {
        let (x, n) = x11rb::connect(None).ok()?;
        let root = x.setup().roots[n].root;
        window(&x, root)
    }

    pub fn moonlight() -> Option<Image> {
        let id = crate::front::moonlight_window()?;
        window(&x11rb::connect(None).ok()?.0, id)
    }

    #[zbus::proxy(interface = "org.freedesktop.portal.Screenshot", default_service = "org.freedesktop.portal.Desktop", default_path = "/org/freedesktop/portal/desktop")]
    trait Screenshot {
        fn screenshot(&self, parent: &str, options: HashMap<&str, Value<'_>>) -> zbus::Result<zbus::zvariant::OwnedObjectPath>;
    }

    #[zbus::proxy(interface = "org.freedesktop.portal.Request", default_service = "org.freedesktop.portal.Desktop")]
    trait Request {
        #[zbus(signal)]
        fn response(&self, response: u32, results: HashMap<String, OwnedValue>) -> zbus::Result<()>;
    }

    // ponytail: one screenshot at a time, through the file the desktop writes. A ScreenCast stream if that is too slow.
    /// Under Wayland only the desktop itself can see the screen. It may ask the player first.
    pub async fn portal() -> Result<Image, Box<dyn std::error::Error + Send + Sync>> {
        use futures_util::StreamExt;
        let bus = zbus::Connection::session().await?;
        let token = format!("navi{}", crate::store::random_hex(4));
        let sender = bus.unique_name().ok_or("no name on the bus")?.trim_start_matches(':').replace('.', "_");
        // Listening before asking, or a quick answer would be missed.
        let path = format!("/org/freedesktop/portal/desktop/request/{sender}/{token}");
        let request = RequestProxy::builder(&bus).path(path)?.build().await?;
        let mut answers = request.receive_response().await?;
        let options = HashMap::from([("handle_token", Value::from(token.as_str())), ("interactive", Value::from(false))]);
        ScreenshotProxy::new(&bus).await?.screenshot("", options).await?;
        let answer = tokio::time::timeout(std::time::Duration::from_secs(30), answers.next()).await?.ok_or("no answer")?;
        let answer = answer.args()?;
        if answer.response != 0 {
            return Err("the desktop said no".into());
        }
        let uri: String = answer.results.get("uri").ok_or("no picture")?.try_clone()?.try_into()?;
        let file = crate::find::decode(uri.strip_prefix("file://").ok_or("not a file")?).ok_or("an odd file name")?;
        let raw = tokio::fs::read(&file).await;
        let _ = tokio::fs::remove_file(&file).await; // it was made for us
        tokio::task::spawn_blocking(move || png(&raw?)).await?
    }

    fn png(raw: &[u8]) -> Result<Image, Box<dyn std::error::Error + Send + Sync>> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(raw));
        decoder.set_transformations(png::Transformations::normalize_to_color8());
        let mut reader = decoder.read_info()?;
        let mut data = vec![0; reader.output_buffer_size().ok_or("too big")?];
        let info = reader.next_frame(&mut data)?;
        let step = match info.color_type {
            png::ColorType::Rgb => 3,
            png::ColorType::Rgba => 4,
            other => return Err(format!("{other:?}").into()),
        };
        let pixels = data[..info.buffer_size()].chunks_exact(step).flat_map(|p| [p[2], p[1], p[0], 0]).collect();
        Ok(Image { width: info.width as usize, height: info.height as usize, pixels })
    }
}

#[cfg(windows)]
mod windows {
    use super::Image;
    use std::mem::zeroed;
    use windows_sys::Win32::Foundation::{HWND, RECT};
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::Storage::Xps::{PrintWindow, PW_CLIENTONLY};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetClientRect, GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

    /// Draws into a picture of this size and reads it back.
    unsafe fn paint(width: i32, height: i32, draw: impl FnOnce(HDC, HDC) -> bool) -> Option<Image> {
        unsafe {
            let screen = GetDC(std::ptr::null_mut());
            let memory = CreateCompatibleDC(screen);
            let bitmap = CreateCompatibleBitmap(screen, width, height);
            let before = SelectObject(memory, bitmap);
            let mut pixels = vec![0u8; width as usize * height as usize * 4];
            let mut info: BITMAPINFO = zeroed();
            info.bmiHeader = BITMAPINFOHEADER { biSize: size_of::<BITMAPINFOHEADER>() as u32, biWidth: width, biHeight: -height, biPlanes: 1, biBitCount: 32, biCompression: BI_RGB, ..zeroed() };
            let drawn = draw(memory, screen);
            SelectObject(memory, before);
            let ok = drawn && GetDIBits(memory, bitmap, 0, height as u32, pixels.as_mut_ptr().cast(), &mut info, DIB_RGB_COLORS) == height;
            DeleteObject(bitmap);
            DeleteDC(memory);
            ReleaseDC(std::ptr::null_mut(), screen);
            ok.then_some(Image { width: width as usize, height: height as usize, pixels })
        }
    }

    pub fn screen() -> Option<Image> {
        unsafe {
            let (width, height) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            paint(width, height, |to, from| BitBlt(to, 0, 0, width, height, from, 0, 0, SRCCOPY | CAPTUREBLT) != 0)
        }
    }

    pub fn moonlight() -> Option<Image> {
        const PW_RENDERFULLCONTENT: u32 = 2;
        let window = crate::front::moonlight_window()? as HWND;
        unsafe {
            let mut size: RECT = zeroed();
            if GetClientRect(window, &mut size) == 0 || size.right <= 0 || size.bottom <= 0 {
                return None;
            }
            paint(size.right, size.bottom, |to, _| PrintWindow(window, to, PW_CLIENTONLY | PW_RENDERFULLCONTENT) != 0)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shrinks_by_averaging_and_makes_a_jpeg() {
        let pixels = [[0, 0, 0, 0], [200, 100, 50, 0]].concat().repeat(8);
        let small = Image { width: 4, height: 4, pixels: pixels.clone() }.shrink(2);
        assert_eq!((small.width, small.height, &small.pixels[..4]), (2, 2, &[100, 50, 25, 0][..]));
        let odd = Image { width: 1001, height: 333, pixels: vec![9; 1001 * 333 * 4] };
        assert!(odd.jpeg(640, 70).unwrap().starts_with(&[0xff, 0xd8]));
    }
}
