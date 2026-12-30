//! The few Windows calls the shell needs. Read-only: nothing here sends input or touches other
//! processes (CLAUDE.md: the desktop app must not interfere with games). Game detection only lists
//! process names and reads the foreground window's owner and title; it never opens a handle to
//! another process, so anti-cheat has nothing to see.

use std::ffi::c_void;

use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE, POINT, RECT};
use windows_sys::Win32::Globalization::{GetLocaleInfoEx, LOCALE_SSHORTTIME};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_BORDER_COLOR, DWMWA_CAPTION_COLOR, DWMWA_CLOAKED, DWMWA_TEXT_COLOR,
    DWMWA_USE_IMMERSIVE_DARK_MODE, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows_sys::Win32::System::DataExchange::GetClipboardSequenceNumber;
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows_sys::Win32::UI::Shell::{
    QUERY_USER_NOTIFICATION_STATE, QUNS_ACCEPTS_NOTIFICATIONS, QUNS_BUSY, QUNS_PRESENTATION_MODE,
    QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState, ShellExecuteW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GA_ROOT, GW_OWNER, GWL_EXSTYLE, GWL_STYLE, GetAncestor, GetForegroundWindow,
    GetWindow, GetWindowLongPtrW, GetWindowRect, GetWindowTextW, GetWindowThreadProcessId,
    HWND_NOTOPMOST, HWND_TOPMOST, IsIconic, IsWindowVisible, SW_HIDE, SW_SHOWNA, SW_SHOWNOACTIVATE,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SetForegroundWindow, SetWindowPos,
    ShowWindow, ShowWindowAsync, WS_CAPTION, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WindowFromPoint,
};

/// `SW_SHOWNORMAL`, without pulling in the WindowsAndMessaging feature for one constant.
const SW_SHOWNORMAL: i32 = 1;

/// A counter Windows bumps on every clipboard change; reading it doesn't open the clipboard.
pub fn clipboard_sequence() -> u32 {
    // SAFETY: no arguments.
    unsafe { GetClipboardSequenceNumber() }
}

/// Milliseconds since the last keyboard or mouse input in this session.
pub fn idle_ms() -> u64 {
    let mut info = LASTINPUTINFO {
        cbSize: size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `info` is a valid LASTINPUTINFO with cbSize set, as the API requires.
    if unsafe { GetLastInputInfo(&mut info) } == 0 {
        return 0;
    }
    // Both are 32-bit tick counts; wrapping_sub handles the 49.7-day rollover.
    // SAFETY: no arguments.
    u64::from(unsafe { GetTickCount() }.wrapping_sub(info.dwTime))
}

/// Hides one of Cairn's own windows, or shows it again where it was without activating it. Tauri's
/// `show` would take the keyboard from whatever is in front.
pub fn set_shown(hwnd: *mut c_void, shown: bool) {
    // SAFETY: `hwnd` is a window of this app; a stale handle only makes the call fail.
    unsafe { ShowWindowAsync(hwnd, if shown { SW_SHOWNA } else { SW_HIDE }) };
}

/// Shows one of Cairn's own windows without activating it, also a minimized one. On its thread.
pub fn show_quietly(hwnd: *mut c_void) {
    // SAFETY: as in [`set_shown`].
    unsafe {
        let how = if IsIconic(hwnd) != 0 {
            SW_SHOWNOACTIVATE
        } else {
            SW_SHOWNA
        };
        ShowWindow(hwnd, how);
    }
}

/// Puts one of Cairn's own windows in front of the others. The keyboard stays where it is.
pub fn raise(hwnd: *mut c_void) {
    if !on_top(hwnd) {
        // Windows moves a window over another app's only by way of the ones that stay on top.
        set_on_top(hwnd, true);
        set_on_top(hwnd, false);
    }
}

/// Gives the keyboard to one of Cairn's own windows, if Windows allows it now, as it does right
/// after a shortcut. Tauri's `set_focus` presses Alt when it doesn't, and a game would see that.
pub fn focus(hwnd: *mut c_void) {
    // SAFETY: as in [`set_shown`].
    unsafe { SetForegroundWindow(hwnd) };
}

/// It stays in front of ordinary windows.
pub fn on_top(hwnd: *mut c_void) -> bool {
    // SAFETY: a stale or null handle reads as 0.
    unsafe { GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST != 0 }
}

pub fn set_on_top(hwnd: *mut c_void, on: bool) {
    let after = if on { HWND_TOPMOST } else { HWND_NOTOPMOST };
    // SAFETY: as in [`set_shown`].
    unsafe {
        SetWindowPos(
            hwnd,
            after,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        )
    };
}

/// True while Windows itself would hold back notifications: a full-screen game or app
/// (including D3D exclusive full screen), presentation mode, or a locked screen. Cairn doesn't
/// show popups then.
pub fn busy() -> bool {
    match notification_state() {
        None | Some(QUNS_ACCEPTS_NOTIFICATIONS | QUNS_QUIET_TIME) => false,
        Some(QUNS_BUSY) => borderless_in_front(),
        Some(_) => true,
    }
}

/// Windows reports "busy" for any window that fills its monitor, and with an auto-hiding taskbar
/// that includes an ordinary window sized to the screen. Full-screen games and video have no
/// title bar; a window with one is just big, and popups still show over it.
fn borderless_in_front() -> bool {
    // SAFETY: reads the style bits of the foreground window; a null handle reads as 0.
    let style = unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return false;
        }
        GetWindowLongPtrW(hwnd, GWL_STYLE)
    };
    style as u32 & WS_CAPTION != WS_CAPTION
}

