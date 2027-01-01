// Requests to the services whose language models the assistant works with. They go out from here and not from the
// webview, so that the key never reaches it: the page names a service, a model and a body, and gets the answer. It can
// hand a key over, have it forgotten and ask whether there is one; no command gives a key back.
//
// Where a request goes is settled here too. A service is one of a fixed list with one address each, so a script that is
// not the app's own could at worst spend the key where it is meant to be spent.
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;
use zeroize::Zeroizing;

use crate::{in_keychain, keychain};

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Service {
    Anthropic,
    OpenAi,
    Gemini,
    Mistral,
    DeepSeek,
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Page {
    Keys,
    Privacy,
}

impl Service {
    /// The entry of the system's keychain its key is kept in, apart from the Google sign-in's.
    fn entry(self) -> &'static str {
        match self {
            Service::Anthropic => "ai-anthropic",
            Service::OpenAi => "ai-openai",
            Service::Gemini => "ai-gemini",
            Service::Mistral => "ai-mistral",
            Service::DeepSeek => "ai-deepseek",
        }
    }

    fn address(self, model: &str) -> String {
        match self {
            Service::Anthropic => "https://api.anthropic.com/v1/messages".into(),
            Service::OpenAi => "https://api.openai.com/v1/responses".into(),
            Service::Gemini => format!("https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"),
            Service::Mistral => "https://api.mistral.ai/v1/chat/completions".into(),
            Service::DeepSeek => "https://api.deepseek.com/chat/completions".into(),
        }
    }

    /// The service's own pages: where a key is made, and what it says it does with what it is sent.
    fn page(self, page: Page) -> &'static str {
        match (self, page) {
            (Service::Anthropic, Page::Keys) => "https://platform.claude.com/settings/keys",
            (Service::Anthropic, Page::Privacy) => "https://privacy.claude.com/en/articles/7996868-is-my-data-used-for-model-training",
            (Service::OpenAi, Page::Keys) => "https://platform.openai.com/api-keys",
            (Service::OpenAi, Page::Privacy) => "https://developers.openai.com/api/docs/guides/your-data",
            (Service::Gemini, Page::Keys) => "https://aistudio.google.com/api-keys",
            (Service::Gemini, Page::Privacy) => "https://ai.google.dev/gemini-api/terms",
            (Service::Mistral, Page::Keys) => "https://console.mistral.ai/api-keys",
            (Service::Mistral, Page::Privacy) => "https://legal.mistral.ai/terms/commercial-terms-of-service",
            (Service::DeepSeek, Page::Keys) => "https://platform.deepseek.com/api_keys",
            (Service::DeepSeek, Page::Privacy) => "https://cdn.deepseek.com/policies/en-US/deepseek-privacy-policy.html",
        }
    }

    /// The headers that carry the key, and what else the service wants said in one.
    fn headers(self, key: &str) -> Vec<(&'static str, String)> {
        match self {
            Service::Anthropic => vec![("x-api-key", key.into()), ("anthropic-version", "2023-06-01".into())],
            Service::Gemini => vec![("x-goog-api-key", key.into())],
            _ => vec![("authorization", format!("Bearer {key}"))],
        }
    }
}

/// How long an answer may take: a model that reasons at length is minutes at it.
const TIMEOUT: Duration = Duration::from_secs(300);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// A key in memory, wiped when it is let go of.
type Key = Zeroizing<String>;

#[derive(Default)]
pub struct Assistant {
    /// Keys read or handed over since the app started, so that the keychain is asked once; where the session has no
    /// keychain they are kept here alone, until the app closes.
    keys: Mutex<HashMap<Service, Key>>,
    running: Mutex<Running>,
}

#[derive(Default)]
struct Running {
    /// What stops each request under way.
    stops: HashMap<u32, Box<dyn Fn() + Send>>,
    /// Requests called off before they had started.
    called_off: HashSet<u32>,
}

