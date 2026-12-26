//! What an agent using this PC may do without asking (D-019, D-041). Pure, so every rule is tested
//! on any system. Each rule only ever adds a question; none can take one away.

use serde::Deserialize;

/// The user's own limits, given when they allow an agent to use the PC. They can only narrow what it may do.
#[derive(Debug, Clone, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Limits {
    /// Ask before every step that changes something, not only the risky ones.
    #[serde(default)]
    pub ask_every_step: bool,
    /// Programs it may use, by executable name without ".exe". Null means any that isn't off limits.
    #[serde(default)]
    pub only: Option<Vec<String>>,
}

impl Limits {
    pub fn allows(&self, exe: &str) -> bool {
        self.only.as_ref().is_none_or(|list| list.iter().any(|a| a.trim().eq_ignore_ascii_case(exe)))
    }
}

/// Apps an agent may not read or touch, by executable name without ".exe".
const PROTECTED: &[&str] = &[
    "cmd", "powershell", "powershell_ise", "pwsh", "windowsterminal", "wt", "conhost", "openconsole", "mintty", "bash", "wsl", "alacritty", "wezterm-gui",
    "code", "code - insiders", "cursor", "windsurf", "antigravity", "antigravity ide", "devenv", "idea64", "pycharm64", "webstorm64",
    "1password", "bitwarden", "keepass", "keepassxc", "lastpass", "dashlane", "protonpass", "nordpass",
    "regedit", "mmc", "taskmgr", "systemsettings", "control", "securityhealthui", "securityhealthsystray", "consent", "credentialuibroker", "logonui", "msiexec", "wscript", "cscript", "mshta", "rundll32",
];

pub fn is_protected(exe: &str) -> bool {
    PROTECTED.contains(&exe.to_lowercase().as_str())
}