fn notification_state() -> Option<QUERY_USER_NOTIFICATION_STATE> {
    let mut state: QUERY_USER_NOTIFICATION_STATE = 0;
    // SAFETY: `state` is a valid out pointer.
    (unsafe { SHQueryUserNotificationState(&mut state) } == 0).then_some(state)
}

/// A full-screen app, game or presentation is in front. Unlike [`busy`], a locked screen doesn't
/// count, so screen time doesn't grow while you're away.
pub fn fullscreen() -> bool {
    match notification_state() {
        Some(QUNS_RUNNING_D3D_FULL_SCREEN | QUNS_PRESENTATION_MODE) => true,
        Some(QUNS_BUSY) => borderless_in_front(),
        _ => false,
    }
}

/// The process names running in this session, lowercased (`valorant-win64-shipping.exe`), with
/// their ids. A snapshot of the process list: no process is opened.
pub fn processes() -> Vec<(u32, String)> {
    // SAFETY: a snapshot handle is closed below; the entry has dwSize set as the API requires.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return Vec::new();
        }
        let mut list = Vec::new();
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut ok = Process32FirstW(snapshot, &mut entry);
        while ok != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase();
            list.push((entry.th32ProcessID, name));
            ok = Process32NextW(snapshot, &mut entry);
        }
        CloseHandle(snapshot);
        list
    }
}

/// The windows you'd see in Alt+Tab, as (process id, title): visible, titled, not owned by
/// another window, not a tool window and not hidden by the shell. Read-only, like [`processes`]:
/// no process is opened.
pub fn windows() -> Vec<(u32, String)> {
    windows_where(false)
}

/// Like [`windows`], without minimized ones: what's on a screen somewhere.
pub fn shown_windows() -> Vec<(u32, String)> {
    windows_where(true)
}

fn windows_where(skip_minimized: bool) -> Vec<(u32, String)> {
    struct Found {
        skip_minimized: bool,
        list: Vec<(u32, String)>,
    }
    unsafe extern "system" fn add(hwnd: *mut c_void, found: isize) -> i32 {
        // SAFETY: `list` is the Vec passed to EnumWindows below, alive for the whole call; the
        // rest are plain reads of a window handle the system just gave us.
        unsafe {
            let found = &mut *(found as *mut Found);
            if found.skip_minimized && IsIconic(hwnd) != 0 {
                return 1;
            }
            let list = &mut found.list;
            if IsWindowVisible(hwnd) == 0
                || !GetWindow(hwnd, GW_OWNER).is_null()
                || GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0
            {
                return 1;
            }
            if cloaked(hwnd) {
                return 1;
            }
            let mut buf = [0u16; 256];
            let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
            if len == 0 {
                return 1;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, &mut pid);
            list.push((pid, String::from_utf16_lossy(&buf[..len])));
            1
        }
    }
    let mut found = Found {
        skip_minimized,
        list: Vec::new(),
    };
    // SAFETY: the callback only touches `found`, which outlives the call.
    unsafe { EnumWindows(Some(add), (&raw mut found) as isize) };
    found.list
}

