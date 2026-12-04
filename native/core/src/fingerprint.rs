// Признаки компьютера: плата, системный диск, идентификатор системы.
use mz_shared::{Hw, NONE};
use sha2::{Digest, Sha256};

fn hash(kind: &str, value: &str) -> [u8; 8] {
    let value = value.trim().to_uppercase();
    if value.is_empty() {
        return NONE;
    }
    let h = Sha256::digest(format!("mz-hw|{kind}|{value}").as_bytes());
    h[..8].try_into().unwrap()
}

pub fn hw() -> Hw {
    let (board, disk, guid) = sys::read();
    [hash("board", &board), hash("disk", &disk), hash("guid", &guid)]
}

// Плата обязательна, плюс диск или система. Без платы нужны оба.
pub fn matches(license: &Hw, current: &Hw) -> bool {
    let eq = |i: usize| license[i] != NONE && license[i] == current[i];
    if license[0] != NONE {
        eq(0) && (eq(1) || eq(2))
    } else {
        eq(1) && eq(2)
    }
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemFirmwareTable(sig: u32, id: u32, buf: *mut u8, size: u32) -> u32;
        fn CreateFileW(name: *const u16, access: u32, share: u32, sec: *mut c_void, disp: u32, flags: u32, tmpl: *mut c_void) -> isize;
        fn DeviceIoControl(h: isize, code: u32, inb: *const c_void, insz: u32, out: *mut c_void, outsz: u32, ret: *mut u32, ovl: *mut c_void) -> i32;
        fn CloseHandle(h: isize) -> i32;
    }
    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(key: isize, sub: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    // UUID платы из таблицы SMBIOS, структура типа 1
    fn board() -> String {
        const RSMB: u32 = 0x5253_4D42;
        unsafe {
            let size = GetSystemFirmwareTable(RSMB, 0, null_mut(), 0);
            if size < 8 {
                return String::new();
            }
            let mut buf = vec![0u8; size as usize];
            let got = GetSystemFirmwareTable(RSMB, 0, buf.as_mut_ptr(), size) as usize;
            let t = &buf[8..got.min(buf.len())];
            let mut p = 0;
            while p + 4 <= t.len() {
                let (kind, len) = (t[p], t[p + 1] as usize);
                if len < 4 {
                    break;
                }
                if kind == 1 && len >= 0x19 && p + 0x18 <= t.len() {
                    let id = &t[p + 8..p + 24];
                    if id.iter().all(|b| *b == 0) || id.iter().all(|b| *b == 0xFF) {
                        return String::new();
                    }
                    return hex::encode(id);
                }
                // Пропуск строк после структуры до двойного нуля
                let mut q = p + len;
                while q + 1 < t.len() && (t[q] != 0 || t[q + 1] != 0) {
                    q += 1;
                }
                p = q + 2;
            }
        }
        String::new()
    }

    // Модель и серийный номер первого физического диска
    fn disk() -> String {
        const QUERY: u32 = 0x002D_1400;
        unsafe {
            let h = CreateFileW(wide(r"\\.\PhysicalDrive0").as_ptr(), 0, 3, null_mut(), 3, 0, null_mut());
            if h == -1 {
                return String::new();
            }
            let query = [0u32; 3];
            let mut out = [0u8; 1024];
            let mut ret = 0u32;
            let ok = DeviceIoControl(h, QUERY, query.as_ptr() as *const c_void, 12, out.as_mut_ptr() as *mut c_void, 1024, &mut ret, null_mut());
            CloseHandle(h);
            if ok == 0 || ret < 28 {
                return String::new();
            }
            let text = |at: usize| -> String {
                let off = u32::from_le_bytes(out[at..at + 4].try_into().unwrap()) as usize;
                if off == 0 || off >= ret as usize {
                    return String::new();
                }
                let end = out[off..].iter().position(|b| *b == 0).map_or(out.len(), |e| off + e);
                String::from_utf8_lossy(&out[off..end]).trim().to_string()
            };
            let serial = text(24);
            if serial.is_empty() {
                return String::new();
            }
            format!("{}|{}", text(16), serial)
        }
    }

    // MachineGuid из реестра
    fn guid() -> String {
        const HKLM: isize = 0x8000_0002u32 as i32 as isize;
        let mut buf = [0u16; 128];
        let mut size = 256u32;
        unsafe {
            let rc = RegGetValueW(
                HKLM,
                wide(r"SOFTWARE\Microsoft\Cryptography").as_ptr(),
                wide("MachineGuid").as_ptr(),
                0x0001_0002,
                null_mut(),
                buf.as_mut_ptr() as *mut c_void,
                &mut size,
            );
            if rc != 0 {
                return String::new();
            }
        }
        let _ = null::<u8>();
        String::from_utf16_lossy(&buf).trim_end_matches('\0').to_string()
    }

    pub fn read() -> (String, String, String) {
        (board(), disk(), guid())
    }
}

// Для разработки и тестов вне Windows
#[cfg(not(windows))]
mod sys {
    pub fn read() -> (String, String, String) {
        let id = std::fs::read_to_string("/etc/machine-id").unwrap_or_default();
        let host = std::fs::read_to_string("/etc/hostname").unwrap_or_default();
        (id.clone(), String::new(), format!("{id}{host}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn match_rules() {
        let a: Hw = [[1; 8], [2; 8], [3; 8]];
        assert!(matches(&a, &a));
        // Замена диска или переустановка системы допустимы по одной
        assert!(matches(&a, &[[1; 8], [9; 8], [3; 8]]));
        assert!(matches(&a, &[[1; 8], [2; 8], [9; 8]]));
        assert!(!matches(&a, &[[1; 8], [9; 8], [9; 8]]));
        // Клон диска на другой плате не проходит
        assert!(!matches(&a, &[[9; 8], [2; 8], [3; 8]]));
        // Плата без номера: нужны и диск, и система
        let b: Hw = [NONE, [2; 8], [3; 8]];
        assert!(matches(&b, &[[7; 8], [2; 8], [3; 8]]));
        assert!(!matches(&b, &[NONE, [2; 8], [9; 8]]));
        assert!(!matches(&[NONE; 3], &[NONE; 3]));
    }

    #[test]
    fn stable_and_present() {
        let h = hw();
        assert_eq!(h, hw());
        assert!(h.iter().any(|p| *p != NONE), "нет ни одного признака компьютера");
        println!("hw = {:?}", h.map(hex::encode));
    }
}
