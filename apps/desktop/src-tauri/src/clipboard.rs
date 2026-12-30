//! Secrets on the clipboard (M18). Windows keeps what's copied in its history and can send it to
//! other devices, unless it's marked. The recovery key is copied with those marks, and what other
//! programs mark, like a password manager, isn't offered in the capture window.

use std::ffi::c_void;
use std::thread;
use std::time::Duration;
use tauri::WebviewWindow;
use windows_sys::Win32::Foundation::{GlobalFree, HGLOBAL};
use windows_sys::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows_sys::Win32::System::Memory::{
    GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock,
};

// The formats Windows and clipboard managers look for:
// learn.microsoft.com/windows/win32/dataxchg/clipboard-formats
/// Keeps everything copied with it out of the history and other devices, whatever it holds.
const EXCLUDE: &str = "ExcludeClipboardContentFromMonitorProcessing";
/// A DWORD: 0 keeps it out of the history.
const HISTORY: &str = "CanIncludeInClipboardHistory";
/// A DWORD: 0 keeps it on this PC.
const CLOUD: &str = "CanUploadToCloudClipboard";

/// `CF_UNICODETEXT`, without pulling in a windows-sys feature for one constant.
const UNICODE_TEXT: u32 = 13;

/// Another program can have the clipboard open for a moment.
const TRIES: u32 = 10;
const PAUSE: Duration = Duration::from_millis(20);

/// Copies the recovery key. The error never says what was copied.
#[tauri::command]
// Async, and on a thread where it may block: it can wait for another program.
pub async fn copy_secret(window: WebviewWindow, text: String) -> Result<(), String> {
    copy(window, secret(&text).into()).await
}

/// Copies something that may go to the history and to other devices, like a pairing code to a phone.
#[tauri::command]
pub async fn copy_text(window: WebviewWindow, text: String) -> Result<(), String> {
    copy(window, vec![(Format::Text, utf16(&text))]).await
}

async fn copy(window: WebviewWindow, items: Vec<(Format, Vec<u8>)>) -> Result<(), String> {
    // As a number, because a window handle can't go to another thread.
    let owner = window.hwnd().map(|h| h.0 as isize).ok();
    let copied = match owner.filter(|_| window.label() == "main") {
        Some(owner) => tauri::async_runtime::spawn_blocking(move || put(owner as _, &items))
            .await
            .unwrap_or(false),
        None => false,
    };
    if copied {
        Ok(())
    } else {
        Err("Couldn't copy it".into())
    }
}

/// Whether what's on the clipboard is marked to be left alone.
pub fn marked() -> bool {
    let has = |id: u32| {
        // SAFETY: a plain query; it doesn't open the clipboard.
        id != 0 && unsafe { IsClipboardFormatAvailable(id) } != 0
    };
    let history = format_id(HISTORY);
    is_marked(
        has(format_id(EXCLUDE)),
        has(history).then(|| read(history).unwrap_or_default()),
    )
}