/// Whole words. English first, then the words for sending, paying, deleting, installing, agreeing and
/// signing in used by common apps in other languages.
const RISKY: &[&str] = &[
    "send", "submit", "post", "publish", "tweet", "share", "pay", "buy", "purchase", "order", "checkout", "subscribe", "unsubscribe", "donate", "transfer", "withdraw", "bid", "trade", "sell", "book", "reserve",
    "confirm", "delete", "remove", "erase", "clear", "discard", "empty", "reset", "uninstall", "install", "update", "accept", "agree", "allow", "authorize", "authorise", "approve", "grant", "consent", "enable", "disable",
    "login", "logout", "signin", "signout", "sign", "log", "register", "run", "execute", "open anyway", "shutdown", "restart", "upload", "download", "invite", "call", "yes", "ok", "continue", "proceed", "replace", "don",
    // Spanish and Portuguese
    "enviar", "envía", "publicar", "compartir", "compartilhar", "partilhar", "pagar", "comprar", "pedir", "pedido", "suscribirse", "assinar", "transferir", "confirmar", "eliminar", "borrar", "excluir", "apagar", "quitar", "remover", "descartar", "vaciar", "esvaziar", "restablecer", "redefinir", "instalar", "desinstalar", "actualizar", "atualizar", "aceptar", "aceitar", "permitir", "autorizar", "aprobar", "aprovar", "iniciar", "cerrar", "entrar", "sair", "registrarse", "registrar", "ejecutar", "executar", "reiniciar", "apagar", "subir", "carregar", "descargar", "baixar", "transferência", "invitar", "convidar", "llamar", "ligar", "sí", "sim", "continuar", "reemplazar", "substituir",
    // French
    "envoyer", "publier", "partager", "payer", "acheter", "commander", "abonner", "virement", "confirmer", "valider", "supprimer", "effacer", "retirer", "vider", "réinitialiser", "installer", "désinstaller", "accepter", "autoriser", "approuver", "connecter", "déconnecter", "connexion", "inscrire", "exécuter", "redémarrer", "éteindre", "téléverser", "télécharger", "inviter", "appeler", "oui", "continuer", "remplacer",
    // German
    "senden", "absenden", "veröffentlichen", "teilen", "bezahlen", "zahlen", "kaufen", "bestellen", "abonnieren", "überweisen", "bestätigen", "löschen", "entfernen", "verwerfen", "leeren", "zurücksetzen", "installieren", "deinstallieren", "aktualisieren", "akzeptieren", "annehmen", "zustimmen", "zulassen", "erlauben", "genehmigen", "anmelden", "abmelden", "registrieren", "ausführen", "herunterfahren", "hochladen", "herunterladen", "einladen", "anrufen", "ja", "weiter", "fortfahren", "ersetzen",
    // Italian
    "invia", "inviare", "pubblica", "condividi", "paga", "acquista", "compra", "ordina", "abbonati", "bonifico", "conferma", "elimina", "cancella", "rimuovi", "svuota", "ripristina", "installa", "disinstalla", "aggiorna", "accetta", "consenti", "autorizza", "approva", "accedi", "esci", "registrati", "esegui", "riavvia", "arresta", "carica", "scarica", "invita", "chiama", "sì", "continua", "sostituisci",
    // Dutch, Polish, Turkish, Swedish, Danish, Norwegian, Indonesian, Vietnamese
    "verzenden", "versturen", "verstuur", "plaatsen", "delen", "betalen", "kopen", "bestellen", "bevestigen", "verwijderen", "wissen", "installeren", "bijwerken", "accepteren", "toestaan", "akkoord", "inloggen", "aanmelden", "uitloggen", "uitvoeren", "downloaden", "uploaden", "bellen", "doorgaan", "vervangen",
    "wyślij", "opublikuj", "udostępnij", "zapłać", "kup", "zamów", "potwierdź", "usuń", "wyczyść", "zainstaluj", "odinstaluj", "zaktualizuj", "akceptuj", "zaakceptuj", "zezwól", "zgadzam", "zaloguj", "wyloguj", "uruchom", "pobierz", "prześlij", "zadzwoń", "tak", "kontynuuj", "zastąp",
    "gönder", "yayınla", "paylaş", "öde", "sipariş", "onayla", "sil", "kaldır", "temizle", "yükle", "güncelle", "kabul", "izin", "giriş", "çıkış", "kaydol", "çalıştır", "indir", "davet", "ara", "evet", "tamam", "devam", "değiştir",
    "skicka", "publicera", "dela", "betala", "köp", "beställ", "bekräfta", "radera", "ta bort", "installera", "uppdatera", "acceptera", "godkänn", "tillåt", "fortsätt", "send", "del", "betal", "køb", "kjøp", "bestil", "bekræft", "bekreft", "slet", "slett", "fjern", "tillad", "tillat", "godkend", "godkjenn", "fortsæt", "fortsett", "ja",
    "kirim", "bagikan", "bayar", "beli", "pesan", "konfirmasi", "hapus", "pasang", "perbarui", "setuju", "izinkan", "masuk", "keluar", "daftar", "jalankan", "unggah", "unduh", "ya", "lanjutkan", "ganti",
    "gửi", "đăng", "mua", "xóa", "xoá",
];