/// Titles of the media playing now, from Windows' media sessions (what the volume flyout shows).
/// Empty on any error. Called from the activity loop's thread only.
pub fn media_playing() -> Vec<String> {
    use windows::Media::Control::{
        GlobalSystemMediaTransportControlsSessionManager as Manager,
        GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
    };
    thread_local! {
        static MANAGER: std::cell::RefCell<Option<Manager>> = const { std::cell::RefCell::new(None) };
    }
    fn read(manager: &Manager) -> windows::core::Result<Vec<String>> {
        let mut titles = Vec::new();
        for session in manager.GetSessions()? {
            if session.GetPlaybackInfo()?.PlaybackStatus()? != Status::Playing {
                continue;
            }
            let title = session
                .TryGetMediaPropertiesAsync()?
                .join()?
                .Title()?
                .to_string();
            if !title.trim().is_empty() {
                titles.push(title);
            }
        }
        Ok(titles)
    }
    MANAGER.with(|cell| {
        let mut cell = cell.borrow_mut();
        if cell.is_none() {
            // SAFETY: joins this thread to the multithreaded apartment; a thread already in one
            // returns an error that changes nothing.
            let _ = unsafe {
                windows::Win32::System::WinRT::RoInitialize(
                    windows::Win32::System::WinRT::RO_INIT_MULTITHREADED,
                )
            };
            *cell = Manager::RequestAsync().and_then(|op| op.join()).ok();
        }
        cell.as_ref().and_then(|m| read(m).ok()).unwrap_or_default()
    })
}

/// A UTC instant (ms since the epoch) as a local wall-clock time, "3:05" or "15:05" as Windows
/// shows times, by the current time zone rules for that date (DST included).
pub fn local_clock(ms: u64) -> Option<String> {
    use windows_sys::Win32::Foundation::{FILETIME, SYSTEMTIME};
    use windows_sys::Win32::System::Time::{FileTimeToSystemTime, SystemTimeToTzSpecificLocalTime};
    // 100-ns ticks since 1601-01-01.
    let ticks = (ms + 11_644_473_600_000) * 10_000;
    let ft = FILETIME {
        dwLowDateTime: ticks as u32,
        dwHighDateTime: (ticks >> 32) as u32,
    };
    // SAFETY: plain conversions between stack structs; a null zone means the current one.
    unsafe {
        let mut utc: SYSTEMTIME = std::mem::zeroed();
        let mut local: SYSTEMTIME = std::mem::zeroed();
        if FileTimeToSystemTime(&ft, &mut utc) == 0
            || SystemTimeToTzSpecificLocalTime(std::ptr::null(), &utc, &mut local) == 0
        {
            return None;
        }
        Some(clock(local.wHour, local.wMinute, hour12()))
    }
}

fn clock(hour: u16, minute: u16, hour12: bool) -> String {
    if !hour12 {
        return format!("{hour:02}:{minute:02}");
    }
    let h = hour % 12;
    format!("{}:{minute:02}", if h == 0 { 12 } else { h })
}

/// Whether Windows shows this person 12-hour times, from their short time format.
pub fn hour12() -> bool {
    // The longest a format can be, with its closing null.
    let mut buf = [0u16; 80];
    // SAFETY: the buffer's length is passed; a null name means the user's own settings
    // (LOCALE_NAME_USER_DEFAULT).
    let len = unsafe {
        GetLocaleInfoEx(
            std::ptr::null(),
            LOCALE_SSHORTTIME,
            buf.as_mut_ptr(),
            buf.len() as i32,
        )
    };
    // The length counts the null; 0 is an error, and reads as 12-hour.
    let len = usize::try_from(len).unwrap_or(0).saturating_sub(1);
    !is_24_hour(&String::from_utf16_lossy(&buf[..len]))
}

/// "HH:mm" is 24-hour, "h:mm tt" is 12-hour. Text in single quotes is shown as it is.
fn is_24_hour(format: &str) -> bool {
    format.split('\'').step_by(2).any(|part| part.contains('H'))
}

/// For every window, before its page loads: how to write times (apps/web reads it).
pub fn clock_script() -> String {
    format!("window.__CAIRN_HOUR12__ = {};", hour12())
}

/// The foreground window is on the same monitor as `hwnd` (a Glance window's), so a game there
/// would be covered by a window kept on top.
pub fn foreground_on_monitor_of(hwnd: *mut core::ffi::c_void) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromWindow};
    // SAFETY: plain calls on window handles; a null monitor means "not on any".
    unsafe {
        let fg = GetForegroundWindow();
        if fg.is_null() {
            return false;
        }
        let ours = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONULL);
        !ours.is_null() && ours == MonitorFromWindow(fg, MONITOR_DEFAULTTONULL)
    }
}

