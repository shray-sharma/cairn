//! The backup folder (M18). The server writes the encrypted backups, as a Windows service that has
//! no rights in the person's folders. Only the app, running as the person, can suggest or pick a
//! folder and let the service into it.

use crate::win;
use serde::Serialize;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Component, Path, PathBuf, Prefix};
use std::process::Command;
use tauri::{AppHandle, Manager, WebviewWindow};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_ADD_SUBDIRECTORY, FILE_FLAG_BACKUP_SEMANTICS, GetDiskFreeSpaceExW, GetDriveTypeW,
    GetLogicalDrives, GetVolumeInformationW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    WRITE_DAC,
};
use windows_sys::Win32::System::IO::DeviceIoControl;
use windows_sys::Win32::System::Ioctl::{IOCTL_STORAGE_GET_DEVICE_NUMBER, STORAGE_DEVICE_NUMBER};

/// LocalService, the account the server runs as. By SID: its name depends on Windows' language.
const LOCAL_SERVICE: &str = "*S-1-5-19";

// Without pulling in a windows-sys feature for each.
const DRIVE_FIXED: u32 = 3;
const FILE_PERSISTENT_ACLS: u32 = 8;
const FILE_DEVICE_DISK: u32 = 7;

// What the UI maps to a text.
const NOT_ALLOWED: &str = "not_allowed";
const MISSING: &str = "missing";
const FAILED: &str = "failed";

#[derive(Serialize)]
pub struct BackupFolder {
    path: String,
    /// On the same physical disk as Cairn's data, so a broken drive takes both.
    same_disk: bool,
}

/// A folder on another disk, if this PC has one. Nothing is created yet.
#[tauri::command]
// Async, and on a thread where it may block: a sleeping drive takes seconds to answer.
pub async fn suggest_backup_folder(app: AppHandle) -> Option<BackupFolder> {
    let name = folder_name(&app);
    tauri::async_runtime::spawn_blocking(move || suggest(&name))
        .await
        .ok()
        .flatten()
}

/// Windows' own folder window. None when it's cancelled.
#[tauri::command]
// Async, and on a thread of its own: the window needs one, and stays open as long as it likes.
pub async fn pick_backup_folder(window: WebviewWindow) -> Option<BackupFolder> {
    // As a number, because a window handle can't go to another thread.
    let owner = window.hwnd().ok()?.0 as isize;
    let name = folder_name(window.app_handle());
    let chosen = match win::on_com_thread(move || dialog::pick(owner)).await? {
        Ok(chosen) => chosen?,
        Err(e) => {
            eprintln!("folder window: {e}");
            return None;
        }
    };
    tauri::async_runtime::spawn_blocking(move || BackupFolder {
        path: backup_folder(&chosen, &name).to_string_lossy().into_owned(),
        same_disk: system_place().same_disk(&Place::of(&chosen)),
    })
    .await
    .ok()
}

/// Makes the folder and lets the server write in it. The error is `not_allowed`, `missing` or
/// `failed`.
#[tauri::command]
// Async, and on a thread where it may block: it waits for the drive.
pub async fn prepare_backup_folder(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || prepare(Path::new(&path)))
        .await
        .map_err(|_| FAILED.to_string())?
        .map_err(str::to_string)
}

// ---- Paths ----

/// "Cairn backup". Named after the edition, so two of them never share one.
fn folder_name(app: &AppHandle) -> String {
    format!("{} backup", app.package_info().name)
}

/// The backup folder in the chosen one, or that itself if it's already called that.
fn backup_folder(chosen: &Path, folder: &str) -> PathBuf {
    match chosen.file_name() {
        Some(name) if name.eq_ignore_ascii_case(folder) => chosen.to_path_buf(),
        _ => chosen.join(folder),
    }
}

/// The folders on a path with a drive letter, lowercased, after the letter itself. None for
/// anything else: relative, on the network, or with `..` in it.
fn parts(path: &Path) -> Option<Vec<String>> {
    let mut components = path.components();
    let Some(Component::Prefix(prefix)) = components.next() else {
        return None;
    };
    let Prefix::Disk(letter) = prefix.kind() else {
        return None;
    };
    if components.next() != Some(Component::RootDir) {
        return None;
    }
    let mut parts = vec![char::from(letter).to_lowercase().to_string()];
    for component in components {
        let Component::Normal(name) = component else {
            return None;
        };
        parts.push(name.to_string_lossy().to_lowercase());
    }
    Some(parts)
}

