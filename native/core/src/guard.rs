// Проверка лицензии: подпись, привязка к компьютеру, срок, перевод часов.
use crate::fingerprint;
use mz_shared::{parse_key, request_code, verify_license, Hw, License};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const PUBLIC_KEY: &str = include_str!("../../public.key");
const CACHE_SECS: u64 = 20;
const DAY: u64 = 86400;
// Допуск на перевод часов назад
const BACK_LIMIT: u64 = 2 * 3600;

#[derive(Clone)]
pub struct Status {
    pub valid: bool,
    pub kind: String,
    pub customer: String,
    pub plan: String,
    pub max_parts: u32,
    pub max_machines: u32,
    pub pcs: usize,
    pub expires: u64,
    pub days_left: u64,
    pub reason: String,
    pub code: String,
}

static CACHE: Mutex<Option<(Instant, String, Status)>> = Mutex::new(None);

pub fn refresh() {
    *CACHE.lock().unwrap() = None;
}

pub fn status(base: &str) -> Status {
    let mut cache = CACHE.lock().unwrap();
    if let Some((at, dir, st)) = cache.as_ref() {
        if dir == base && at.elapsed().as_secs() < CACHE_SECS {
            return st.clone();
        }
    }
    let st = check(Path::new(base), &parse_key(PUBLIC_KEY).unwrap_or([0; 32]), now());
    *cache = Some((Instant::now(), base.to_string(), st.clone()));
    st
}

