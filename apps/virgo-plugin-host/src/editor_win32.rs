//! Off-main-thread native Win32 floating tool window (`HWND`) helper so CLAP and VST3
//! editors pump Win32 messages on a dedicated UI thread without blocking audio/IPC loops.

use std::ffi::c_void;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;

/// Handle to a native floating editor window running its own Win32 message pump.
pub struct FloatingEditorWindow {
    hwnd_raw: isize,
    width: u32,
    height: u32,
    open: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl FloatingEditorWindow {
    /// Raw Win32 `HWND` as `*mut c_void` suitable for CLAP `Window::from_win32_hwnd`
    /// and VST3 `IPlugView::attached(..., kPlatformTypeHWND)`.
    #[must_use]
    pub const fn hwnd_ptr(&self) -> *mut c_void {
        self.hwnd_raw as *mut c_void
    }

    #[must_use]
    pub const fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    #[must_use]
    pub fn is_open(&self) -> bool {
        self.open.load(Ordering::Acquire)
    }

    /// Resize the floating window client dimensions.
    pub fn resize(&mut self, width: u32, height: u32) {
        let w = width.clamp(160, 4096);
        let h = height.clamp(120, 4096);
        self.width = w;
        self.height = h;
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::HWND;
            use windows::Win32::UI::WindowsAndMessaging::{
                SWP_NOMOVE, SWP_NOZORDER, SetWindowPos,
            };
            #[allow(unsafe_code)]
            // SAFETY: `self.hwnd_raw` is a live HWND created by this window thread while open.
            unsafe {
                if self.open.load(Ordering::Acquire) && self.hwnd_raw != 0 {
                    let _ = SetWindowPos(
                        HWND(self.hwnd_raw as *mut c_void),
                        None,
                        0,
                        0,
                        w as i32,
                        h as i32,
                        SWP_NOMOVE | SWP_NOZORDER,
                    );
                }
            }
        }
    }

    /// Close the floating window and join its dedicated message pump thread cleanly.
    pub fn close(mut self) {
        self.close_inner();
    }

    fn close_inner(&mut self) {
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
            use windows::Win32::UI::WindowsAndMessaging::PostMessageW;
            if self.hwnd_raw != 0 && self.open.load(Ordering::Acquire) {
                #[allow(unsafe_code)]
                // SAFETY: Posting our private WM_VIRGO_CLOSE message to our own HWND cleanly
                // requests DestroyWindow on the owning UI thread.
                unsafe {
                    let _ = PostMessageW(
                        Some(HWND(self.hwnd_raw as *mut c_void)),
                        win32_impl::WM_VIRGO_CLOSE,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }
            }
        }
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
        self.open.store(false, Ordering::Release);
    }
}

impl Drop for FloatingEditorWindow {
    fn drop(&mut self) {
        self.close_inner();
    }
}

/// Spawn a dedicated off-main-thread native Win32 floating tool window.
pub fn open_floating_window(
    title: &str,
    width: u32,
    height: u32,
) -> Result<FloatingEditorWindow, String> {
    #[cfg(windows)]
    {
        win32_impl::open_floating_window_win32(title, width, height)
    }
    #[cfg(not(windows))]
    {
        let _ = (title, width, height);
        Err("Native Win32 floating editor windows are only supported on Windows".to_string())
    }
}

/// Explicitly close a floating editor window handle.
pub fn close_floating_window(window: FloatingEditorWindow) {
    window.close();
}