/// What a service answered. `status` is 0 when nothing came, and `text` is then why.
#[derive(Serialize, Debug, PartialEq)]
pub struct Answer {
    status: u16,
    /// Seconds it asks to be left alone for.
    wait: Option<u64>,
    text: String,
}

impl Answer {
    fn none(why: impl Into<String>) -> Self {
        Answer { status: 0, wait: None, text: why.into() }
    }
}

/// A model's name goes into an address, so it is held to what such names are made of.
fn model_name(model: &str) -> bool {
    !model.is_empty() && model.len() <= 100 && model.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b)) && !model.contains("..")
}

/// A key as it was pasted, without the space round it; none when it cannot be one.
fn tidy_key(key: &str) -> Option<Key> {
    let key = key.trim();
    (!key.is_empty() && key.len() <= 1000 && key.bytes().all(|b| b.is_ascii_graphic())).then(|| Zeroizing::new(key.to_string()))
}

/// What a service said, without the key: some repeat the one they refuse, and what comes back goes to the page.
fn without_key(text: String, key: &str) -> String {
    if text.contains(key) {
        text.replace(key, "…")
    } else {
        text
    }
}

/// Sends one request. An error never names the headers, where the key is.
async fn send(address: &str, service: Service, key: &str, body: String, timeout: Duration) -> Answer {
    if rustls::crypto::CryptoProvider::get_default().is_none() {
        // Fails only when something else put one in place meanwhile, which does as well.
        let _ = rustls::crypto::ring::default_provider().install_default();
    }
    // No redirect is followed: it would take the key along to wherever it points.
    // Nothing but TLS carries a key; the stand-ins of the tests have none.
    let client = match reqwest::Client::builder().https_only(!cfg!(test)).redirect(reqwest::redirect::Policy::none()).connect_timeout(CONNECT_TIMEOUT).timeout(timeout).build() {
        Ok(client) => client,
        Err(err) => return Answer::none(err.to_string()),
    };
    let mut request = client.post(address).header("content-type", "application/json").body(body);
    for (name, value) in service.headers(key) {
        let Ok(mut value) = reqwest::header::HeaderValue::from_str(&Zeroizing::new(value)) else {
            return Answer::none("This is not a key");
        };
        // Never written out, whatever logs a request.
        value.set_sensitive(true);
        request = request.header(name, value);
    }
    let response = match request.send().await {
        Ok(response) => response,
        Err(err) => return Answer::none(err.without_url().to_string()),
    };
    let status = response.status().as_u16();
    let wait = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.trim().parse().ok());
    match response.text().await {
        Ok(text) => Answer { status, wait, text: without_key(text, key) },
        Err(err) => Answer::none(err.without_url().to_string()),
    }
}

async fn key_of(assistant: &State<'_, Assistant>, service: Service) -> Option<Key> {
    if let Some(key) = assistant.keys.lock().unwrap().get(&service) {
        return Some(key.clone());
    }
    let key = in_keychain(move || keychain::read(service.entry())).await.ok().flatten().map(Zeroizing::new)?;
    assistant.keys.lock().unwrap().insert(service, key.clone());
    Some(key)
}

/// Keeps a service's key, in place of any that was there. Says whether the system's keychain took it; where there is
/// none the key lasts until the app closes.
#[tauri::command]
pub async fn ai_set_key(assistant: State<'_, Assistant>, service: Service, key: String) -> Result<bool, String> {
    let key = tidy_key(&Zeroizing::new(key)).ok_or("This is not a key")?;
    let secret = key.clone();
    let kept = in_keychain(move || keychain::write(service.entry(), &secret)).await.is_ok();
    assistant.keys.lock().unwrap().insert(service, key);
    Ok(kept)
}

/// Forgets a service's key, here and in the keychain.
#[tauri::command]
pub async fn ai_remove_key(assistant: State<'_, Assistant>, service: Service) -> Result<(), String> {
    let held = assistant.keys.lock().unwrap().remove(&service).is_some();
    match in_keychain(move || keychain::remove(service.entry())).await {
        // With no keychain the key was here alone, and is gone.
        Err(_) if held && !matches!(in_keychain(move || keychain::read(service.entry())).await, Ok(Some(_))) => Ok(()),
        done => done,
    }
}

