// Утилита продавца: создание ключей и выдача лицензий.
// Файл private.key хранится только у продавца.
use ed25519_dalek::SigningKey;
use mz_shared::{parse_key, parse_request_code, plan, sign_license, License, PLANS};
use std::fs;
use std::io::{self, Write};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

const TRIAL_DAYS: u64 = 7;

fn dir() -> PathBuf {
    std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())).unwrap_or_default()
}

fn ask(prompt: &str) -> String {
    print!("{prompt}: ");
    io::stdout().flush().ok();
    let mut line = String::new();
    io::stdin().read_line(&mut line).ok();
    line.trim().to_string()
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn keygen() -> Result<(), String> {
    let private = dir().join("private.key");
    if private.exists() {
        return Err("private.key уже есть. Новые ключи сделают старые лицензии недействительными.".into());
    }
    let mut seed = [0u8; 32];
    getrandom::getrandom(&mut seed).map_err(|e| e.to_string())?;
    let key = SigningKey::from_bytes(&seed);
    fs::write(&private, hex::encode(seed)).map_err(|e| e.to_string())?;
    fs::write(dir().join("public.key"), hex::encode(key.verifying_key().to_bytes())).map_err(|e| e.to_string())?;
    println!("Готово. private.key храните в тайне и сделайте копию.");
    println!("Содержимое public.key нужно вставить в программу перед сборкой.");
    Ok(())
}

// plan_key: trial, base, pro или enterprise. Проба: пределы Pro на неделю, один компьютер.
// codes: коды компьютеров через запятую
fn issue(plan_key: &str, codes: &str, customer: &str) -> Result<PathBuf, String> {
    let kind = if plan_key == "trial" { "trial" } else { "full" };
    let (key, title, parts, machines, pcs) = plan(if kind == "trial" { "pro" } else { plan_key }).ok_or("Неизвестный тариф")?;
    let pcs = if kind == "trial" { 1 } else { pcs };
    let seed = fs::read_to_string(dir().join("private.key")).map_err(|_| "Нет файла private.key. Сначала создайте ключи.")?;
    let seed = parse_key(&seed).ok_or("Файл private.key поврежден")?;

    let mut hw = Vec::new();
    for code in codes.split([',', ' ', ';']).filter(|c| !c.is_empty()) {
        let pc = parse_request_code(code).ok_or(format!("Код компьютера введен с ошибкой: {code}"))?;
        hw.push(pc.map(hex::encode));
    }
    if hw.is_empty() {
        return Err("Не введен код компьютера".into());
    }
    if pcs != 0 && hw.len() > pcs as usize {
        return Err(format!("Тариф {title} допускает компьютеров: {pcs}"));
    }

    // Журнал: повторная проба на тот же компьютер не выдается
    let journal = dir().join("issued.csv");
    let log = fs::read_to_string(&journal).unwrap_or_default();
    let marks: Vec<String> = hw.iter().map(|pc| pc.join("")).collect();
    if kind == "trial" && log.lines().any(|l| l.contains(";trial;") && marks.iter().any(|m| l.contains(m))) {
        return Err("На этот компьютер пробная лицензия уже выдавалась".into());
    }

    let issued = now();
    let mut rnd = [0u8; 6];
    getrandom::getrandom(&mut rnd).map_err(|e| e.to_string())?;
    let license = License {
        id: hex::encode(rnd),
        customer: customer.to_string(),
        kind: kind.to_string(),
        plan: key.to_string(),
        max_parts: parts,
        max_machines: machines,
        issued,
        expires: if kind == "trial" { issued + TRIAL_DAYS * 86400 } else { 0 },
        hw,
    };
    let text = sign_license(&license, &SigningKey::from_bytes(&seed));

    let out = dir().join("licenses");
    fs::create_dir_all(&out).map_err(|e| e.to_string())?;
    let file = out.join(format!("license_{}_{}_{}.lic", kind, key, license.id));
    fs::write(&file, text).map_err(|e| e.to_string())?;
    let line = format!("{};{};{};{};{};{}\n", issued, license.id, kind, key, customer.replace(';', ","), marks.join(","));
    fs::write(&journal, log + &line).map_err(|e| e.to_string())?;
    Ok(file)
}

fn run(args: &[String]) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("keygen") => keygen(),
        Some(plan @ ("trial" | "base" | "pro" | "enterprise")) if args.len() >= 3 => {
            let file = issue(plan, &args[1], &args[2])?;
            println!("Лицензия сохранена: {}", file.display());
            Ok(())
        }
        _ => Err("Команды: keygen | trial|base|pro|enterprise <коды через запятую> <клиент>".into()),
    }
}

fn menu() {
    loop {
        println!();
        println!("1  Создать ключи (один раз)");
        println!("2  Пробная лицензия на {TRIAL_DAYS} дней, пределы Pro, один компьютер");
        for (i, p) in PLANS.iter().enumerate() {
            println!("{}  Лицензия {}", i + 3, p.1);
        }
        println!("0  Выход");
        let res = match ask("Выбор").as_str() {
            "1" => keygen(),
            c @ ("2" | "3" | "4" | "5") => {
                let plan = match c {
                    "2" => "trial",
                    "3" => PLANS[0].0,
                    "4" => PLANS[1].0,
                    _ => PLANS[2].0,
                };
                let code = ask("Коды компьютеров через запятую");
                let customer = ask("Клиент");
                issue(plan, &code, &customer).map(|f| println!("Лицензия сохранена: {}", f.display()))
            }
            "0" | "" => return,
            _ => Ok(()),
        };
        if let Err(e) = res {
            println!("Ошибка: {e}");
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.is_empty() {
        menu();
    } else if let Err(e) = run(&args) {
        eprintln!("Ошибка: {e}");
        std::process::exit(1);
    }
}
