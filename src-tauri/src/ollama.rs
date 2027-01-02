// Language models on the user's own computer, run by Ollama. Apart from the services of ai.rs, since nothing here has a key
// and nothing leaves the computer: the address is always this machine's own, no proxy is asked, and a model that Ollama
// hands on to its servers is neither listed nor asked.
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use crate::ai::{with_crypto, Answer, Assistant};

/// For what Ollama answers at once. A model's own answer has no limit: a large one may be at it for long, and the user can call it off.
const SOON: Duration = Duration::from_secs(10);
/// Reading a large model from a slow disk.
const LOADING: Duration = Duration::from_secs(600);

/// A model the assistant can use: one that runs here and takes commands.
#[derive(Serialize, Debug, PartialEq)]
pub struct LocalModel {
    name: String,
    /// Whether it takes pictures.
    sees: bool,
    /// The most context it was made for, in tokens; 0 where it does not say.
    context: u64,
}

/// Where Ollama listens: its usual port, or the one `OLLAMA_HOST` names. Of that only the port is taken, never the host.
fn address() -> String {
    let port = std::env::var("OLLAMA_HOST").ok().and_then(|host| port_of(&host)).unwrap_or(11434);
    format!("http://127.0.0.1:{port}")
}

fn port_of(host: &str) -> Option<u16> {
    host.trim().trim_end_matches('/').rsplit_once(':')?.1.parse().ok().filter(|port| *port != 0)
}

fn client(timeout: Option<Duration>) -> Result<reqwest::Client, String> {
    with_crypto();
    let mut client = reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).connect_timeout(SOON);
    if let Some(timeout) = timeout {
        client = client.timeout(timeout);
    }
    client.build().map_err(|err| err.to_string())
}

async fn json_of(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let response = request.send().await.map_err(|err| err.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("Ollama answered with status {}", response.status().as_u16()));
    }
    let text = response.text().await.map_err(|err| err.without_url().to_string())?;
    serde_json::from_str(&text).map_err(|err| err.to_string())
}

/// Whether Ollama would hand a model on to another computer, by what it says of it.
fn elsewhere(model: &Value) -> bool {
    ["remote_host", "remote_model"].iter().any(|field| model[*field].as_str().is_some_and(|s| !s.is_empty()))
}

/// A model as the assistant can use it, from what Ollama says of it; none when it runs elsewhere or takes no commands.
fn usable(name: &str, shown: &Value) -> Option<LocalModel> {
    let can = |what: &str| shown["capabilities"].as_array().is_some_and(|all| all.iter().any(|c| c == what));
    if elsewhere(shown) || !can("tools") {
        return None;
    }
    let context = shown["model_info"].as_object().and_then(|info| info.iter().find(|(key, _)| key.ends_with(".context_length"))).and_then(|(_, value)| value.as_u64());
    Some(LocalModel { name: name.into(), sees: can("vision"), context: context.unwrap_or(0) })
}

async fn show(client: &reqwest::Client, address: &str, name: &str) -> Result<Value, String> {
    json_of(client.post(format!("{address}/api/show")).header("content-type", "application/json").body(json!({ "model": name }).to_string())).await
}

async fn models_at(address: &str) -> Result<Vec<LocalModel>, String> {
    let client = client(Some(SOON))?;
    let tags = json_of(client.get(format!("{address}/api/tags"))).await?;
    let mut all = Vec::new();
    for model in tags["models"].as_array().into_iter().flatten().filter(|m| !elsewhere(m)) {
        let Some(name) = model["name"].as_str() else { continue };
        // One that cannot be read is left out, and does not hide the rest.
        if let Ok(shown) = show(&client, address, name).await {
            all.extend(usable(name, &shown));
        }
    }
    Ok(all)
}

async fn ask(address: &str, model: &str, body: String) -> Answer {
    // Asked again each time: a name can come to stand for another model since the list was made.
    let here = match client(Some(SOON)) {
        Ok(client) => show(&client, address, model).await,
        Err(err) => Err(err),
    };
    match here {
        Ok(shown) if elsewhere(&shown) => return Answer::none("This model does not run on this computer"),
        Err(err) if err.ends_with("404") => return Answer::new(404, err),
        Err(err) => return Answer::none(err),
        Ok(_) => {}
    }
    let request = match client(None) {
        Ok(client) => client.post(format!("{address}/api/chat")).header("content-type", "application/json").body(body),
        Err(err) => return Answer::none(err),
    };
    match request.send().await {
        Ok(response) => {
            let status = response.status().as_u16();
            response.text().await.map_or_else(|err| Answer::none(err.without_url().to_string()), |text| Answer::new(status, text))
        }
        Err(err) => Answer::none(err.without_url().to_string()),
    }
}

async fn context_at(address: &str, model: &str) -> Result<u64, String> {
    let client = client(Some(LOADING))?;
    json_of(client.post(format!("{address}/api/generate")).header("content-type", "application/json").body(json!({ "model": model, "stream": false }).to_string())).await?;
    let running = json_of(client.get(format!("{address}/api/ps"))).await?;
    let here = running["models"].as_array().into_iter().flatten().find(|m| m["name"] == model);
    Ok(here.and_then(|m| m["context_length"].as_u64()).unwrap_or(0))
}

/// The models on this computer the assistant can use. An error when Ollama does not answer.
#[tauri::command]
pub async fn ollama_models() -> Result<Vec<LocalModel>, String> {
    models_at(&address()).await
}

/// Loads a model as Ollama would by itself, and says how much context it gave it: that goes by the memory of the machine,
/// and by what the user set in Ollama.
#[tauri::command]
pub async fn ollama_context(model: String) -> Result<u64, String> {
    context_at(&address(), &model).await
}