/// Whether nearly all of a window can be seen: it's shown and not behind other windows. The one in
/// use counts as seen, whatever stays on top of it (a picture-in-picture video): it can't come any
/// further forward. What hangs off the screen is left out, and Cairn's popups, menu and capture
/// window don't count as covering it.
pub fn in_view(hwnd: *mut c_void) -> bool {
    use windows_sys::Win32::Graphics::Gdi::{MONITOR_DEFAULTTONULL, MonitorFromPoint};
    /// Points looked at across and down: enough that a covered tenth is noticed.
    const GRID: (i32, i32) = (4, 15);
    // SAFETY: plain calls on window handles, which may be stale or null (they then fail or read as
    // 0); the out pointers are valid for the sizes given.
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 || cloaked(hwnd) {
            return false;
        }
        if GetForegroundWindow() == hwnd {
            return true;
        }
        let mut rect: RECT = std::mem::zeroed();
        if GetWindowRect(hwnd, &mut rect) == 0 {
            return false;
        }
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        let seen = |point: &POINT| {
            // The page is a child window, so it's the window it belongs to that counts.
            let there = GetAncestor(WindowFromPoint(*point), GA_ROOT);
            if there == hwnd {
                return true;
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(there, &mut pid);
            pid == std::process::id() && on_top(there)
        };
        let points: Vec<POINT> = (0..GRID.0)
            .flat_map(|x| (0..GRID.1).map(move |y| (x, y)))
            .map(|(x, y)| POINT {
                x: rect.left + width * (2 * x + 1) / (2 * GRID.0),
                y: rect.top + height * (2 * y + 1) / (2 * GRID.1),
            })
            .filter(|point| !MonitorFromPoint(*point, MONITOR_DEFAULTTONULL).is_null())
            .collect();
        let count = points.iter().filter(|point| seen(point)).count();
        !points.is_empty() && count * 10 >= points.len() * 9
    }
}

/// On another virtual desktop, or hidden by Windows itself.
fn cloaked(hwnd: *mut c_void) -> bool {
    let mut cloaked = 0u32;
    // SAFETY: a valid out pointer of the size given; a stale handle only makes the call fail.
    unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED as u32,
            (&raw mut cloaked).cast(),
            size_of::<u32>() as u32,
        )
    };
    cloaked != 0
}

/// The foreground window's process id, 0 without one.
pub fn foreground_pid() -> u32 {
    let mut pid = 0u32;
    // SAFETY: a null window handle leaves `pid` as it is.
    unsafe { GetWindowThreadProcessId(GetForegroundWindow(), &mut pid) };
    pid
}

/// The foreground window: its process id and title.
pub fn foreground() -> Option<(u32, String)> {
    // SAFETY: plain calls on the foreground window handle; the title buffer's length is passed.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let mut buf = [0u16; 512];
        let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
        Some((pid, String::from_utf16_lossy(&buf[..len])))
    }
}

/// Runs `work` on a thread of its own, set up for COM the way Windows' own windows need it
/// (apartment-threaded). None if that didn't work.
pub async fn on_com_thread<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Option<T> {
    use windows::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    let run = move || {
        // SAFETY: a new thread, so COM isn't set up on it yet; closed again once `work` has let go
        // of its objects.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE)
                .ok()
                .ok()?;
            let done = work();
            CoUninitialize();
            Some(done)
        }
    };
    tauri::async_runtime::spawn_blocking(move || std::thread::spawn(run).join())
        .await
        .ok()?
        .ok()?
}

/// For a program without a window of its own: no console either.
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Opens an https URL in the default browser, or an `ms-settings:` page in Windows' settings.
/// Returns false if Windows couldn't.
pub fn open_in_browser(url: &str) -> bool {
    let verb: Vec<u16> = "open".encode_utf16().chain(std::iter::once(0)).collect();
    let file: Vec<u16> = url.encode_utf16().chain(std::iter::once(0)).collect();
    // SAFETY: null-terminated UTF-16 strings; null pointers for the optional arguments.
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    // ShellExecute returns a value above 32 on success.
    result as usize > 32
}

/// A token color as a Win32 COLORREF (0x00BBGGRR).
fn colorref(c: [u8; 3]) -> u32 {
    u32::from(c[0]) | (u32::from(c[1]) << 8) | (u32::from(c[2]) << 16)
}

