// Общий формат: код компьютера и файл лицензии с подписью Ed25519.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

// Признаки компьютера: плата, диск, идентификатор Windows. Нули: признака нет.
pub type Hw = [[u8; 8]; 3];
pub const NONE: [u8; 8] = [0; 8];

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PREFIX: &str = "MZLIC1";

// Тарифы: ключ, название, деталей в партии, станков, компьютеров. Ноль: без предела.
pub const PLANS: [(&str, &str, u32, u32, u32); 3] = [
    ("base", "Базовый", 100, 1, 1),
    ("pro", "Pro", 1000, 10, 4),
    ("enterprise", "Enterprise", 0, 0, 0),
];

pub fn plan(key: &str) -> Option<(&'static str, &'static str, u32, u32, u32)> {
    PLANS.iter().find(|p| p.0 == key).copied()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct License {
    pub id: String,
    pub customer: String,
    pub kind: String,
    pub plan: String,
    pub max_parts: u32,
    pub max_machines: u32,
    pub issued: u64,
    pub expires: u64,
    // Компьютеры, на которых лицензия действует
    pub hw: Vec<[String; 3]>,
}

impl License {
    pub fn hw_list(&self) -> Vec<Hw> {
        self.hw
            .iter()
            .map(|pc| {
                let mut out = [NONE; 3];
                for (i, s) in pc.iter().enumerate() {
                    if let Ok(b) = hex::decode(s) {
                        if b.len() == 8 {
                            out[i].copy_from_slice(&b);
                        }
                    }
                }
                out
            })
            .collect()
    }
}

fn checksum(data: &[u8]) -> [u8; 2] {
    let h = Sha256::digest(data);
    [h[0], h[1]]
}

// Код компьютера: версия, три признака, контрольная сумма
pub fn request_code(hw: &Hw) -> String {
    let mut bytes = vec![1u8];
    for part in hw {
        bytes.extend_from_slice(part);
    }
    let sum = checksum(&bytes);
    bytes.extend_from_slice(&sum);

    let mut chars = String::new();
    let mut acc = 0u32;
    let mut bits = 0;
    for b in bytes {
        acc = (acc << 8) | b as u32;
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            chars.push(ALPHABET[((acc >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        chars.push(ALPHABET[((acc << (5 - bits)) & 31) as usize] as char);
    }
    let groups: Vec<String> = chars.as_bytes().chunks(4).map(|c| String::from_utf8_lossy(c).into_owned()).collect();
    groups.join("-")
}

pub fn parse_request_code(code: &str) -> Option<Hw> {
    let mut bytes = Vec::new();
    let mut acc = 0u32;
    let mut bits = 0;
    for c in code.chars().filter(|c| c.is_ascii_alphanumeric()) {
        let v = ALPHABET.iter().position(|&a| a as char == c.to_ascii_uppercase())? as u32;
        acc = (acc << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            bytes.push(((acc >> bits) & 255) as u8);
        }
    }
    if bytes.len() < 27 || bytes[0] != 1 || checksum(&bytes[..25]) != bytes[25..27] {
        return None;
    }
    let mut hw = [NONE; 3];
    for (i, part) in hw.iter_mut().enumerate() {
        part.copy_from_slice(&bytes[1 + i * 8..9 + i * 8]);
    }
    Some(hw)
}

pub fn sign_license(license: &License, key: &SigningKey) -> String {
    let payload = serde_json::to_vec(license).unwrap();
    let sig = key.sign(&payload);
    format!("{}.{}.{}", PREFIX, B64.encode(&payload), B64.encode(sig.to_bytes()))
}

// Разбор файла лицензии с проверкой подписи
pub fn verify_license(text: &str, public: &[u8; 32]) -> Option<License> {
    let mut parts = text.trim().split('.');
    if parts.next()? != PREFIX {
        return None;
    }
    let payload = B64.decode(parts.next()?).ok()?;
    let sig = B64.decode(parts.next()?).ok()?;
    let sig = Signature::from_bytes(sig.as_slice().try_into().ok()?);
    let key = VerifyingKey::from_bytes(public).ok()?;
    key.verify_strict(&payload, &sig).ok()?;
    serde_json::from_slice(&payload).ok()
}

pub fn parse_key(hex_text: &str) -> Option<[u8; 32]> {
    hex::decode(hex_text.trim()).ok()?.as_slice().try_into().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn code_roundtrip() {
        let hw: Hw = [[1, 2, 3, 4, 5, 6, 7, 8], NONE, [9; 8]];
        let code = request_code(&hw);
        assert_eq!(parse_request_code(&code), Some(hw));
        assert_eq!(parse_request_code(&code.to_lowercase()), Some(hw));
        let broken = code.replacen(&code[0..1], if &code[0..1] == "0" { "1" } else { "0" }, 1);
        assert_eq!(parse_request_code(&broken), None);
    }

    #[test]
    fn license_signature() {
        let key = SigningKey::from_bytes(&[7; 32]);
        let public = key.verifying_key().to_bytes();
        let lic = License {
            id: "a1".into(),
            customer: "Завод".into(),
            kind: "trial".into(),
            plan: "pro".into(),
            max_parts: 1000,
            max_machines: 10,
            issued: 100,
            expires: 200,
            hw: vec![["0102030405060708".into(), "".into(), "0909090909090909".into()]],
        };
        let text = sign_license(&lic, &key);
        let back = verify_license(&text, &public).unwrap();
        assert_eq!(back.customer, "Завод");
        assert_eq!(back.hw_list()[0][0], [1, 2, 3, 4, 5, 6, 7, 8]);
        assert_eq!(back.hw_list()[0][1], NONE);
        assert_eq!(plan("base").unwrap().2, 100);
        assert!(plan("gold").is_none());

        // Чужой ключ и правка содержимого не проходят
        let other = SigningKey::from_bytes(&[8; 32]).verifying_key().to_bytes();
        assert!(verify_license(&text, &other).is_none());
        let parts: Vec<&str> = text.split('.').collect();
        let forged = serde_json::to_vec(&License { expires: 0, ..lic }).unwrap();
        let fake = format!("{}.{}.{}", parts[0], B64.encode(forged), parts[2]);
        assert!(verify_license(&fake, &public).is_none());
    }
}