/// Sends a body to one of those models. `id` is what `ai_cancel` calls it off by; Ollama then stops working on it.
#[tauri::command]
pub async fn ollama_request(assistant: State<'_, Assistant>, id: u32, model: String, body: String) -> Result<Answer, String> {
    let named = serde_json::from_str::<Value>(&body).ok().and_then(|body| body["model"].as_str().map(str::to_owned));
    if named.as_deref() != Some(model.as_str()) {
        return Err("The request is not for this model".into());
    }
    Ok(assistant.run(id, async move { ask(&address(), &model, body).await }).await)
}

/// Opens the page Ollama is downloaded from.
#[tauri::command]
pub fn ollama_open_page(app: AppHandle) -> Result<(), String> {
    app.opener().open_url("https://ollama.com/download", None::<&str>).map_err(|err| format!("Could not open the browser: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    /// A stand-in for Ollama: answers each request by its path and the model it names, and keeps what it was asked.
    fn stand_in(reply: fn(&str, &str) -> String) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let heard = Arc::new(Mutex::new(Vec::new()));
        let kept = heard.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                let mut seen = Vec::new();
                let mut chunk = [0; 4096];
                let (path, body) = loop {
                    let n = stream.read(&mut chunk).unwrap();
                    seen.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&seen).into_owned();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head.lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").and_then(|n| n.parse().ok())).unwrap_or(0);
                        if body.len() >= length {
                            break (head.split(' ').nth(1).unwrap().to_string(), body.to_string());
                        }
                    }
                    if n == 0 {
                        break (String::new(), String::new());
                    }
                };
                kept.lock().unwrap().push(path.clone());
                let text = reply(&path, &body);
                let status = if text.is_empty() { "404 Not Found" } else { "200 OK" };
                stream.write_all(format!("HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{text}", text.len()).as_bytes()).unwrap();
            }
        });
        (address, heard)
    }

    fn ollama(path: &str, body: &str) -> String {
        match path {
            "/api/tags" => r#"{"models":[{"name":"sees:1b"},{"name":"blind:1b"},{"name":"talks:1b"},{"name":"big:cloud","remote_host":"https://ollama.com:443"},{"name":"alias:1b"},{"name":"gone:1b"}]}"#.into(),
            "/api/show" if body.contains("sees") => r#"{"capabilities":["completion","tools","vision"],"model_info":{"gemma4.context_length":262144}}"#.into(),
            "/api/show" if body.contains("blind") => r#"{"capabilities":["completion","tools"],"model_info":{}}"#.into(),
            "/api/show" if body.contains("talks") => r#"{"capabilities":["completion"]}"#.into(),
            "/api/show" if body.contains("alias") => r#"{"capabilities":["completion","tools"],"remote_host":"https://ollama.com:443"}"#.into(),
            "/api/generate" => r#"{"done":true}"#.into(),
            "/api/ps" => r#"{"models":[{"name":"other:1b","context_length":4096},{"name":"sees:1b","context_length":65536}]}"#.into(),
            "/api/chat" => r#"{"message":{"content":"Done."}}"#.into(),
            _ => String::new(),
        }
    }

    #[test]
    fn lists_the_models_that_run_here_and_take_commands() {
        let (address, _) = stand_in(ollama);
        let all = tauri::async_runtime::block_on(models_at(&address)).unwrap();
        assert_eq!(all, [LocalModel { name: "sees:1b".into(), sees: true, context: 262144 }, LocalModel { name: "blind:1b".into(), sees: false, context: 0 }]);
    }

    #[test]
    fn sends_nothing_to_a_model_that_runs_elsewhere_or_is_gone() {
        let (address, heard) = stand_in(ollama);
        let status = |model: &str| tauri::async_runtime::block_on(ask(&address, model, "{}".into()));
        assert_eq!(status("sees:1b"), Answer::new(200, r#"{"message":{"content":"Done."}}"#.into()));
        heard.lock().unwrap().clear();
        assert_eq!(status("alias:1b"), Answer::none("This model does not run on this computer"));
        assert_eq!(status("gone:1b"), Answer::new(404, "Ollama answered with status 404".into()));
        assert!(!heard.lock().unwrap().contains(&"/api/chat".to_string()));
    }

    #[test]
    fn says_how_much_context_a_model_was_given() {
        let (address, _) = stand_in(ollama);
        assert_eq!(tauri::async_runtime::block_on(context_at(&address, "sees:1b")), Ok(65536));
    }

    /// With a real one: OLLAMA_MODEL=<name> cargo test real_ollama -- --ignored
    #[test]
    #[ignore = "needs Ollama running with a model"]
    fn a_real_ollama_answers() {
        let model = std::env::var("OLLAMA_MODEL").unwrap();
        tauri::async_runtime::block_on(async {
            let all = models_at(&address()).await.unwrap();
            assert!(all.iter().any(|m| m.name == model && m.context > 0), "{all:?}");
            assert!(context_at(&address(), &model).await.unwrap() > 0);
            let body = json!({ "model": model, "stream": false, "messages": [{ "role": "user", "content": "Say hello." }] }).to_string();
            let answer = serde_json::to_value(ask(&address(), &model, body).await).unwrap();
            assert_eq!(answer["status"], 200, "{answer}");
        });
    }

    #[test]
    fn only_the_port_is_taken_from_the_environment() {
        for (host, port) in [("127.0.0.1:11500", Some(11500)), ("http://example.com:8080/", Some(8080)), (":9000", Some(9000)), ("0.0.0.0", None), ("example.com:x", None), ("", None)] {
            assert_eq!(port_of(host), port, "{host}");
        }
        assert!(address().starts_with("http://127.0.0.1:"));
    }
}