/// Colors the title bar of one of this app's own windows, keeping the native buttons, snapping
/// and dragging. Windows 11 only; older versions ignore the colors and keep the dark default.
pub fn style_title_bar(hwnd: *mut c_void, caption: [u8; 3], text: [u8; 3], border: [u8; 3]) {
    let dark: i32 = 1;
    let colors = [
        (DWMWA_CAPTION_COLOR, colorref(caption)),
        (DWMWA_TEXT_COLOR, colorref(text)),
        (DWMWA_BORDER_COLOR, colorref(border)),
    ];
    // SAFETY: `hwnd` is a live window of this process; each value is a 4-byte BOOL or COLORREF,
    // matching the size passed. A failure only leaves the default look.
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&raw const dark).cast(),
            4,
        );
        for (attribute, value) in colors {
            DwmSetWindowAttribute(hwnd, attribute as u32, (&raw const value).cast(), 4);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{clock, in_view, is_24_hour, raise, set_on_top, set_shown, show_quietly};
    use std::ffi::c_void;
    use windows_sys::Win32::System::StationsAndDesktops::{
        CloseDesktop, CreateDesktopW, SetThreadDesktop,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GetSystemMetrics, HWND_TOP, SM_CYSCREEN, SWP_NOACTIVATE,
        SetWindowPos, WS_POPUP,
    };
    use windows_sys::w;

    /// A bare window at this place. The style bit is SS_NOTIFY: without it the mouse, and
    /// `WindowFromPoint`, look through it.
    fn window(x: i32, y: i32, width: i32, height: i32) -> *mut c_void {
        let none = std::ptr::null_mut();
        // SAFETY: a system window class; null for what isn't needed.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                w!("Static"),
                w!("try"),
                WS_POPUP | 0x100,
                x,
                y,
                width,
                height,
                none,
                none,
                none,
                none.cast(),
            )
        };
        assert!(!hwnd.is_null());
        hwnd
    }

    /// On a desktop of its own, so nothing shows up on the screen.
    #[test]
    fn sees_whether_a_window_can_be_seen() {
        std::thread::spawn(|| {
            // SAFETY: this thread has no windows yet, so it can change desktops; the handle is
            // closed last. 0x1FF is every right on a desktop.
            let desktop = unsafe {
                CreateDesktopW(
                    w!("cairn-test"),
                    std::ptr::null(),
                    std::ptr::null(),
                    0,
                    0x1FF,
                    std::ptr::null(),
                )
            };
            assert_ne!(unsafe { SetThreadDesktop(desktop) }, 0);
            let place = |hwnd, x, y, width, height| {
                // SAFETY: a window of this thread.
                unsafe { SetWindowPos(hwnd, HWND_TOP, x, y, width, height, SWP_NOACTIVATE) };
            };

            let glance = window(100, 100, 200, 300);
            assert!(!in_view(glance), "not shown yet");
            show_quietly(glance);
            assert!(in_view(glance), "nothing over it");

            let other = window(50, 50, 400, 400);
            show_quietly(other);
            assert!(!in_view(glance), "covered");
            raise(glance);
            assert!(in_view(glance), "in front again");
            place(other, 100, 100, 200, 10);
            assert!(in_view(glance), "a sliver covered");
            place(other, 100, 100, 200, 100);
            assert!(!in_view(glance), "a third covered");
            set_on_top(other, true);
            assert!(in_view(glance), "only Cairn's popup is over it");
            set_shown(other, false);

            // SAFETY: no arguments but the index.
            let bottom = unsafe { GetSystemMetrics(SM_CYSCREEN) };
            place(glance, 100, bottom - 150, 200, 300);
            assert!(in_view(glance), "half off the screen");
            place(glance, -30_000, -30_000, 200, 300);
            assert!(!in_view(glance), "all of it off the screen");

            // SAFETY: windows of this thread, then its desktop.
            unsafe {
                DestroyWindow(other);
                DestroyWindow(glance);
                CloseDesktop(desktop);
            }
        })
        .join()
        .unwrap();
    }

    #[test]
    fn knows_a_24_hour_format() {
        for format in ["HH:mm", "H:mm", "H.mm", "HH'h'mm", "'at' H:mm"] {
            assert!(is_24_hour(format), "{format}");
        }
        for format in ["h:mm tt", "hh:mm tt", "tt h:mm", "h:mm 'H'", "h 'H' mm", ""] {
            assert!(!is_24_hour(format), "{format}");
        }
    }

    #[test]
    fn writes_times_both_ways() {
        let both = |h, m| (clock(h, m, true), clock(h, m, false));
        assert_eq!(both(0, 5), ("12:05".into(), "00:05".into()));
        assert_eq!(both(9, 0), ("9:00".into(), "09:00".into()));
        assert_eq!(both(12, 30), ("12:30".into(), "12:30".into()));
        assert_eq!(both(15, 5), ("3:05".into(), "15:05".into()));
    }
}