// Работа разрешена: лицензия действует, станок и число деталей в пределах тарифа
pub fn allowed(base: &str, machine: u32, parts: usize) -> bool {
    let st = status(base);
    st.valid
        && machine >= 1
        && (st.max_machines == 0 || machine <= st.max_machines)
        && (st.max_parts == 0 || parts <= st.max_parts as usize)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

pub fn check(base: &Path, public: &[u8; 32], now: u64) -> Status {
    let hw = fingerprint::hw();
    let mut st = Status {
        valid: false,
        kind: String::new(),
        customer: String::new(),
        plan: String::new(),
        max_parts: 0,
        max_machines: 0,
        pcs: 0,
        expires: 0,
        days_left: 0,
        reason: String::new(),
        code: request_code(&hw),
    };
    let fail = |mut st: Status, reason: &str| {
        st.reason = reason.to_string();
        st
    };

    let Ok(text) = std::fs::read_to_string(base.join("license.lic")) else {
        return fail(st, "Лицензия не установлена");
    };
    let Some(lic) = verify_license(&text, public) else {
        return fail(st, "Файл лицензии поврежден или выдан не для этой программы");
    };
    if !lic.hw_list().iter().any(|pc| fingerprint::matches(pc, &hw)) {
        return fail(st, "Лицензия выдана для другого компьютера");
    }
    st.kind = lic.kind.clone();
    st.customer = lic.customer.clone();
    st.expires = lic.expires;

    // Срок проверяется только у лицензий с датой окончания
    if lic.expires != 0 {
        if now + DAY < lic.issued {
            return fail(st, "Системное время неверно: дата раньше выдачи лицензии");
        }
        let seen = last_seen(base, &lic, &hw).max(os_time());
        if now + BACK_LIMIT < seen {
            return fail(st, "Системное время переведено назад");
        }
        save_seen(base, &lic, &hw, now.max(seen));
        if now >= lic.expires {
            return fail(st, "Пробный период закончился");
        }
        st.days_left = (lic.expires - now).div_ceil(DAY);
    }
    st.plan = lic.plan.clone();
    st.max_parts = lic.max_parts;
    st.max_machines = lic.max_machines;
    st.pcs = lic.hw.len();
    st.valid = true;
    st
}

// Последнее виденное время хранится в нескольких местах с контрольной суммой
fn stamp(lic: &License, hw: &Hw, ts: u64) -> String {
    let mut h = Sha256::new();
    h.update(b"mz-seen-7c1e");
    for part in hw {
        h.update(part);
    }
    h.update(lic.id.as_bytes());
    h.update(ts.to_le_bytes());
    format!("{}:{}", ts, hex::encode(&h.finalize()[..8]))
}

fn read_stamp(text: &str, lic: &License, hw: &Hw) -> u64 {
    let ts = text.trim().split(':').next().and_then(|t| t.parse::<u64>().ok()).unwrap_or(0);
    if ts != 0 && stamp(lic, hw, ts) == text.trim() {
        ts
    } else {
        0
    }
}

fn stores(base: &Path) -> Vec<PathBuf> {
    let mut list = vec![base.join("data").join("state.bin")];
    for var in ["ProgramData", "LOCALAPPDATA", "XDG_CACHE_HOME"] {
        if let Ok(dir) = std::env::var(var) {
            list.push(Path::new(&dir).join("MzvState").join("s.bin"));
        }
    }
    list
}

fn last_seen(base: &Path, lic: &License, hw: &Hw) -> u64 {
    let files = stores(base).into_iter().filter_map(|p| std::fs::read_to_string(p).ok());
    let reg = registry::read();
    files.chain(reg).map(|t| read_stamp(&t, lic, hw)).max().unwrap_or(0)
}

fn save_seen(base: &Path, lic: &License, hw: &Hw, ts: u64) {
    let text = stamp(lic, hw, ts);
    for p in stores(base) {
        if let Some(dir) = p.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(p, &text);
    }
    registry::write(&text);
}

// Время по системным файлам: они обновляются сами и выдают перевод часов
fn os_time() -> u64 {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
    let files = [r"System32\winevt\Logs\System.evtx", r"System32\winevt\Logs\Application.evtx", r"System32\config\SOFTWARE"];
    files
        .iter()
        .filter_map(|f| std::fs::metadata(Path::new(&root).join(f)).ok())
        .filter_map(|m| m.modified().ok())
        .filter_map(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .max()
        .unwrap_or(0)
}

#[cfg(windows)]
mod registry {
    use std::ffi::c_void;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegGetValueW(key: isize, sub: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
        fn RegSetKeyValueW(key: isize, sub: *const u16, value: *const u16, kind: u32, data: *const c_void, size: u32) -> i32;
    }
    const HKCU: isize = 0x8000_0001u32 as i32 as isize;
    const SUB: &str = r"Software\MzvState";

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    pub fn read() -> Option<String> {
        let mut buf = [0u16; 128];
        let mut size = 256u32;
        let rc = unsafe { RegGetValueW(HKCU, wide(SUB).as_ptr(), wide("s").as_ptr(), 2, std::ptr::null_mut(), buf.as_mut_ptr() as *mut c_void, &mut size) };
        (rc == 0).then(|| String::from_utf16_lossy(&buf).trim_end_matches('\0').to_string())
    }

    pub fn write(text: &str) {
        let data = wide(text);
        unsafe {
            RegSetKeyValueW(HKCU, wide(SUB).as_ptr(), wide("s").as_ptr(), 1, data.as_ptr() as *const c_void, (data.len() * 2) as u32);
        }
    }
}

#[cfg(not(windows))]
mod registry {
    pub fn read() -> Option<String> {
        None
    }
    pub fn write(_text: &str) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;
    use mz_shared::sign_license;

    fn setup(name: &str) -> (PathBuf, SigningKey, [u8; 32]) {
        let dir = std::env::temp_dir().join(format!("mz-guard-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        // Отдельная папка для копий метки времени
        std::env::set_var("XDG_CACHE_HOME", dir.join("cache"));
        std::env::set_var("LOCALAPPDATA", dir.join("cache"));
        std::env::set_var("ProgramData", dir.join("cache"));
        let key = SigningKey::from_bytes(&[5; 32]);
        let public = key.verifying_key().to_bytes();
        (dir, key, public)
    }

    fn license(kind: &str, issued: u64, expires: u64, hw: Vec<Hw>) -> License {
        License {
            id: "t1".into(),
            customer: "Тест".into(),
            kind: kind.into(),
            plan: "pro".into(),
            max_parts: 1000,
            max_machines: 10,
            issued,
            expires,
            hw: hw.into_iter().map(|pc| pc.map(hex::encode)).collect(),
        }
    }

    #[test]
    fn license_checks() {
        let (dir, key, public) = setup("a");
        let hw = fingerprint::hw();
        let t0 = now();
        let file = dir.join("license.lic");

        assert_eq!(check(&dir, &public, t0).reason, "Лицензия не установлена");

        std::fs::write(&file, "MZLIC1.abc.def").unwrap();
        assert!(check(&dir, &public, t0).reason.starts_with("Файл лицензии поврежден"));

        let other: Hw = [[1; 8], [2; 8], [3; 8]];
        std::fs::write(&file, sign_license(&license("full", t0, 0, vec![other]), &key)).unwrap();
        assert_eq!(check(&dir, &public, t0).reason, "Лицензия выдана для другого компьютера");

        std::fs::write(&file, sign_license(&license("full", t0, 0, vec![other, hw]), &key)).unwrap();
        let st = check(&dir, &public, t0);
        assert!(st.valid && st.kind == "full" && st.customer == "Тест");
        // Лицензия на два компьютера, этот второй в списке
        assert_eq!((st.pcs, st.max_parts, st.max_machines), (2, 1000, 10));
        // Чужой открытый ключ лицензию не принимает
        assert!(!check(&dir, &[9; 32], t0).valid);

        // Проба: идет, заканчивается, перевод часов назад ловится
        std::fs::write(&file, sign_license(&license("trial", t0, t0 + 7 * DAY, vec![hw]), &key)).unwrap();
        let st = check(&dir, &public, t0 + 10);
        assert!(st.valid && st.days_left == 7);
        assert_eq!(check(&dir, &public, t0 + 6 * DAY).days_left, 1);
        assert_eq!(check(&dir, &public, t0 + 8 * DAY).reason, "Пробный период закончился");
        assert_eq!(check(&dir, &public, t0 + DAY).reason, "Системное время переведено назад");
        assert_eq!(check(&dir, &public, t0 - 3 * DAY).reason, "Системное время неверно: дата раньше выдачи лицензии");

        // Удаление одной копии метки не помогает
        std::fs::remove_file(dir.join("data").join("state.bin")).unwrap();
        assert_eq!(check(&dir, &public, t0 + DAY).reason, "Системное время переведено назад");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
