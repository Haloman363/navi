// Navi's own window uses the pages of src/ and a few files of public/. Only those go into the program.
use std::{fs, path::Path};

fn main() {
    let ui = Path::new("ui");
    fs::create_dir_all(ui.join("public/fonts")).unwrap();
    for (from, to) in [
        ("../src/home.js", "home.js"),
        ("../src/home.css", "home.css"),
        ("../src/home.html", "home.html"),
        ("../public/ui.css", "public/ui.css"),
        ("../public/fairy.svg", "public/fairy.svg"),
        ("../public/fonts/inter-variable.woff2", "public/fonts/inter-variable.woff2"),
    ] {
        println!("cargo:rerun-if-changed={from}");
        let mut data = fs::read(from).unwrap_or_else(|err| panic!("{from}: {err}"));
        if to == "home.html" {
            // The page may talk to the program it is in, and to nothing else.
            let page = String::from_utf8(data).unwrap();
            let open = page.replace("default-src 'self';", "default-src 'self'; connect-src ipc: http://ipc.localhost;");
            assert_ne!(page, open, "home.html has no policy to add to");
            data = open.into_bytes();
        }
        if fs::read(ui.join(to)).ok().as_ref() != Some(&data) {
            fs::write(ui.join(to), data).unwrap();
        }
    }
    let commands = tauri_build::AppManifest::new().commands(&["home", "tool"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).unwrap();
}