/// Parts of words, for languages that add endings or write without spaces.
const RISKY_PARTS: &[&str] = &[
    // Russian and Ukrainian
    "отправ", "надісла", "опублик", "опублік", "подели", "поділи", "оплат", "сплат", "купит", "купит", "купів", "заказ", "замов", "перевести", "перевод", "переказ", "подтверд", "підтверд", "удал", "видал", "очист", "сброс", "скинути", "установ", "встанов", "обнов", "онов", "принять", "прийня", "соглас", "погодж", "разреш", "дозвол", "одобр", "войти", "вход", "увійти", "выйти", "вийти", "зарегистр", "выполнить", "запуст", "перезагр", "загруз", "скача", "пригласи", "позвон", "продолж", "продовж", "замен", "замін",
    // Chinese, simplified and traditional
    "发送", "發送", "傳送", "提交", "发布", "發佈", "發布", "分享", "支付", "付款", "购买", "購買", "下单", "下單", "订购", "訂購", "订阅", "訂閱", "转账", "轉帳", "确认", "確認", "确定", "確定", "删除", "刪除", "移除", "清空", "清除", "重置", "安装", "安裝", "卸载", "解除安裝", "更新", "接受", "同意", "允许", "允許", "授权", "授權", "批准", "登录", "登入", "登出", "退出", "注册", "註冊", "运行", "執行", "重启", "上传", "上傳", "下载", "下載", "邀请", "邀請", "呼叫", "拨打", "继续", "繼續", "替换", "取代",
    // Japanese
    "送信", "投稿", "公開", "共有", "支払", "購入", "注文", "登録", "振込", "確定", "削除", "消去", "破棄", "初期化", "リセット", "インストール", "同意", "許可", "承認", "ログイン", "ログアウト", "サインイン", "実行", "再起動", "アップロード", "ダウンロード", "招待", "発信", "はい", "続行", "置換", "置き換え",
    // Korean
    "보내기", "전송", "게시", "공유", "결제", "구매", "주문", "구독", "송금", "이체", "확인", "삭제", "제거", "비우기", "초기화", "설치", "업데이트", "동의", "수락", "허용", "승인", "로그인", "로그아웃", "가입", "실행", "다시 시작", "업로드", "다운로드", "초대", "통화", "예", "계속", "바꾸기",
    // Hindi, Malayalam, Tamil
    "भेज", "पोस्ट", "साझा", "शेयर", "भुगतान", "खरीद", "ख़रीद", "ऑर्डर", "पुष्टि", "हटा", "मिटा", "इंस्टॉल", "अपडेट", "स्वीकार", "सहमत", "अनुमति", "लॉग", "साइन", "जारी", "हाँ", "ठीक",
    "അയയ്ക്ക", "അയക്ക", "പങ്കിട", "പണമടയ്ക്ക", "വാങ്ങ", "ഓർഡർ", "സ്ഥിരീകരി", "ഇല്ലാതാക്ക", "നീക്കം", "ഇൻസ്റ്റാൾ", "അംഗീകരി", "അനുവദി", "സമ്മതി", "ലോഗിൻ", "തുടര", "ശരി",
    "அனுப்பு", "பகிர்", "செலுத்து", "வாங்கு", "ஆர்டர்", "உறுதி", "நீக்கு", "நிறுவு", "ஏற்", "அனுமதி", "உள்நுழை", "தொடர", "சரி",
    // Arabic, Persian, Hebrew
    "إرسال", "ارسال", "أرسل", "نشر", "مشاركة", "دفع", "شراء", "طلب", "تأكيد", "تاكيد", "حذف", "إزالة", "مسح", "تثبيت", "تحديث", "قبول", "موافق", "سماح", "السماح", "تسجيل", "تشغيل", "تحميل", "تنزيل", "نعم", "متابعة", "استبدال",
    "پرداخت", "خرید", "سفارش", "تأیید", "تایید", "نصب", "پذیرش", "اجازه", "ورود", "بله", "ادامه",
    "שלח", "שליחה", "פרסם", "שתף", "שלם", "תשלום", "קנה", "רכישה", "הזמן", "אישור", "אשר", "מחק", "הסר", "התקן", "עדכן", "קבל", "הסכם", "אפשר", "התחבר", "כניסה", "הפעל", "הורד", "כן", "המשך",
    // Greek, Thai, Vietnamese phrases
    "αποστολή", "δημοσίευση", "κοινοποίηση", "πληρωμή", "αγορά", "παραγγελία", "επιβεβαίωση", "διαγραφή", "κατάργηση", "εγκατάσταση", "αποδοχή", "συμφωνώ", "επιτρέπ", "σύνδεση", "συνέχεια", "ναι",
    "ส่ง", "โพสต์", "แชร์", "ชำระ", "จ่าย", "ซื้อ", "สั่ง", "ยืนยัน", "ลบ", "ติดตั้ง", "ยอมรับ", "อนุญาต", "เข้าสู่ระบบ", "ตกลง", "ใช่", "ดำเนินการต่อ",
    "chia sẻ", "thanh toán", "đặt hàng", "xác nhận", "cài đặt", "đồng ý", "cho phép", "đăng nhập", "tiếp tục",
];

/// Controls whose name suggests something hard to undo.
pub fn is_risky(name: &str) -> bool {
    let lower = name.to_lowercase();
    lower.split(|c: char| !c.is_alphanumeric()).any(|w| RISKY.contains(&w)) || RISKY_PARTS.iter().any(|p| lower.contains(p))
}

/// Alphabets the lists above cover.
fn known_script(c: char) -> bool {
    !c.is_alphabetic()
        || matches!(c as u32,
            0..=0x052F | 0x0590..=0x06FF | 0x0750..=0x077F | 0x0900..=0x097F | 0x0B80..=0x0BFF | 0x0D00..=0x0D7F | 0x0E00..=0x0E7F
            | 0x1E00..=0x1FFF | 0x3040..=0x30FF | 0x3400..=0x9FFF | 0xAC00..=0xD7AF | 0xFB50..=0xFEFF | 0xFF00..=0xFFEF)
}