/// Whether there is a key for a service.
#[tauri::command]
pub async fn ai_has_key(assistant: State<'_, Assistant>, service: Service) -> Result<bool, String> {
    Ok(key_of(&assistant, service).await.is_some())
}

/// Sends a body to a service, for one of its models, with the key kept for it. `id` is what `ai_cancel` calls it off by;
/// the answer is then none.
#[tauri::command]
pub async fn ai_request(assistant: State<'_, Assistant>, id: u32, service: Service, model: String, body: String) -> Result<Answer, String> {
    if !model_name(&model) {
        return Err("This is not the name of a model".into());
    }
    let Some(key) = key_of(&assistant, service).await else {
        return Ok(Answer { status: 401, wait: None, text: "There is no key for this service".into() });
    };
    let task = {
        let mut running = assistant.running.lock().unwrap();
        if running.called_off.remove(&id) {
            return Ok(Answer::none("Canceled"));
        }
        let task = tauri::async_runtime::spawn(async move { send(&service.address(&model), service, &key, body, TIMEOUT).await });
        let handle = task.inner().abort_handle();
        running.stops.insert(id, Box::new(move || handle.abort()));
        task
    };
    let answer = task.await.unwrap_or_else(|_| Answer::none("Canceled"));
    assistant.running.lock().unwrap().stops.remove(&id);
    Ok(answer)
}

/// Calls a request off: the connection is dropped, and the request is answered with nothing.
#[tauri::command]
pub fn ai_cancel(assistant: State<'_, Assistant>, id: u32) {
    let mut running = assistant.running.lock().unwrap();
    match running.stops.remove(&id) {
        Some(stop) => stop(),
        None => {
            running.called_off.insert(id);
        }
    }
}