/// Whether backups may go here: not a drive's root, and not in one of the `forbidden` folders.
fn allowed(path: &Path, forbidden: &[PathBuf]) -> bool {
    parts(path).is_some_and(|path| {
        path.len() > 1
            && !forbidden
                .iter()
                .filter_map(|f| parts(f))
                .any(|f| path.starts_with(&f))
    })
}

/// Windows, Program Files, ProgramData, and Cairn's own folder if it was installed elsewhere.
fn forbidden() -> Vec<PathBuf> {
    [
        "SystemRoot",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "ProgramData",
    ]
    .iter()
    .filter_map(std::env::var_os)
    .map(PathBuf::from)
    .chain(
        std::env::current_exe()
            .ok()
            .and_then(|exe| exe.parent().map(PathBuf::from)),
    )
    .flat_map(|p| [resolve(&p).unwrap_or_else(|_| p.clone()), p])
    .collect()
}

/// Where the path really is, past links, short names and stand-in letters. It has to exist.
fn resolve(path: &Path) -> io::Result<PathBuf> {
    let real = fs::canonicalize(path)?;
    // As usually written; a network path keeps its long form, which `parts` refuses.
    let plain = real
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .filter(|s| !s.starts_with(r"UNC\"))
        .map(PathBuf::from);
    Ok(plain.unwrap_or(real))
}

// ---- Disks ----

/// Where something is: its drive letter, and its physical disk if Windows says.
#[derive(Clone, Copy, PartialEq, Debug)]
struct Place {
    letter: Option<char>,
    disk: Option<u32>,
}

impl Place {
    fn of(path: &Path) -> Self {
        let path = resolve(path).unwrap_or_else(|_| path.to_path_buf());
        Self {
            letter: parts(&path).and_then(|p| p[0].chars().next()),
            disk: volume(&path).and_then(|v| disk(&v)),
        }
    }

    /// By disk, because two letters can be on one. By letter if a disk isn't known.
    fn same_disk(&self, other: &Self) -> bool {
        match (self.disk, other.disk) {
            (Some(a), Some(b)) => a == b,
            _ => self.letter == other.letter,
        }
    }
}

/// Where Cairn's data is.
fn system_place() -> Place {
    let data = std::env::var_os("ProgramData").unwrap_or_else(|| r"C:\ProgramData".into());
    Place::of(Path::new(&data))
}

struct Drive {
    root: PathBuf,
    place: Place,
    free: u64,
    /// This person can put the folder on it.
    writable: bool,
}

/// The drive to suggest: on another disk than `system`, with the most free space. One without a
/// known disk may be a cloud drive, which the server can't count on.
fn choose(drives: &[Drive], system: Place) -> Option<&Drive> {
    drives
        .iter()
        .filter(|d| d.writable && d.place.disk.is_some() && !d.place.same_disk(&system))
        .max_by_key(|d| d.free)
}

fn suggest(folder: &str) -> Option<BackupFolder> {
    let drives = fixed_drives(folder);
    let drive = choose(&drives, system_place())?;
    Some(BackupFolder {
        path: drive.root.join(folder).to_string_lossy().into_owned(),
        same_disk: false,
    })
}

fn fixed_drives(folder: &str) -> Vec<Drive> {
    // SAFETY: no arguments; one bit per letter.
    let letters = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|i| letters & (1 << i) != 0)
        .filter_map(|i| {
            let root = PathBuf::from(format!(r"{}:\", char::from(b'A' + i)));
            let name = wide(&root);
            let mut free = 0u64;
            // SAFETY: a null-terminated path and one out pointer; the others may be null. A
            // locked drive or one without a disk in it fails, and is left out.
            let ready = unsafe {
                GetDriveTypeW(name.as_ptr()) == DRIVE_FIXED
                    && GetDiskFreeSpaceExW(
                        name.as_ptr(),
                        &mut free,
                        std::ptr::null_mut(),
                        std::ptr::null_mut(),
                    ) != 0
            };
            ready.then(|| Drive {
                place: Place::of(&root),
                writable: may_use(&root, folder),
                free,
                root,
            })
        })
        .collect()
}

/// Whether this person can make the backup folder on a drive, or change the one that's there.
/// Asks by opening it with that right, which changes nothing.
fn may_use(root: &Path, folder: &str) -> bool {
    let folder = root.join(folder);
    if folder.exists() {
        folder.is_dir() && (!has_permissions(&folder) || open(&folder, WRITE_DAC).is_ok())
    } else {
        open(root, FILE_ADD_SUBDIRECTORY).is_ok()
    }
}

/// Opens an existing folder or volume with just these rights.
fn open(path: &Path, access: u32) -> io::Result<File> {
    OpenOptions::new()
        .access_mode(access)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
}

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

/// The volume a path is on, as `\\?\Volume{…}\`. None for a network drive.
fn volume(path: &Path) -> Option<PathBuf> {
    let path = wide(path);
    // The mount point is never longer than the path, apart from a closing backslash.
    let mut mount = vec![0u16; path.len().max(4) + 1];
    let mut name = [0u16; 64];
    // SAFETY: null-terminated paths, and buffers with their lengths.
    let found = unsafe {
        GetVolumePathNameW(path.as_ptr(), mount.as_mut_ptr(), mount.len() as u32) != 0
            && GetVolumeNameForVolumeMountPointW(
                mount.as_ptr(),
                name.as_mut_ptr(),
                name.len() as u32,
            ) != 0
    };
    let len = name.iter().position(|&c| c == 0)?;
    found.then(|| std::ffi::OsString::from_wide(&name[..len]).into())
}

/// The number of a volume's physical disk. Needs no admin rights: the volume is opened without any.
fn disk(volume: &Path) -> Option<u32> {
    // Without the backslash it's the volume, with it the volume's root folder.
    let device = open(Path::new(volume.to_str()?.trim_end_matches('\\')), 0).ok()?;
    let mut number = STORAGE_DEVICE_NUMBER::default();
    let mut returned = 0u32;
    // SAFETY: an open handle, and an out struct of the size given.
    let ok = unsafe {
        DeviceIoControl(
            device.as_raw_handle(),
            IOCTL_STORAGE_GET_DEVICE_NUMBER,
            std::ptr::null(),
            0,
            (&raw mut number).cast(),
            size_of::<STORAGE_DEVICE_NUMBER>() as u32,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    // Cloud drives have a number too, but aren't a disk. All ones: a disk reached in several ways,
    // which has none.
    (ok != 0 && number.DeviceType == FILE_DEVICE_DISK && number.DeviceNumber != u32::MAX)
        .then_some(number.DeviceNumber)
}

/// False on a drive that keeps no permissions (exFAT): everyone can write there.
fn has_permissions(path: &Path) -> bool {
    let Some(volume) = volume(path) else {
        return true;
    };
    let mut flags = 0u32;
    // SAFETY: a null-terminated volume name and one out pointer; the rest may be null.
    let ok = unsafe {
        GetVolumeInformationW(
            wide(&volume).as_ptr(),
            std::ptr::null_mut(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut flags,
            std::ptr::null_mut(),
            0,
        )
    };
    ok == 0 || flags & FILE_PERSISTENT_ACLS != 0
}

// ---- Preparing ----

fn prepare(path: &Path) -> Result<(), &'static str> {
    let forbidden = forbidden();
    if !allowed(path, &forbidden) {
        return Err(NOT_ALLOWED);
    }
    // Checked again where it really is, before anything is made there.
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(NOT_ALLOWED);
    };
    let real = match resolve(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => resolve(parent).map(|p| p.join(name)),
        found => found,
    }
    .map_err(|e| code(&e))?;
    if !allowed(&real, &forbidden) {
        return Err(NOT_ALLOWED);
    }
    let made = !real.exists();
    if made {
        fs::create_dir(&real).map_err(|e| code(&e))?;
    } else if !real.is_dir() {
        return Err(FAILED);
    }
    let given = give_access(&real);
    if given.is_err() && made {
        // Only ever an empty folder.
        let _ = fs::remove_dir(&real);
    }
    given
}

fn code(e: &io::Error) -> &'static str {
    match e.kind() {
        ErrorKind::PermissionDenied => NOT_ALLOWED,
        ErrorKind::NotFound => MISSING,
        _ => FAILED,
    }
}

/// Modify for LocalService, on the folder and all that's in it. Adds to what's there.
fn give_access(folder: &Path) -> Result<(), &'static str> {
    if !has_permissions(folder) {
        return Ok(());
    }
    // icacls doesn't say why it failed in a way that can be read in every language.
    drop(open(folder, WRITE_DAC).map_err(|e| code(&e))?);
    let done = icacls()
        .arg(folder)
        .arg("/grant")
        .arg(format!("{LOCAL_SERVICE}:(OI)(CI)M"))
        .output();
    match done {
        Ok(output) if output.status.success() => Ok(()),
        Ok(output) => {
            eprintln!("icacls: {}", output.status);
            Err(FAILED)
        }
        Err(e) => {
            eprintln!("icacls: {e}");
            Err(FAILED)
        }
    }
}

/// Windows' own tool for permissions, by its full path and without a console window.
fn icacls() -> Command {
    let windows = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
    let mut command = Command::new(Path::new(&windows).join(r"System32\icacls.exe"));
    command.creation_flags(win::CREATE_NO_WINDOW);
    command
}

/// The folder window, through COM.
mod dialog {
    use std::path::PathBuf;
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
    use windows::Win32::UI::Shell::{
        FOLDERID_Documents, FOS_FORCEFILESYSTEM, FOS_PICKFOLDERS, FileOpenDialog, IFileOpenDialog,
        IShellItem, KF_FLAG_DEFAULT, SHGetKnownFolderItem, SIGDN_FILESYSPATH,
    };
    use windows::core::{HRESULT, Result};

    /// Blocks until the window is closed. Only on a [`crate::win::on_com_thread`].
    pub fn pick(owner: isize) -> Result<Option<PathBuf>> {
        // SAFETY: such a thread has COM set up, as apartment-threaded.
        unsafe { show(HWND(owner as _)) }
    }

    /// # Safety
    /// COM must be set up on this thread, as apartment-threaded.
    unsafe fn show(owner: HWND) -> Result<Option<PathBuf>> {
        // SAFETY: plain COM calls; the path Windows allocated is freed once it's copied.
        unsafe {
            let window: IFileOpenDialog =
                CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
            window.SetOptions(window.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)?;
            // Only for the first time; later Windows starts where it was last.
            let documents: Result<IShellItem> =
                SHGetKnownFolderItem(&FOLDERID_Documents, KF_FLAG_DEFAULT, None);
            if let Ok(documents) = documents {
                let _ = window.SetDefaultFolder(&documents);
            }
            match window.Show(Some(owner)) {
                Err(e) if e.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => return Ok(None),
                shown => shown?,
            }
            let name = window.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
            let path = name.to_string();
            CoTaskMemFree(Some(name.0 as _));
            Ok(Some(path?.into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        Drive, FAILED, MISSING, NOT_ALLOWED, Place, allowed, backup_folder, choose, icacls,
        prepare, system_place,
    };
    use std::fs;
    use std::path::{Path, PathBuf};

    #[test]
    fn puts_the_backups_in_a_folder_of_their_own() {
        for (chosen, folder) in [
            (r"D:\", r"D:\Cairn backup"),
            (r"D:\Stuff", r"D:\Stuff\Cairn backup"),
            (r"D:\Cairn backup", r"D:\Cairn backup"),
            (r"D:\cairn BACKUP\", r"D:\cairn BACKUP\"),
            (r"D:\Cairn backup\Old", r"D:\Cairn backup\Old\Cairn backup"),
        ] {
            let found = backup_folder(Path::new(chosen), "Cairn backup");
            assert_eq!(found, Path::new(folder));
        }
        // Another edition's folder isn't this one's.
        assert_eq!(
            backup_folder(Path::new(r"D:\Cairn backup"), "Cairn Test backup"),
            Path::new(r"D:\Cairn backup\Cairn Test backup")
        );
    }

    #[test]
    fn refuses_roots_and_windows_own_folders() {
        let forbidden = [
            r"C:\Windows",
            r"C:\Program Files",
            r"C:\Program Files (x86)",
            r"C:\ProgramData",
        ]
        .map(PathBuf::from);
        let ok = |path: &str| allowed(Path::new(path), &forbidden);
        for path in [
            r"D:\Cairn backup",
            "D:/Cairn backup/",
            r"C:\Users\me\Documents\Cairn backup",
            r"C:\Windows old\Cairn backup",
            r"D:\Windows\Cairn backup",
        ] {
            assert!(ok(path), "{path}");
        }
        for path in [
            "",
            "Cairn backup",
            r"\Cairn backup",
            r"D:Cairn backup",
            r"D:\",
            "d:/",
            r"D:\.",
            r"C:\Windows",
            r"c:\WINDOWS\Cairn backup",
            "C:/program files/Cairn backup",
            r"C:\\Program Files (X86)\\Cairn backup",
            r"C:\programdata/Cairn backup",
            r"C:\Users\..\Windows\Cairn backup",
            r"\\server\share\Cairn backup",
            r"\\?\C:\Windows\Cairn backup",
        ] {
            assert!(!ok(path), "{path}");
        }
    }

    fn place(letter: char, disk: Option<u32>) -> Place {
        Place {
            letter: Some(letter),
            disk,
        }
    }

    fn drive(letter: char, disk: Option<u32>, free: u64, writable: bool) -> Drive {
        Drive {
            root: format!(r"{letter}:\").into(),
            place: place(letter, disk),
            free,
            writable,
        }
    }

    #[test]
    fn compares_disks_and_only_then_letters() {
        assert!(place('c', Some(0)).same_disk(&place('d', Some(0))));
        assert!(!place('c', Some(0)).same_disk(&place('d', Some(1))));
        assert!(!place('c', Some(0)).same_disk(&place('d', None)));
        assert!(place('c', None).same_disk(&place('c', Some(0))));
        // This PC's own answer.
        assert!(system_place().same_disk(&system_place()));
        assert!(system_place().letter.is_some());
    }

    #[test]
    fn suggests_the_roomiest_drive_on_another_disk() {
        let system = place('c', Some(0));
        let pick = |drives: &[Drive]| choose(drives, system).map(|d| d.root.clone());
        let c = || drive('c', Some(0), 900, true);
        // D is a second letter on the same disk.
        let d = || drive('d', Some(0), 800, true);
        assert_eq!(pick(&[]), None);
        assert_eq!(pick(&[c(), d()]), None);
        let e = drive('e', Some(1), 100, true);
        let f = drive('f', Some(2), 300, true);
        let g = drive('g', Some(3), 500, false);
        let cloud = drive('h', None, 700, true);
        assert_eq!(pick(&[c(), d(), e, f, g, cloud]), Some(r"f:\".into()));
    }

    /// The folder's permissions, in Windows' own notation.
    fn permissions(path: &Path, out: &Path) -> String {
        let saved = icacls().arg(path).arg("/save").arg(out).output().unwrap();
        assert!(saved.status.success());
        let bytes = fs::read(out).unwrap();
        let text: Vec<u16> = bytes
            .as_chunks::<2>()
            .0
            .iter()
            .map(|b| u16::from_le_bytes(*b))
            .collect();
        String::from_utf16(&text).unwrap()
    }

    #[test]
    fn lets_the_server_into_the_folder_and_keeps_everyone_else() {
        let temp = std::env::temp_dir().join(format!("cairn-{}-backups", std::process::id()));
        fs::create_dir_all(&temp).unwrap();
        let (folder, out) = (temp.join("Cairn backup"), temp.join("acl.txt"));
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("before"), "").unwrap();
        let before = permissions(&folder, &out);
        assert!(!before.contains(";LS)"));

        // Twice is fine, and so is making it.
        assert_eq!(prepare(&folder), Ok(()));
        assert_eq!(prepare(&folder), Ok(()));
        let after = permissions(&folder, &out);
        // Modify, inherited by files and folders. LS is S-1-5-19.
        assert_eq!(after.matches("(A;OICI;0x1301bf;;;LS)").count(), 1);
        for entry in before.split('(').skip(1).filter_map(|s| s.split_once(')')) {
            assert!(after.contains(entry.0), "{}", entry.0);
        }
        fs::write(folder.join("after"), "").unwrap();
        for file in ["before", "after"] {
            let inside = permissions(&folder.join(file), &out);
            assert!(inside.contains("(A;ID;0x1301bf;;;LS)"), "{file}: {inside}");
        }

        let made = temp.join("New");
        assert_eq!(prepare(&made), Ok(()));
        assert!(permissions(&made, &out).contains(";LS)"));

        assert_eq!(prepare(&temp.join("no").join("such")), Err(MISSING));
        assert_eq!(prepare(&out), Err(FAILED));
        assert_eq!(prepare(Path::new(r"C:\")), Err(NOT_ALLOWED));
        fs::remove_dir_all(&temp).unwrap();
    }
}