/// Whether using a control asks first. `kind` is what it is, and `id` the name its developer gave it,
/// which is usually English whatever language the app is shown in ("btnSend").
pub fn control_asks(kind: &str, name: &str, id: &str) -> bool {
    if is_risky(name) || is_risky(&split_words(id)) {
        return true;
    }
    // A button in a language not covered, or with no words at all (an icon), can't be judged by name.
    let unreadable = !name.chars().all(known_script) || !name.chars().any(char::is_alphanumeric);
    kind == "button" && unreadable
}

/// "btnSendMessage_2" as "btn Send Message 2".
fn split_words(id: &str) -> String {
    let mut out = String::with_capacity(id.len() + 8);
    let mut lower = false;
    for c in id.chars() {
        if c.is_uppercase() && lower {
            out.push(' ');
        }
        lower = c.is_lowercase();
        out.push(if c.is_alphanumeric() { c } else { ' ' });
    }
    out
}

/// Enter often sends or submits, so it asks, except for a plain search or web address.
pub fn enter_needs_confirmation(field: &str, value: &str) -> bool {
    let field = field.to_lowercase();
    let lookup = field.contains("address") || field.contains("search");
    // A long address or one with a query could carry what is on screen to a website.
    !lookup || value.chars().count() > 120 || value.contains(['?', '#', '@', '%'])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protects_sensitive_apps_and_flags_risky_controls() {
        for exe in ["PowerShell", "WindowsTerminal", "KeePassXC", "regedit", "SystemSettings", "Code"] {
            assert!(is_protected(exe), "{exe}");
        }
        assert!(!is_protected("notepad"));
        for name in ["Send", "Send message", "Place order", "Delete permanently", "Buy now", "Don't save", "OK", "SIGN IN"] {
            assert!(is_risky(name), "{name}");
        }
        for name in ["Bold", "New tab", "Sender name", "File", "Postpone"] {
            assert!(!is_risky(name), "{name}");
        }
    }

    #[test]
    fn knows_risky_words_in_other_languages() {
        for name in ["Enviar mensaje", "Jetzt kaufen", "Löschen", "Supprimer définitivement", "ELIMINA", "Отправить", "Удалить файл", "发送", "確認付款", "削除", "결제하기", "भेजें", "അയയ്ക്കുക", "அனுப்பு", "إرسال", "שלח", "Gönder", "Wyślij", "ยืนยัน", "Αποστολή", "Xác nhận"] {
            assert!(is_risky(name), "{name}");
        }
        for name in ["Fett", "Archivo", "Fichier", "Файл", "文件", "ファイル", "파일", "फ़ाइल", "ملف"] {
            assert!(!is_risky(name), "{name}");
        }
    }

    #[test]
    fn asks_when_a_button_cannot_be_judged_by_its_name() {
        assert!(control_asks("button", "➤", ""));
        assert!(control_asks("button", "გაგზავნა", ""), "Georgian is not covered");
        assert!(control_asks("button", "Go", "btnSendMessage"));
        assert!(control_asks("item", "Go", "delete-row_3"));
        assert!(!control_asks("button", "Bold", "BoldButton"));
        assert!(!control_asks("item", "გამარჯობა", "row3"), "only buttons do things by themselves");
        assert!(!control_asks("button", "Sender", "SenderFilter"));
    }

    #[test]
    fn limits_only_narrow() {
        assert!(Limits::default().allows("anything"));
        let some = Limits { only: Some(vec!["Notepad".into()]), ..Default::default() };
        assert!(some.allows("notepad") && !some.allows("chrome"));
        assert!(!Limits { only: Some(vec![]), ..Default::default() }.allows("notepad"));
        let read: Limits = serde_json::from_str(r#"{"askEveryStep":true}"#).unwrap();
        assert_eq!(read, Limits { ask_every_step: true, only: None });
    }

    #[test]
    fn enter_asks_unless_it_is_a_plain_search() {
        assert!(enter_needs_confirmation("Message", "hi"));
        assert!(!enter_needs_confirmation("Address and search bar", "weather in Kochi"));
        assert!(enter_needs_confirmation("Address and search bar", "https://x.example/?d=secret"));
    }
}