/// Opens one of a service's own pages in the browser.
#[tauri::command]
pub fn ai_open_page(app: AppHandle, service: Service, page: Page) -> Result<(), String> {
    app.opener().open_url(service.page(page), None::<&str>).map_err(|err| format!("Could not open the browser: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::mpsc;

    /// A stand-in for a service: answers one request with `reply`, and gives what it was sent.
    fn stand_in(reply: &'static str) -> (String, mpsc::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/v1", listener.local_addr().unwrap());
        let (told, heard) = mpsc::channel();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut seen = Vec::new();
            let mut chunk = [0; 4096];
            // The body of these tests ends the request.
            while !seen.ends_with(b"{\"a\":1}") {
                let n = stream.read(&mut chunk).unwrap();
                if n == 0 {
                    break;
                }
                seen.extend_from_slice(&chunk[..n]);
            }
            told.send(String::from_utf8(seen).unwrap()).unwrap();
            stream.write_all(reply.as_bytes()).unwrap();
            // An empty reply is a service that never answers: the connection stays open until the other end goes.
            if reply.is_empty() {
                let _ = stream.read(&mut chunk);
                let _ = told.send("gone".into());
            }
        });
        (address, heard)
    }

    fn ask(address: String, timeout: Duration) -> Answer {
        tauri::async_runtime::block_on(send(&address, Service::Anthropic, "secret", "{\"a\":1}".into(), timeout))
    }

    #[test]
    fn a_request_carries_the_key_and_the_answer_comes_back_whole() {
        let (address, heard) = stand_in("HTTP/1.1 429 Too Many Requests\r\nretry-after: 7\r\ncontent-length: 4\r\n\r\nbusy");
        assert_eq!(ask(address, TIMEOUT), Answer { status: 429, wait: Some(7), text: "busy".into() });
        let sent = heard.recv_timeout(Duration::from_secs(10)).unwrap().to_lowercase();
        assert!(sent.starts_with("post /v1 ") && sent.contains("x-api-key: secret") && sent.contains("anthropic-version: 2023-06-01"));
    }

    #[test]
    fn a_service_that_repeats_the_key_does_not_give_it_to_the_page() {
        let (address, _sent) = stand_in("HTTP/1.1 401 Unauthorized\r\ncontent-length: 22\r\n\r\nrefused: secret secret");
        assert_eq!(ask(address, TIMEOUT), Answer { status: 401, wait: None, text: "refused: … …".into() });
    }

    #[test]
    fn a_redirect_is_not_followed() {
        let (elsewhere, heard) = stand_in("HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n");
        let reply: &'static str = Box::leak(format!("HTTP/1.1 307 Temporary Redirect\r\nlocation: {elsewhere}\r\ncontent-length: 0\r\n\r\n").into_boxed_str());
        let (address, _sent) = stand_in(reply);
        assert_eq!(ask(address, TIMEOUT).status, 307);
        assert!(heard.try_recv().is_err());
    }

    #[test]
    fn no_answer_in_time_is_an_answer_of_nothing_that_does_not_name_the_key() {
        let (address, _heard) = stand_in("");
        let answer = ask(address, Duration::from_millis(200));
        assert_eq!(answer.status, 0);
        assert!(!answer.text.contains("secret"));
    }

    #[test]
    fn a_request_called_off_drops_its_connection() {
        let (address, heard) = stand_in("");
        let task = tauri::async_runtime::spawn(async move { send(&address, Service::Mistral, "secret", "{\"a\":1}".into(), TIMEOUT).await });
        assert!(heard.recv_timeout(Duration::from_secs(10)).unwrap().contains("{\"a\":1}"));
        task.inner().abort_handle().abort();
        assert!(tauri::async_runtime::block_on(task).is_err());
        assert_eq!(heard.recv_timeout(Duration::from_secs(10)).unwrap(), "gone");
    }

    #[test]
    fn every_service_has_an_address_and_an_entry_of_its_own() {
        let all = [Service::Anthropic, Service::OpenAi, Service::Gemini, Service::Mistral, Service::DeepSeek];
        let entries: HashSet<_> = all.iter().map(|s| s.entry()).collect();
        assert_eq!(entries.len(), all.len());
        assert!(!entries.contains(crate::SIGN_IN_ENTRY));
        assert!(all.iter().all(|s| [s.address("m-1.0").as_str(), s.page(Page::Keys), s.page(Page::Privacy)].iter().all(|a| a.starts_with("https://"))));
        let named: Vec<Service> = serde_json::from_str(r#"["anthropic","openai","gemini","mistral","deepseek"]"#).unwrap();
        assert_eq!(named, all);
        assert!(serde_json::from_str::<Service>("\"https://example.com\"").is_err());
    }

    /// Writes to the keychain of the session: run it in one of its own (see the test of the keychain in lib.rs).
    #[test]
    #[ignore = "needs a system keychain (a desktop session); CI has none"]
    fn each_service_keeps_a_key_of_its_own_in_the_keychain() {
        let all = [Service::Anthropic, Service::OpenAi, Service::Gemini, Service::Mistral, Service::DeepSeek];
        for service in all {
            keychain::write(service.entry(), &format!("key of {}", service.entry())).unwrap();
        }
        for service in all {
            assert_eq!(keychain::read(service.entry()).unwrap(), Some(format!("key of {}", service.entry())));
            keychain::remove(service.entry()).unwrap();
            assert_eq!(keychain::read(service.entry()).unwrap(), None);
        }
    }

    #[test]
    fn only_names_of_models_and_keys_pass() {
        assert!(model_name("gemini-3.5-flash") && model_name("gpt-6.2-sol"));
        for bad in ["", "../v1/files", "a/b", "a?b", "a:b", "a..b", "a b"] {
            assert!(!model_name(bad), "{bad}");
        }
        assert_eq!(tidy_key(" sk-abc\n").as_deref().map(String::as_str), Some("sk-abc"));
        for bad in ["", "  ", "two words", "line\nbreak", "clé"] {
            assert!(tidy_key(bad).is_none(), "{bad}");
        }
    }
}
