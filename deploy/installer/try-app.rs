// Stands in for the desktop app in try.ts: no window, and it says how it was started. With "wait"
// it stays open, to be closed.
#![windows_subsystem = "windows"]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "wait") {
        std::thread::sleep(std::time::Duration::from_secs(300));
    } else {
        // Where try.ts looks. It's started by Windows, so nothing can be passed to it.
        let file = std::env::temp_dir().join("cairn-try-app.txt");
        let _ = std::fs::write(file, format!("started {}", args.join(" ")));
    }
}