#[cfg(windows)]
mod win32_impl {
    use super::FloatingEditorWindow;
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Once, mpsc};
    use std::thread;
    use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::Graphics::Gdi::{COLOR_WINDOW, HBRUSH};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CS_HREDRAW, CS_VREDRAW, CW_USEDEFAULT, CreateWindowExW, DefWindowProcW, DestroyWindow,
        DispatchMessageW, GetMessageW, MSG, PostQuitMessage, RegisterClassW, SW_SHOW, ShowWindow,
        TranslateMessage, WINDOW_EX_STYLE, WM_APP, WM_CLOSE, WM_DESTROY, WNDCLASSW,
        WS_OVERLAPPEDWINDOW, WS_VISIBLE,
    };
    use windows::core::PCWSTR;

    pub(super) const WM_VIRGO_CLOSE: u32 = WM_APP + 1;
    static REGISTER_CLASS: Once = Once::new();

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    #[allow(unsafe_code)]
    // SAFETY: Standard Win32 window procedure registered via RegisterClassW for Virgo editor frames.
    unsafe extern "system" fn editor_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_CLOSE | WM_VIRGO_CLOSE => {
                let _ = unsafe { DestroyWindow(hwnd) };
                LRESULT(0)
            }
            WM_DESTROY => {
                unsafe { PostQuitMessage(0) };
                LRESULT(0)
            }
            _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
        }
    }

    pub(super) fn open_floating_window_win32(
        title: &str,
        width: u32,
        height: u32,
    ) -> Result<FloatingEditorWindow, String> {
        let w = width.clamp(240, 3840);
        let h = height.clamp(160, 2160);
        let title_owned = title.to_string();
        let open = Arc::new(AtomicBool::new(false));
        let open_bg = Arc::clone(&open);
        let (tx, rx) = mpsc::sync_channel::<Result<isize, String>>(1);

        let handle = thread::Builder::new()
            .name("virgo-plugin-editor-win32".to_string())
            .spawn(move || {
                let class_wide = to_wide_null("VirgoPluginHostEditorClass");
                let title_wide = to_wide_null(&title_owned);

                #[allow(unsafe_code)]
                // SAFETY: Calling Win32 window registration, creation, and message pump on
                // this dedicated GUI thread.
                let hwnd_res: Result<HWND, String> = (|| unsafe {
                    let hmod = GetModuleHandleW(None)
                        .map_err(|e| format!("GetModuleHandleW failed: {e}"))?;
                    let hinst = HINSTANCE(hmod.0);

                    REGISTER_CLASS.call_once(|| {
                        let wc = WNDCLASSW {
                            style: CS_HREDRAW | CS_VREDRAW,
                            lpfnWndProc: Some(editor_wnd_proc),
                            hInstance: hinst,
                            hbrBackground: HBRUSH((COLOR_WINDOW.0 + 1) as isize as *mut c_void),
                            lpszClassName: PCWSTR::from_raw(class_wide.as_ptr()),
                            ..Default::default()
                        };
                        let _ = RegisterClassW(&wc);
                    });

                    CreateWindowExW(
                        WINDOW_EX_STYLE(0),
                        PCWSTR::from_raw(class_wide.as_ptr()),
                        PCWSTR::from_raw(title_wide.as_ptr()),
                        WS_OVERLAPPEDWINDOW | WS_VISIBLE,
                        CW_USEDEFAULT,
                        CW_USEDEFAULT,
                        w as i32,
                        h as i32,
                        None,
                        None,
                        Some(hinst),
                        None,
                    )
                    .map_err(|e| format!("CreateWindowExW failed: {e}"))
                })();

                let hwnd = match hwnd_res {
                    Ok(hwnd) => {
                        open_bg.store(true, Ordering::Release);
                        let _ = tx.send(Ok(hwnd.0 as isize));
                        hwnd
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        return;
                    }
                };

                #[allow(unsafe_code)]
                // SAFETY: Running standard Win32 message loop for the HWND owned by this thread.
                unsafe {
                    let _ = ShowWindow(hwnd, SW_SHOW);
                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                open_bg.store(false, Ordering::Release);
            })
            .map_err(|e| format!("Failed to spawn editor thread: {e}"))?;

        let hwnd_raw = rx
            .recv()
            .map_err(|_| "Win32 editor thread exited before creating HWND".to_string())??;

        Ok(FloatingEditorWindow {
            hwnd_raw,
            width: w,
            height: h,
            open,
            thread: Some(handle),
        })
    }
}