/// `history` is what's in `CanIncludeInClipboardHistory`, if it's there. Unreadable counts as
/// marked: something was meant by it.
fn is_marked(excluded: bool, history: Option<Vec<u8>>) -> bool {
    excluded
        || history.is_some_and(|data| {
            data.first_chunk()
                .is_none_or(|dword| u32::from_ne_bytes(*dword) == 0)
        })
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Format {
    Text,
    Named(&'static str),
}

/// What goes on the clipboard for a secret. The marks come first, so the text is never there
/// without them.
fn secret(text: &str) -> [(Format, Vec<u8>); 4] {
    let no = 0u32.to_ne_bytes().to_vec();
    [
        (Format::Named(EXCLUDE), no.clone()),
        (Format::Named(HISTORY), no.clone()),
        (Format::Named(CLOUD), no),
        (Format::Text, utf16(text)),
    ]
}

/// As the clipboard wants text: with a zero at the end.
fn utf16(text: &str) -> Vec<u8> {
    text.encode_utf16()
        .chain([0])
        .flat_map(u16::to_ne_bytes)
        .collect()
}

/// The number Windows gives a named format, the same in every program. 0 if it can't.
fn format_id(name: &str) -> u32 {
    let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
    // SAFETY: a null-terminated UTF-16 string.
    unsafe { RegisterClipboardFormatW(name.as_ptr()) }
}

/// The open clipboard, closed again when dropped.
struct Clipboard;

impl Clipboard {
    fn open(owner: *mut c_void) -> Option<Self> {
        for left in (0..TRIES).rev() {
            // SAFETY: a window of this app, or null for only reading.
            if unsafe { OpenClipboard(owner) } != 0 {
                return Some(Self);
            }
            if left > 0 {
                thread::sleep(PAUSE);
            }
        }
        None
    }
}

impl Drop for Clipboard {
    fn drop(&mut self) {
        // SAFETY: only exists while this thread has the clipboard open.
        unsafe { CloseClipboard() };
    }
}

/// Memory to hand to the clipboard, freed when dropped before that.
struct Memory(HGLOBAL);

impl Memory {
    fn new(data: &[u8]) -> Option<Self> {
        // SAFETY: the memory is as long as `data`, which is copied while it's locked.
        unsafe {
            let memory = Self(GlobalAlloc(GMEM_MOVEABLE, data.len()));
            if memory.0.is_null() {
                return None;
            }
            let to = GlobalLock(memory.0);
            if to.is_null() {
                return None;
            }
            std::ptr::copy_nonoverlapping(data.as_ptr(), to.cast(), data.len());
            GlobalUnlock(memory.0);
            Some(memory)
        }
    }

    /// Gives it to the clipboard, which must be open and ours. It's Windows' from then on.
    fn give(self, _open: &Clipboard, format: u32) -> bool {
        // SAFETY: moveable memory, unlocked; freed here only if Windows didn't take it.
        let taken = !unsafe { SetClipboardData(format, self.0) }.is_null();
        if taken {
            std::mem::forget(self);
        }
        taken
    }
}

impl Drop for Memory {
    fn drop(&mut self) {
        if !self.0.is_null() {
            // SAFETY: still ours, and not used after this.
            unsafe { GlobalFree(self.0) };
        }
    }
}

/// Replaces what's on the clipboard, all of it or nothing. Windows needs an `owner` window to set
/// anything.
fn put(owner: *mut c_void, contents: &[(Format, Vec<u8>)]) -> bool {
    // All made before the clipboard is touched, so a failure here leaves it as it was.
    let ready: Option<Vec<(u32, Memory)>> = contents
        .iter()
        .map(|(format, data)| {
            let id = match format {
                Format::Text => UNICODE_TEXT,
                Format::Named(name) => format_id(name),
            };
            (id != 0).then_some(())?;
            Some((id, Memory::new(data)?))
        })
        .collect();
    let Some(ready) = ready else {
        return false;
    };
    let Some(open) = Clipboard::open(owner) else {
        return false;
    };
    // SAFETY: this thread has the clipboard open.
    if unsafe { EmptyClipboard() } == 0 {
        return false;
    }
    let done = ready
        .into_iter()
        .all(|(format, memory)| memory.give(&open, format));
    if !done {
        // SAFETY: as above.
        unsafe { EmptyClipboard() };
    }
    done
}

/// What the clipboard holds in a format, if it can be read.
fn read(format: u32) -> Option<Vec<u8>> {
    let _open = Clipboard::open(std::ptr::null_mut())?;
    // SAFETY: the memory is the clipboard's and stays while it's open; it's copied while locked,
    // no further than its size.
    unsafe {
        let memory = GetClipboardData(format);
        if memory.is_null() {
            return None;
        }
        let from = GlobalLock(memory);
        if from.is_null() {
            return None;
        }
        let data = std::slice::from_raw_parts(from.cast::<u8>(), GlobalSize(memory)).to_vec();
        GlobalUnlock(memory);
        Some(data)
    }
}

// Nothing here may touch the real clipboard: the tests run on a PC in use.
#[cfg(test)]
mod tests {
    use super::{CLOUD, EXCLUDE, Format, HISTORY, is_marked, secret};

    #[test]
    fn a_secret_goes_with_its_marks_before_it() {
        let [exclude, history, cloud, text] = secret("Ab-é");
        let no = vec![0; 4];
        assert_eq!(exclude, (Format::Named(EXCLUDE), no.clone()));
        assert_eq!(history, (Format::Named(HISTORY), no.clone()));
        assert_eq!(cloud, (Format::Named(CLOUD), no));
        // UTF-16 with its closing null.
        let utf16 = vec![b'A', 0, b'b', 0, b'-', 0, 0xe9, 0, 0, 0];
        assert_eq!(text, (Format::Text, utf16));
    }

    #[test]
    fn knows_what_is_marked() {
        let dword = |n: u32| Some(n.to_ne_bytes().to_vec());
        assert!(!is_marked(false, None));
        assert!(!is_marked(false, dword(1)));
        assert!(is_marked(true, None));
        assert!(is_marked(true, dword(1)));
        assert!(is_marked(false, dword(0)));
        // Windows may round the memory up.
        assert!(is_marked(false, Some(vec![0; 16])));
        // There, but it couldn't be read.
        assert!(is_marked(false, Some(Vec::new())));
    }
}
