//! Finds running anti-cheat software by program name, so Navi can step aside. It only reads the
//! list of running programs. Some anti-cheats run all day (Vanguard) or have no program of their
//! own (Ricochet), so for those the games are listed instead.
const PROGRAMS: [(&str, &str); 14] = [
    ("easyanticheat.exe", "Easy Anti-Cheat"),
    ("easyanticheat_eos.exe", "Easy Anti-Cheat"),
    ("beservice.exe", "BattlEye"),
    ("beservice_x64.exe", "BattlEye"),
    ("eaanticheat.gameservice.exe", "EA anticheat"),
    ("gamemon.des", "nProtect GameGuard"),
    ("gamemon64.des", "nProtect GameGuard"),
    ("sguard64.exe", "Anti-Cheat Expert"),
    ("faceitclient.exe", "FACEIT"),
    ("valorant-win64-shipping.exe", "Vanguard"),
    ("league of legends.exe", "Vanguard"),
    ("cod.exe", "Ricochet"),
    ("cs2.exe", "Counter-Strike 2"),
    ("overwatch.exe", "Overwatch 2"),
];

fn by_program(program: &str) -> Option<&'static str> {
    PROGRAMS.iter().find(|(p, _)| p.eq_ignore_ascii_case(program)).map(|(_, name)| *name)
}

/// What a program was started with, to the anti-cheat it is. Under Proton this holds a Windows path, and spaces may
/// be in the name of the file as well as between the arguments.
#[cfg_attr(windows, allow(dead_code))]
fn by_command(command: &str) -> Option<&'static str> {
    let lower = command.to_ascii_lowercase();
    // The first file that ends in .exe or .des, up to a space, a quote or the end.
    let end = lower.char_indices().map(|(at, _)| at).find_map(|at| {
        let rest = &lower[at..];
        let after = rest.strip_prefix(".exe").or_else(|| rest.strip_prefix(".des"))?;
        after.chars().next().is_none_or(|c| c.is_whitespace() || c == '"').then_some(at + 4)
    })?;
    let start = lower[..end].rfind(['/', '\\']).map_or(0, |at| at + 1);
    by_program(&lower[start..end])
}

/// The name of a running anti-cheat. Err when the list could not be read.
#[cfg(target_os = "linux")]
pub fn check() -> std::io::Result<Option<&'static str>> {
    for entry in std::fs::read_dir("/proc")?.flatten() {
        if !entry.file_name().as_encoded_bytes()[0].is_ascii_digit() {
            continue;
        }
        let Ok(raw) = std::fs::read(entry.path().join("cmdline")) else { continue }; // it has just ended
        let command = String::from_utf8_lossy(&raw).replace('\0', " ");
        if let Some(name) = by_command(command.trim_end()) {
            return Ok(Some(name));
        }
    }
    Ok(None)
}

#[cfg(windows)]
pub fn check() -> std::io::Result<Option<&'static str>> {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::*;
    unsafe {
        let list = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if list == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32W>() as u32;
        let mut found = None;
        let mut more = Process32FirstW(list, &mut entry);
        while more != 0 && found.is_none() {
            let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
            found = by_program(&String::from_utf16_lossy(&entry.szExeFile[..len]));
            more = Process32NextW(list, &mut entry);
        }
        CloseHandle(list);
        Ok(found)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn programs_are_known_by_name() {
        assert_eq!(by_program("EasyAntiCheat_EOS.exe"), Some("Easy Anti-Cheat"));
        assert_eq!(by_program("League of Legends.exe"), Some("Vanguard"));
        assert_eq!(by_program("GameMon.des"), Some("nProtect GameGuard"));
        // Vanguard's service can run all day, so on its own it means nothing.
        assert_eq!(by_program("vgc.exe"), None);
    }

    #[test]
    fn and_under_proton_by_command() {
        assert_eq!(by_command("Z:\\games\\EasyAntiCheat\\EasyAntiCheat_EOS.exe -x"), Some("Easy Anti-Cheat"));
        assert_eq!(by_command("/home/me/League of Legends.exe"), Some("Vanguard"));
        assert_eq!(by_command("vim easyanticheat.exe"), None);
        assert_eq!(by_command("/opt/notbeservice.exe"), None);
        assert_eq!(by_command("/usr/bin/bash"), None);
    }

    #[test]
    fn this_pc_has_a_list_to_read() {
        check().unwrap();
    }
}
